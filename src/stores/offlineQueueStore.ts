import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ItemStorage } from "@/lib/offline/item-storage";
import {
  afterFailure,
  type CreateEntryInput,
  discardUnsendable,
  enqueueOp,
  isConfirmGivenUp,
  isNetworkError,
  pendingCount,
  type QueueItem,
  type QueueOp,
  resetForRetry,
  retryNow,
  type StopOrigin,
  type TimerStartPayload,
  type TimerStatePayload,
} from "@/lib/offline/queue";
import { useTimerStore } from "./timerStore";

/**
 * Persistent offline-kø (#703) i localStorage, så køen overlever reload og
 * lukket fane. Elementerne ligger under hver sin nøgle (lib/offline/
 * item-storage), resten som zustand `persist`. Logikken bor i
 * `@/lib/offline/queue` (ren og testet); her er kun tilstand.
 */
interface OfflineQueueState {
  items: QueueItem[];
  /** Bruger der skrev køen — en anden konto i samme browser arver den ikke. */
  ownerUserId: string | null;
  /** Timer-rækkens version, som web sidst så den (bruges af offline-stop). */
  knownServerVersion: number | null;
  /**
   * Starten på rækkens kørende periode, som web sidst så eller skrev den; null
   * når den ikke kørte. Fanen kan have flyttet sin egen start siden (fravær
   * fjernet i idle-dialogen), uden at serveren har fået det.
   */
  knownServerStart: number | null;
  /**
   * Sessionsstart (sessionStartTime) for den session, serveren senest har
   * bekræftet. En session serveren kender, får aldrig en køet start — og et
   * offline-stop af den skal claime serverens række.
   */
  establishedSessionStart: number | null;
  /**
   * Den aktive org, sidst sessionen blev set. Nye elementer stemples med den,
   * så de afspilles i samme org efter et orgskift. Persisteret, så en
   * koldstart uden net stadig kender den.
   */
  currentOrgId: string | null;
  /** Runtime: browserens online-tilstand. */
  isOnline: boolean;
  /** Runtime: dræning i gang. */
  isSyncing: boolean;
  /** Runtime: elementet der netop sendes (må ikke komprimeres væk). */
  inFlightOpId: string | null;
  /** Runtime: sidste vellykkede dræning (epoch-ms). */
  lastSyncedAt: number | null;

  /** Læs køen igen: en anden fane kan have ændret den. */
  reloadItems: () => void;
  enqueue: (op: QueueOp) => void;
  setItems: (items: QueueItem[]) => void;
  retryAll: () => void;
  /** Forbindelsen eller login er tilbage: prøv straks. */
  retryNow: () => void;
  discardFailed: () => void;
  adoptOwner: (userId: string) => void;
  setCurrentOrg: (orgId: string | null) => void;
  /** Rækken, som serveren netop viste eller tog imod den. */
  setKnownServerRow: (version: number, runStart: number | null) => void;
  setEstablishedSession: (sessionStart: number | null) => void;
  setOnline: (online: boolean) => void;
  setSyncing: (syncing: boolean) => void;
  setInFlight: (opId: string | null) => void;
  markSynced: () => void;
}

export const OFFLINE_QUEUE_STORAGE_KEY = "timetrack-offline-queue";

const itemStorage = new ItemStorage(OFFLINE_QUEUE_STORAGE_KEY, () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
});
/** Is this change a read from storage? Then it is not written back. */
let reading = false;

export function isQueueItemKey(key: string | null): boolean {
  return itemStorage.ownsKey(key);
}

function initialOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

export const useOfflineQueueStore = create<OfflineQueueState>()(
  persist(
    (set, get) => ({
      items: [],
      ownerUserId: null,
      knownServerVersion: null,
      knownServerStart: null,
      establishedSessionStart: null,
      currentOrgId: null,
      isOnline: initialOnline(),
      isSyncing: false,
      inFlightOpId: null,
      lastSyncedAt: null,

      reloadItems: () => {
        const items = itemStorage.read(get().items);
        if (items === get().items) return;
        reading = true;
        try {
          set({ items });
        } finally {
          reading = false;
        }
      },
      enqueue: (op) => {
        get().reloadItems();
        set({
          items: enqueueOp(
            get().items,
            op,
            Date.now(),
            get().inFlightOpId,
            get().currentOrgId,
          ),
        });
      },
      setItems: (items) => set({ items }),
      retryAll: () => {
        get().reloadItems();
        set({
          items: retryNow(get().items).map((i) =>
            i.failed ? resetForRetry(i) : i,
          ),
        });
      },
      retryNow: () => {
        get().reloadItems();
        const { items } = get();
        const next = retryNow(items);
        if (next.some((i, n) => i !== items[n])) set({ items: next });
      },
      discardFailed: () => {
        get().reloadItems();
        set({ items: discardUnsendable(get().items, Date.now()) });
      },
      // En anden KENDT ejer tømmer køen; første login overtager den.
      adoptOwner: (userId) => {
        get().reloadItems();
        set((s) =>
          s.ownerUserId && s.ownerUserId !== userId
            ? { ownerUserId: userId, items: [], establishedSessionStart: null }
            : { ownerUserId: userId },
        );
      },
      setCurrentOrg: (currentOrgId) => set({ currentOrgId }),
      setKnownServerRow: (knownServerVersion, knownServerStart) =>
        set({ knownServerVersion, knownServerStart }),
      setEstablishedSession: (establishedSessionStart) =>
        set({ establishedSessionStart }),
      setOnline: (isOnline) => set({ isOnline }),
      setSyncing: (isSyncing) => set({ isSyncing }),
      setInFlight: (inFlightOpId) => set({ inFlightOpId }),
      markSynced: () => set({ lastSyncedAt: Date.now() }),
    }),
    {
      name: OFFLINE_QUEUE_STORAGE_KEY,
      partialize: (s) => ({
        ownerUserId: s.ownerUserId,
        knownServerVersion: s.knownServerVersion,
        knownServerStart: s.knownServerStart,
        establishedSessionStart: s.establishedSessionStart,
        currentOrgId: s.currentOrgId,
      }),
      // Before the items had their own keys they were part of this state
      merge: (persisted, current) => {
        const { items: legacy, ...rest } = (persisted ??
          {}) as Partial<OfflineQueueState>;
        let items = itemStorage.read(current.items);
        const seen = new Set(items.map((i) => i.opId));
        const moving = itemStorage
          .takeLegacy(legacy ?? [])
          .filter((i) => !seen.has(i.opId));
        if (moving.length > 0) {
          items = [...moving, ...items];
          itemStorage.write(items);
          itemStorage.markMoved(moving);
        }
        return { ...current, ...rest, items };
      },
    },
  ),
);

useOfflineQueueStore.subscribe((state, previous) => {
  if (!reading && state.items !== previous.items) {
    itemStorage.write(state.items);
  }
});

/** Ny idempotensnøgle pr. operation. */
export function newOpId(): string {
  return crypto.randomUUID();
}

/**
 * Skal timer-ændringer gå gennem køen lige nu? Ja når browseren er offline —
 * og når køen stadig har ventende elementer: så må intet overhale dem
 * (et stop online før en køet start ville ramme en række, serveren ikke har).
 */
export function shouldQueueTimerWrites(): boolean {
  useOfflineQueueStore.getState().reloadItems();
  const s = useOfflineQueueStore.getState();
  const offline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  return offline || pendingCount(s.items) > 0;
}

/**
 * Timerstart, som serveren endnu ikke har set (startet uden net, eller den
 * etablerende sync døde). Lægges i køen én gang pr. session.
 */
export function enqueueOfflineStart(
  payload: TimerStartPayload,
  /**
   * Startens idempotensnøgle, hvis den allerede er sendt online (tabt svar):
   * samme nøgle i køen gør online-forsøget og afspilningen til én start.
   */
  opId?: string,
): void {
  const s = useOfflineQueueStore.getState();
  if (s.establishedSessionStart === payload.sessionStartTime) return;
  s.enqueue({ kind: "timer.start", opId: opId ?? newOpId(), payload });
}

/** Pause eller genoptagelse uden net: serveren får den, når nettet er tilbage. */
export function enqueueOfflineState(op: {
  sessionId: string | null;
  serverStartTime: number | null;
  /** Et online-claim med denne version fik intet svar og kan være landet. */
  lostClaimVersion?: number;
  payload: TimerStatePayload;
}): void {
  const s = useOfflineQueueStore.getState();
  s.enqueue({
    kind: "timer.state",
    opId: newOpId(),
    knownVersion: s.knownServerVersion,
    ...op,
  });
}

/** Venter en pause eller genoptagelse af sessionen på at blive sendt? */
export function hasQueuedState(sessionStartTime: number | null): boolean {
  return useOfflineQueueStore
    .getState()
    .items.some(
      (i) =>
        i.kind === "timer.state" &&
        !i.failed &&
        i.payload.sessionStartTime === sessionStartTime,
    );
}

/** Timeren er nulstillet: dens ventende pause skal ikke sendes. */
export function dropQueuedState(sessionId: string): void {
  const queue = useOfflineQueueStore.getState();
  queue.reloadItems();
  const { items } = useOfflineQueueStore.getState();
  const remaining = items.filter(
    (i) => i.kind !== "timer.state" || i.sessionId !== sessionId,
  );
  if (remaining.length !== items.length) queue.setItems(remaining);
}

// Markeringen skal kunne ses af en anden fane midt i en dræning uden
// at overskrive dens kopi af køen. Ved lukning overlever den til næste replay.
function cancellationKey(opId: string) {
  return `${OFFLINE_QUEUE_STORAGE_KEY}:cancel:${opId}`;
}

// Kaldes under kølåsen. Ryd også markeringen, hvis fanen der trykkede
// Stop blev lukket, inden den selv fik låsen.
export function discardCancelledStart(opId: string): boolean {
  const key = cancellationKey(opId);
  if (localStorage.getItem(key) === null) return false;
  removeQueuedStart(opId);
  localStorage.removeItem(key);
  return true;
}

/** Fjern også eventuelle genforsøg. Er starten allerede sendt, må
 * kassationen først ramme serveren, når afspilningen har fået svar. */
export function cancelOfflineStart(opId: string): Promise<void> | undefined {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    try {
      localStorage.setItem(cancellationKey(opId), "1");
    } catch {
      // Fuldt lager må ikke forhindre den låste oprydning og serverkaldet.
      if (useOfflineQueueStore.getState().inFlightOpId) removeQueuedStart(opId);
    }
    // Samme lås som drain: en anden fanes inFlightOpId er ikke delt.
    return navigator.locks.request(OFFLINE_QUEUE_STORAGE_KEY, async () => {
      await removeOfflineStart(opId);
      localStorage.removeItem(cancellationKey(opId));
    });
  }
  return removeOfflineStart(opId);
}

function removeQueuedStart(opId: string): void {
  useOfflineQueueStore.getState().reloadItems();
  const queue = useOfflineQueueStore.getState();
  const remaining = queue.items.filter(
    (item) => item.kind !== "timer.start" || item.opId !== opId,
  );
  if (remaining.length !== queue.items.length) queue.setItems(remaining);
}

function removeOfflineStart(opId: string): Promise<void> | undefined {
  removeQueuedStart(opId);
  if (useOfflineQueueStore.getState().inFlightOpId !== opId) return;
  return new Promise<void>((resolve) => {
    const unsubscribe = useOfflineQueueStore.subscribe((state) => {
      if (state.inFlightOpId === opId) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Øjebliksbilledet og den start, serveren kendte, da det blev taget. */
export interface CapturedStopOrigin extends StopOrigin {
  serverStartTime: number | null;
}

/**
 * Timeren, som den står nu. Tages, når brugeren stopper, før pausen og før
 * gem-dialogen: imens kan fanen nå at se, at en anden enhed har genoptaget den.
 */
export function captureStopOrigin(): CapturedStopOrigin {
  const { isRunning, startTime, baseTime, elapsedTime } =
    useTimerStore.getState();
  const { knownServerVersion, knownServerStart } =
    useOfflineQueueStore.getState();
  const running = isRunning && startTime !== null;
  return {
    startTime: running ? startTime : null,
    seconds: running
      ? baseTime + Math.max(0, (Date.now() - startTime) / 1000)
      : elapsedTime,
    version: knownServerVersion,
    serverStartTime: knownServerStart,
  };
}

/**
 * Timerstop uden net: posten gemmes, når nettet er tilbage. Kender serveren
 * sessionen, claimes dens række først (samme koreografi som online); ellers
 * gemmes kun posten, og serverens timer røres ikke.
 */
export function enqueueOfflineStop(args: {
  sessionStartTime: number | null;
  startTime: number | null;
  /** Den stoppede sessions id (#1333) — claim/confirm lander kun på den. */
  sessionId: string | null;
  /** Et online-claim med denne version fik intet svar og kan være landet. */
  lostClaimVersion?: number;
  /** Timeren ved stoppet: er den genoptaget siden, gælder stoppet ikke. */
  origin: CapturedStopOrigin;
  entry: CreateEntryInput;
}): void {
  const { serverStartTime, ...claimingFrom } = args.origin;
  const s = useOfflineQueueStore.getState();
  s.enqueue({
    kind: "timer.stop",
    opId: newOpId(),
    sessionStartTime: args.sessionStartTime,
    // Fanens egen start kan være flyttet, uden at serveren har fået det.
    serverStartTime: serverStartTime ?? args.startTime,
    sessionId: args.sessionId,
    knownVersion: s.knownServerVersion,
    // Et server-udstedt id betyder, at serveren kender sessionen, også når
    // fanen kun har adopteret den (#1333): stoppet må ikke blive en ren
    // oprettelse uden claim.
    serverKnown:
      !!args.sessionId ||
      (args.sessionStartTime !== null &&
        s.establishedSessionStart === args.sessionStartTime),
    ...(args.lostClaimVersion !== undefined
      ? { claiming: true, lostClaimVersion: args.lostClaimVersion }
      : {}),
    claimingFrom,
    entry: args.entry,
  });
}

/**
 * Send `confirmStop` for et stop, hvis post er gemt. Stoppet lægges i køen, før
 * kaldet sendes, og fjernes, når serveren har svaret. Bliver kaldet afbrudt,
 * eller lukkes siden, sender køen det igen med samme session og stop-id. Uden
 * stop-id (ældre server) eller kendt bruger huskes intet.
 */
export async function sendStopConfirm<T>(
  stop: { version: number; sessionId?: string; stopId?: string },
  send: () => Promise<T>,
): Promise<T> {
  const { stopId } = stop;
  const queue = useOfflineQueueStore.getState();
  if (!stopId || !queue.ownerUserId) return send();
  queue.enqueue({
    kind: "timer.confirm",
    opId: stopId,
    stopId,
    sessionId: stop.sessionId ?? null,
    version: stop.version,
  });
  const update = (patch: (item: QueueItem) => QueueItem[]) => {
    queue.reloadItems();
    const { items } = useOfflineQueueStore.getState();
    if (!items.some((i) => i.opId === stopId)) return;
    queue.setItems(items.flatMap((i) => (i.opId === stopId ? patch(i) : [i])));
  };
  try {
    const answer = await send();
    update(() => []);
    return answer;
  } catch (error) {
    const now = Date.now();
    update((item) =>
      isConfirmGivenUp(item, error, now)
        ? []
        : [afterFailure(item, error, now)],
    );
    throw error;
  }
}

export type CreateOrQueueResult<T> =
  | { kind: "sent"; result: T }
  | { kind: "queued"; hours: number };

/**
 * Opret en tidspost — eller læg den i offline-køen, hvis nettet er væk.
 *
 * Nøglen genereres FØR første forsøg og følger posten ind i køen: dør kaldet
 * med tabt forbindelse efter at serveren har gemt posten, genkender serveren
 * afspilningen på `clientEntryId` og returnerer den eksisterende post.
 * Kun tabt forbindelse køes — en afvisning fra serveren kastes videre.
 */
export async function createOrQueue<T>(
  entry: CreateEntryInput,
  run: (entry: CreateEntryInput) => Promise<T>,
): Promise<CreateOrQueueResult<T>> {
  const opId = newOpId();
  const keyed: CreateEntryInput = { ...entry, clientEntryId: opId };
  const queue = (): CreateOrQueueResult<T> => {
    useOfflineQueueStore
      .getState()
      .enqueue({ kind: "time.create", opId, entry: keyed });
    return { kind: "queued", hours: entry.hours };
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return queue();
  }
  try {
    return { kind: "sent", result: await run(keyed) };
  } catch (error) {
    if (!isNetworkError(error)) throw error;
    return queue();
  }
}
