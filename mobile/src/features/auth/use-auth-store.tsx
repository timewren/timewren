import type { AuthSession } from '~/lib/auth/client';
import { onlineManager } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { create } from 'zustand';
import { removeDraftsOf } from '~/features/drafts/draft-store';
import { forgetQuickStart } from '~/features/home/quick-start';
import { forgetPushSession, releasePushForSignOut } from '~/features/notifications/push-registration';
import { hasItemsSentAfterLogin } from '~/features/offline/queue-logic';
import { offlineQueue } from '~/features/offline/queue-store';
import { queueTimerStop } from '~/features/offline/timer-offline';
import { getApiUrl } from '~/features/server/server-config';
import { isLocalOnly } from '~/features/timer/timer-logic';
import { getPendingStop, handOverPendingStop, setPendingStop } from '~/features/timer/timer-recovery';
import { getTimerState, timerActions } from '~/features/timer/timer-store';
import { CLIENT_VERSION } from '~/lib/api/client-version';
import { offlineReads, subscribeToReadAccessDenials } from '~/lib/api/offline-read-runtime';
import { cookieProof } from '~/lib/api/offline-read-storage';
import { queryClient } from '~/lib/api/provider';
import { trpcClient } from '~/lib/api/trpc';
import { subscribeToUnauthorized } from '~/lib/api/unauthorized-link';
import { authClient, getSessionCookie } from '~/lib/auth/client';
import { clearExpectedAuthLink } from '~/lib/auth/expected-link';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { storage } from '~/lib/storage';
import { createSelectors } from '~/lib/utils';

type AuthStatus = 'idle' | 'signOut' | 'signIn';

type AuthState = {
  status: AuthStatus;
  session: AuthSession | null;
  checking: boolean;
  navigationKey: number;
  offlineUserId: string | null;
  /** Hent session fra backenden (cookie i SecureStore) og sæt status. */
  hydrate: (retry?: boolean) => Promise<boolean | undefined>;
  /** Kaldes efter et vellykket login-flow. */
  setSession: (session: AuthSession | null) => void;
  signOut: () => Promise<void>;
};

/**
 * Alt lokalt state, der er bundet til den konto, der lige nu er logget ind.
 *
 * Det ryddes på BEGGE veje ud af en session: ved eksplicit log ud, men også
 * når sessionen forsvinder under os — en udløbet eller tilbagekaldt cookie
 * ender i `setSession(null)`. Uden den anden vej ville næste konto på en delt
 * enhed arve den forrige brugers kunde- og projektnavne og et timertilstand,
 * der gemmer hans tid.
 *
 * Offline-køen er bevidst IKKE her: den er usendt tid, og en udløbet session er
 * ikke et valg. Den lægges i stedet til side, når en ANDEN konto logger ind
 * (`adoptOwner`), så brugeren får sin egen kø tilbage, men ikke en fremmed.
 *
 * Det samme gælder et afbrudt stop (`handOverPendingStop`) og en timer, serveren
 * aldrig har set: den findes kun på telefonen, så `beholdLokalTimer` lader den
 * køre til næste login.
 */
function rydBrugerBundetState({ beholdLokalTimer }: { beholdLokalTimer: boolean }) {
  if (!(beholdLokalTimer && isLocalOnly(getTimerState())))
    timerActions().reset(0);
  // Den hurtige start er kundens og projektets navn og id — den må ikke
  // overleve, ellers starter næste konto på enheden en fremmed kundes
  // arbejde med ét tryk.
  forgetQuickStart();
  forgetPushSession();
  clearReadContext();
}

/** Hvornår sessionen forsvandt under en lokal timer (ms). Overlever en genstart. */
const SESSION_LOST_AT_KEY = 'auth.sessionLostAt';

function huskTabtSession() {
  // En kold start uden session går samme vej igen og må ikke flytte tidspunktet.
  if (isLocalOnly(getTimerState()) && !storage.getString(SESSION_LOST_AT_KEY))
    storage.set(SESSION_LOST_AT_KEY, String(Date.now()));
}

/**
 * En anden konto overtager telefonen: gem den lokale timer som en post i den
 * hidtidige ejers kø, før den ryddes. Skal kaldes FØR `adoptOwner`.
 *
 * Mistede ejeren sin session, slutter posten dér: timeren har ikke kunnet stoppes
 * siden, og den anden kontos login siger intet om ejerens arbejdstid.
 */
function gemLokalTimerHosEjeren() {
  const timer = getTimerState();
  if (!isLocalOnly(timer))
    return;
  const lostAt = Number(storage.getString(SESSION_LOST_AT_KEY));
  // Er telefonens ur stillet tilbage, må sluttiden ikke ligge før starten.
  const now = lostAt > new Date(timer.startTime ?? 0).getTime() ? new Date(lostAt) : undefined;
  queueTimerStop(timer, translate('timer.default_description'), { now });
}

let revision = 0;
let switching = false;
let signingOut = false;
let holds = 0;
let lossWaiting = false;

/** Så længe venter log ud højst på, at push-tokenet afmeldes. */
const PUSH_RELEASE_TIMEOUT_MS = 3_000;
async function releasePushWithin(ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([releasePushForSignOut(), timeout]);
  }
  finally {
    clearTimeout(timer);
  }
}

type SessionIdentity = { user?: { id?: string }; session?: { id?: string; expiresAt?: Date | string } };

function clearReadContext() {
  offlineReads.clear();
  queryClient.clear();
}

async function readScope(session: SessionIdentity, proof: string | null, signal?: AbortSignal) {
  const expiresAt = new Date(session.session?.expiresAt ?? 0).getTime();
  if (!(expiresAt > Date.now()) || !session.user?.id)
    return null;
  if (!proof)
    return null;
  const server = getApiUrl();
  const { org } = await trpcClient.mobile.getCapabilities.query(undefined, { signal });
  if (!org?.id || proof !== await cookieProof(await getSessionCookie()))
    return null;
  return { server, user: session.user.id, organization: org.id, session: proof, expiresAt };
}

const _useAuthStore = create<AuthState>((set, get) => ({
  status: 'idle',
  session: null,
  checking: false,
  navigationKey: 0,
  offlineUserId: null,
  setSession: (session) => {
    revision++;
    lossWaiting = false;
    const identity = session as SessionIdentity | null;
    const userId = identity?.user?.id ?? null;
    const previous = get().session as SessionIdentity | null;
    const previousUser = previous?.user?.id ?? get().offlineUserId;
    const changed = !session || (get().status === 'signIn'
      && (previousUser !== userId || (previous && previous.session?.id !== identity?.session?.id)));
    // Efter en mistet session er der ingen forrige bruger i hukommelsen, men
    // køen husker, hvem den og en lokal timer tilhører.
    const owner = previousUser ?? offlineQueue().ownerUserId;
    const newOwner = !!userId && !!owner && owner !== userId;
    if (newOwner)
      gemLokalTimerHosEjeren();
    if (!session || newOwner)
      rydBrugerBundetState({ beholdLokalTimer: !session && !signingOut });
    else if (changed)
      clearReadContext();
    if (newOwner)
      handOverPendingStop(owner, userId);
    else if (signingOut)
      setPendingStop(null);
    if (session || signingOut)
      storage.remove(SESSION_LOST_AT_KEY);
    else
      huskTabtSession();
    if (userId) {
      clearExpectedAuthLink();
      offlineQueue().adoptOwner(userId);
    }
    set(state => ({
      session,
      status: session ? 'signIn' : 'signOut',
      checking: false,
      offlineUserId: null,
      navigationKey: state.navigationKey + (changed && state.status === 'signIn' ? 1 : 0),
    }));
  },
  hydrate: hydrateSession,
  signOut: async () => {
    signingOut = true;
    // Er sessionen allerede væk, ved køen stadig, hvem der sidst var logget ind.
    const userId = (get().session as SessionIdentity | null)?.user?.id ?? get().offlineUserId ?? offlineQueue().ownerUserId;
    get().setSession(null);
    // Eksplicit log ud: brugeren har valgt det, så også kladder og kø tømmes.
    if (userId)
      removeDraftsOf(userId);
    offlineQueue().clearAll();
    try {
      // Push-tokenet afmeldes FØR cookien ryger, ellers kan serveren ikke se,
      // hvis token det er. Loftet holder log ud hurtigt uden net.
      await releasePushWithin(PUSH_RELEASE_TIMEOUT_MS);
      await authClient.signOut();
    }
    catch {
      // Cookien fjernes lokalt uanset om serveren svarede.
    }
    finally {
      signingOut = false;
    }
  },
}));

/** Ligger der tid på telefonen, som bliver sendt ved næste login med samme konto? */
function harUsendtTid(): boolean {
  return hasItemsSentAfterLogin(offlineQueue().items, CLIENT_VERSION) || isLocalOnly(getTimerState()) || getPendingStop() !== null;
}

/**
 * Serveren kender ikke længere sessionen, fx efter en nulstillet adgangskode.
 * Brugeren har ikke selv logget ud, så login-skærmen må ikke komme uden en forklaring.
 */
function endLostSession() {
  if (_useAuthStore.getState().status === 'signOut')
    return;
  if (holds > 0) {
    lossWaiting = true;
    _useAuthStore.setState({ checking: false });
    return;
  }
  _useAuthStore.getState().setSession(null);
  // Timeseddel og overtid har ingen kø, så beskeden må kun love den tid, der ligger her.
  showMessage({ message: translate(harUsendtTid() ? 'auth.session_ended_unsent' : 'auth.session_ended'), type: 'warning', duration: 10_000 });
}

/**
 * Mens en tidsformular er åben, venter login-skærmen: ellers kunne et kald i
 * baggrunden tømme formularen, før brugeren nåede at gemme. Gem lægger posten i
 * køen, og når formularen lukkes, kommer login-skærmen. Returnerer frigivelsen.
 */
export function holdLostSession(): () => void {
  holds++;
  return () => {
    holds--;
    // Efter formularens egen lukning, så navigationen ikke skiftes midt i den.
    setTimeout(() => {
      if (holds === 0 && lossWaiting)
        endLostSession();
    }, 0);
  };
}

/** Så længe stoler vi på et tjek, der fandt sessionen i live. */
const CONFIRMED_MS = 30_000;
let sessionCheck: Promise<void> | null = null;
let confirmed = { revision: -1, until: 0 };

/**
 * Et kald svarede 401, mens brugeren er logget ind. Ét 401 er ikke bevis nok
 * til at logge ud, så serveren spørges direkte om sessionen, én gang uanset
 * hvor mange kald der fejlede.
 *
 * Det er bevidst ikke `hydrate`: den henter alt forfra og bygger navigationen
 * op på ny, også når sessionen lever. Et kald, der bliver ved med at svare
 * 401, ville så køre i ring og lukke den formular, brugeren er i gang med.
 */
function checkSessionAfterDenial() {
  if (sessionCheck || lossWaiting || switching || signingOut || _useAuthStore.getState().status !== 'signIn')
    return;
  if (confirmed.revision === revision && Date.now() < confirmed.until)
    return;
  sessionCheck = askServerAboutSession(revision).finally(() => {
    sessionCheck = null;
  });
}

async function askServerAboutSession(request: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const { data, error } = await authClient.getSession({ query: { disableCookieCache: true }, fetchOptions: { signal: controller.signal } });
    // Et nyt login, et log ud eller en hydrering kom imellem og ved bedre.
    if (request !== revision)
      return;
    // Kun 401 siger, at sessionen er væk. Et 403 kan komme fra et netværk, der kræver login.
    if (error && error.status !== 401)
      return;
    if (error || !data)
      endLostSession();
    else
      confirmed = { revision, until: Date.now() + CONFIRMED_MS };
  }
  catch {
    // Serveren kunne ikke nås: bliv logget ind. Næste 401 spørger igen.
  }
  finally {
    clearTimeout(timeout);
  }
}

async function hydrateSession(retry = false) {
  if (switching || signingOut)
    return;
  const request = ++revision;
  const previousScope = offlineReads.current();
  const wasSignedIn = _useAuthStore.getState().status === 'signIn';
  if (!retry)
    _useAuthStore.setState({ checking: true });
  // Afbryd gamle reads inden TanStack Query genoptager ved net.
  void queryClient.cancelQueries();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let proof: string | null = null;
  let verifiedUser: string | undefined;
  let cookie: string | null;
  try {
    cookie = await getSessionCookie();
  }
  catch (error) {
    clearTimeout(timeout);
    // En forældet læsning må ikke overskrive en nyere hydrering eller et log ud.
    if (request !== revision)
      return;
    // Kan cookien ikke læses (SecureStore) ved opstart, ved vi intet om
    // sessionen: afvis, så opstarten viser fejlskærmen med Prøv igen.
    if (!wasSignedIn) {
      _useAuthStore.setState({ checking: false });
      throw error;
    }
    // Allerede logget ind (netværksskift, organisationsskift): byg læsekontekst
    // og navigation op på ny mod serverens aktuelle session i stedet for at
    // afvise et skift, serveren allerede har udført.
    clearReadContext();
    _useAuthStore.setState(state => ({ status: 'signIn', checking: false, navigationKey: state.navigationKey + 1 }));
    return true;
  }
  try {
    if (request !== revision)
      return;
    if (!cookie) {
      // Var brugeren logget ind, er sessionen mistet. Ellers er der intet at forklare.
      if (wasSignedIn)
        endLostSession();
      else
        _useAuthStore.getState().setSession(null);
      return true;
    }
    proof = await cookieProof(cookie);
    if (request !== revision)
      return;
    if (!retry && !onlineManager.isOnline()) {
      openOffline(proof);
      return;
    }
    const { data, error } = await authClient.getSession({ query: { disableCookieCache: true }, fetchOptions: { signal: controller.signal } });
    if (request !== revision)
      return;
    if (error && error.status !== 401)
      throw error;
    const session = error ? null : data;
    if (!session) {
      endLostSession();
      return true;
    }
    verifiedUser = session.user.id;
    const scope = await readScope(session, proof, controller.signal);
    if (request !== revision)
      return;
    const sameContext = scope && previousScope?.server === scope.server && previousScope.session === scope.session
      && previousScope.organization === scope.organization && previousScope.user === scope.user;
    if (wasSignedIn && !sameContext)
      resetReadNavigation();
    _useAuthStore.getState().setSession(session);
    if (scope) {
      offlineReads.restore(scope.server, scope.session, scope);
      offlineReads.activate(scope);
    }
    else {
      offlineReads.clear();
    }
    if (sameContext)
      refetchKeepingData();
    return true;
  }
  catch (error) {
    if (request !== revision)
      return;
    if (error instanceof TRPCClientError && error.data?.code === 'UNAUTHORIZED') {
      endLostSession();
      return true;
    }
    if (proof && isTemporaryFailure(error)) {
      const currentProof = await getSessionCookie().then(cookieProof).catch(() => null);
      if (request !== revision)
        return;
      onlineManager.setOnline(false);
      openOffline(currentProof === proof ? proof : null, verifiedUser);
      return;
    }
    clearReadContext();
    _useAuthStore.setState(state => ({ status: 'signIn', checking: false, navigationKey: state.navigationKey + 1 }));
    return true;
  }
  finally {
    clearTimeout(timeout);
  }
}

/**
 * Samme bruger og organisation som før: genhent, men behold det, skærmene viser.
 * En nulstilling ville fjerne posten under Ret registrering og dermed lukke
 * formularen med rettelsen i. Kald uden data startes forfra, så de ikke venter
 * på et svar, der hører til den gamle læsekontekst.
 */
function refetchKeepingData() {
  void queryClient.resetQueries({ predicate: query => query.state.data === undefined });
  void queryClient.invalidateQueries({ predicate: query => query.state.data !== undefined });
}

function isTemporaryFailure(error: unknown) {
  const status = error instanceof TRPCClientError
    ? error.data?.httpStatus ?? (error.meta?.response as Response | undefined)?.status
    : error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (typeof status === 'number' && status >= 500 && status < 600)
    return true;
  // 403 på selve sessionstjekket siger intet om sessionen (se `askServerAboutSession`).
  // Fra tRPC er det derimod serverens afslag på adgang.
  if (status === 403 && !(error instanceof TRPCClientError))
    return true;
  const cause = error instanceof TRPCClientError && !error.data ? error.cause : error;
  // SyntaxError: svaret var ikke JSON, så det kom ikke fra vores server.
  return cause instanceof TypeError || cause instanceof SyntaxError || (cause instanceof Error && cause.name === 'AbortError');
}

function resetReadNavigation() {
  forgetQuickStart();
  queryClient.clear();
  _useAuthStore.setState(state => ({ navigationKey: state.navigationKey + 1 }));
}

function openOffline(proof: string | null, verifiedUser?: string) {
  const previous = offlineReads.current();
  let restored = proof ? offlineReads.restore(getApiUrl(), proof) : null;
  if (!restored || (verifiedUser && restored.user !== verifiedUser)) {
    offlineReads.clear();
    restored = null;
  }
  if (previous && previous !== restored)
    resetReadNavigation();
  _useAuthStore.setState({ status: 'signIn', checking: false, offlineUserId: restored?.user ?? null });
}

subscribeToReadAccessDenials(() => {
  revision++;
  resetReadNavigation();
  _useAuthStore.setState({ checking: false });
});

subscribeToUnauthorized(checkSessionAfterDenial);

export const useAuthStore = createSelectors(_useAuthStore);

export const hydrateAuth = (retry = false) => _useAuthStore.getState().hydrate(retry);
export const signOut = () => _useAuthStore.getState().signOut();

export function setSession(session: AuthSession | null) {
  offlineReads.clear();
  _useAuthStore.getState().setSession(session);
  const request = revision;
  if (session && onlineManager.isOnline()) {
    void getSessionCookie().then(cookieProof).then(proof => readScope(session, proof)).then((scope) => {
      if (scope && request === revision) {
        offlineReads.activate(scope);
        void queryClient.invalidateQueries();
      }
    }).catch(() => {});
  }
}

export async function changeActiveOrganization(change: () => Promise<void>) {
  const request = ++revision;
  switching = true;
  _useAuthStore.setState({ checking: true });
  forgetQuickStart();
  clearReadContext();
  // Køen må ikke sendes, mens serverens aktive org er på vej til at skifte.
  // `useOfflineSync` melder org'en igen, når navigationen er bygget op på ny.
  offlineQueue().setActiveOrgId(undefined);
  try {
    await change();
  }
  finally {
    switching = false;
    if (request === revision)
      await hydrateAuth();
  }
}
