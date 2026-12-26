const mockMemory = new Map<string, string>();

jest.mock('~/lib/storage', () => ({
  storage: {
    getString: (k: string) => mockMemory.get(k),
    set: (k: string, v: string) => mockMemory.set(k, v),
    remove: (k: string) => mockMemory.delete(k),
  },
  getItem: <T>(k: string): T | null => (mockMemory.has(k) ? JSON.parse(mockMemory.get(k) as string) : null),
  setItem: async (k: string, v: unknown) => {
    mockMemory.set(k, JSON.stringify(v));
  },
  removeItem: async (k: string) => {
    mockMemory.delete(k);
  },
}));

const mockClearQueue = jest.fn();
const mockAdoptOwner = jest.fn();
const mockSetActiveOrgId = jest.fn();
jest.mock('~/features/offline/queue-store', () => ({ offlineQueue: () => ({ clearAll: mockClearQueue, adoptOwner: mockAdoptOwner, setActiveOrgId: mockSetActiveOrgId, ownerUserId: mockOwner.id, items: mockQueueItems }) }));
const mockQueueItems: unknown[] = [];
const mockOwner = { id: undefined as string | undefined };
const mockQueueTimerStop = jest.fn();
jest.mock('~/features/offline/timer-offline', () => ({ queueTimerStop: (...a: unknown[]) => mockQueueTimerStop(...a) }));
const mockSetPendingStop = jest.fn();
const mockHandOver = jest.fn();
const mockJournal = { current: null as unknown };
jest.mock('~/features/timer/timer-recovery', () => ({
  getPendingStop: () => mockJournal.current,
  setPendingStop: (...a: unknown[]) => mockSetPendingStop(...a),
  handOverPendingStop: (...a: unknown[]) => mockHandOver(...a),
}));
const mockResetTimer = jest.fn();
const mockTimer = { state: { startTime: null as string | null, pendingSync: false } };
jest.mock('~/features/timer/timer-store', () => ({ getTimerState: () => mockTimer.state, timerActions: () => ({ reset: (...a: unknown[]) => mockResetTimer(...a) }) }));
const mockOrder: string[] = [];
const mockForgetPushSession = jest.fn();
jest.mock('~/features/notifications/push-registration', () => ({
  forgetPushSession: () => mockForgetPushSession(),
  releasePushForSignOut: jest.fn(async () => {
    mockOrder.push('push');
  }),
}));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));
const mockShowMessage = jest.fn();
jest.mock('~/lib/notify', () => ({ showMessage: (...a: unknown[]) => mockShowMessage(...a) }));
const mockClearQueries = jest.fn();
jest.mock('~/lib/api/provider', () => ({ queryClient: { clear: () => mockClearQueries(), removeQueries: jest.fn(), cancelQueries: jest.fn() } }));

// eslint-disable-next-line import/first
import type { RecentTask } from '~/features/home/quick-start';
// eslint-disable-next-line import/first
import type { AuthSession } from '~/lib/auth/client';
// eslint-disable-next-line import/first
import { readDraft, removeDraftsOf, saveDraft } from '~/features/drafts/draft-store';
// eslint-disable-next-line import/first
import { readQuickStart, rememberQuickStart } from '~/features/home/quick-start';
// eslint-disable-next-line import/first
import { reportUnauthorized } from '~/lib/api/unauthorized-link';
// eslint-disable-next-line import/first
import { authClient } from '~/lib/auth/client';
// eslint-disable-next-line import/first
import { expectAuthLink, isAuthLinkExpected } from '~/lib/auth/expected-link';
// eslint-disable-next-line import/first
import { __setCookie } from '../../../__mocks__/auth-client';
// eslint-disable-next-line import/first
import { changeActiveOrganization, holdLostSession, hydrateAuth, setSession, signOut, useAuthStore } from './use-auth-store';

const task = {
  clientId: 'c1',
  projectId: 'p1',
  taskId: 't1',
  description: 'Web',
  clientName: 'Kunde A',
  projectName: 'Projekt B',
} as unknown as RecentTask;

// `AuthSession` er udledt af better-auth og typiserer ikke i testmiljøet.
function sessionFor(userId: string): AuthSession {
  return { user: { id: userId } } as unknown as AuthSession;
}

beforeEach(() => {
  mockMemory.clear();
  __setCookie('');
  mockClearQueue.mockClear();
  mockAdoptOwner.mockClear();
  mockSetActiveOrgId.mockClear();
  mockForgetPushSession.mockClear();
  mockSetPendingStop.mockClear();
  mockHandOver.mockClear();
  mockResetTimer.mockClear();
  mockClearQueries.mockClear();
  mockShowMessage.mockClear();
  mockQueueTimerStop.mockReset();
  mockOwner.id = undefined;
  mockQueueItems.length = 0;
  mockJournal.current = null;
  mockTimer.state = { startTime: null, pendingSync: false };
  useAuthStore.setState({ status: 'idle', session: null });
});

it('ignorerer et forsinket sessionsvar efter et nyere genforsøg', async () => {
  __setCookie('session=test');
  let resolveFirst!: (response: { data: AuthSession; error: null }) => void;
  jest.mocked(authClient.getSession)
    .mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirst = resolve;
    }))
    .mockResolvedValueOnce({ data: null, error: null } as Awaited<ReturnType<typeof authClient.getSession>>);

  const calls = jest.mocked(authClient.getSession).mock.calls.length;
  const first = hydrateAuth();
  // Vent, til det første forsøg venter på serveren, før det nyere starter.
  for (let i = 0; i < 20 && jest.mocked(authClient.getSession).mock.calls.length === calls; i++)
    await Promise.resolve();
  expect(resolveFirst).toBeDefined();
  await hydrateAuth();
  expect(useAuthStore.getState().status).toBe('signOut');

  resolveFirst({ data: sessionFor('bruger-1'), error: null });
  await first;

  expect(useAuthStore.getState().status).toBe('signOut');
  expect(useAuthStore.getState().session).toBeNull();
  expect(mockAdoptOwner).not.toHaveBeenCalled();
  expect(useAuthStore.getState().offlineUserId).toBeNull();
});

it('afviser hydreringen, når sessionscookien ikke kan læses, så opstarten viser fejlskærmen', async () => {
  const error = new Error('SecureStore utilgængelig');
  const cookieSpy = jest.spyOn(require('~/lib/auth/client'), 'getSessionCookie').mockRejectedValueOnce(error);

  await expect(hydrateAuth()).rejects.toBe(error);

  expect(useAuthStore.getState().status).toBe('idle');
  expect(useAuthStore.getState().checking).toBe(false);
  cookieSpy.mockRestore();
});

it('ignorerer en forældet cookiefejl, efter en nyere hydrering er afsluttet', async () => {
  let rejectFirst!: (error: Error) => void;
  const cookieSpy = jest.spyOn(require('~/lib/auth/client'), 'getSessionCookie')
    .mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectFirst = reject;
    }));

  const first = hydrateAuth();
  await hydrateAuth();
  expect(useAuthStore.getState().status).toBe('signOut');

  rejectFirst(new Error('SecureStore utilgængelig'));
  await expect(first).resolves.toBeUndefined();

  expect(useAuthStore.getState().status).toBe('signOut');
  expect(useAuthStore.getState().checking).toBe(false);
  cookieSpy.mockRestore();
});

it('genopbygger navigationen i stedet for at afvise organisationsskiftet, når cookien ikke kan læses bagefter', async () => {
  useAuthStore.setState({ status: 'signIn', session: sessionFor('bruger-1'), checking: false });
  const navigationKey = useAuthStore.getState().navigationKey;
  const change = jest.fn(async () => {});
  const cookieSpy = jest.spyOn(require('~/lib/auth/client'), 'getSessionCookie').mockRejectedValueOnce(new Error('SecureStore utilgængelig'));

  await expect(changeActiveOrganization(change)).resolves.toBeUndefined();

  expect(change).toHaveBeenCalled();
  expect(useAuthStore.getState().status).toBe('signIn');
  expect(useAuthStore.getState().checking).toBe(false);
  expect(useAuthStore.getState().navigationKey).toBe(navigationKey + 1);
  cookieSpy.mockRestore();
});

it('holder køen tilbage, FØR organisationen skifter på serveren', async () => {
  useAuthStore.setState({ status: 'signIn', session: sessionFor('bruger-1'), checking: false });
  // Ellers sender en dræning, der kører under skiftet, org A's poster til org B.
  const change = jest.fn(async () => {
    expect(mockSetActiveOrgId).toHaveBeenCalledWith(undefined);
  });

  await changeActiveOrganization(change);

  expect(change).toHaveBeenCalledTimes(1);
});

it('venter ikke længere på et login-link, når en konto er logget ind', () => {
  expectAuthLink();
  setSession(sessionFor('bruger-1'));
  expect(isAuthLinkExpected()).toBe(false);
});

describe('signOut', () => {
  it('glemmer den hurtige start, så næste konto ikke starter den forrige kundes arbejde', async () => {
    rememberQuickStart(task);
    expect(readQuickStart()).not.toBeNull();

    await signOut();

    expect(readQuickStart()).toBeNull();
  });

  it('ryder stadig offline-køen og sessionen', async () => {
    rememberQuickStart(task);
    await signOut();
    expect(mockClearQueue).toHaveBeenCalled();
    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().status).toBe('signOut');
  });

  it('sletter kladderne, når kun køen ved, hvem der var logget ind', async () => {
    const draft = { values: { name: 'Test' }, changed: ['name' as const], context: '' };
    const mine = { user: 'bruger-1', server: 's', org: null };
    const other = { user: 'bruger-2', server: 's', org: null };
    saveDraft(mine, 'kunde', draft);
    saveDraft(other, 'kunde', draft);
    mockOwner.id = 'bruger-1';

    await signOut();

    expect(readDraft(mine, 'kunde')).toBeNull();
    expect(readDraft(other, 'kunde')).not.toBeNull();
    removeDraftsOf('bruger-2');
  });
});

describe('session, der forsvinder under os', () => {
  // Review-fund 29/9: oprydningen lå kun i `signOut`, men en udløbet eller
  // tilbagekaldt cookie går gennem `setSession(null)` — bl.a. fra `hydrate()`
  // når der ikke er cookie. Uden rydningen arvede næste konto på enheden
  // brugernes navne, stop-journal og timertilstand.
  it('ryder det brugerbundede state, selv uden cookie ved kold start', async () => {
    rememberQuickStart(task);
    setSession(sessionFor('bruger-1'));

    await hydrateAuth();

    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().status).toBe('signOut');
    expect(readQuickStart()).toBeNull();
    // Et afbrudt stop er usendt tid: det gøres færdigt ved næste login.
    expect(mockSetPendingStop).not.toHaveBeenCalled();
    expect(mockResetTimer).toHaveBeenCalled();
    expect(mockClearQueries).toHaveBeenCalled();
  });

  it('lader næste konto registrere sit eget push-token', () => {
    setSession(sessionFor('bruger-1'));
    mockForgetPushSession.mockClear();

    setSession(null);

    expect(mockForgetPushSession).toHaveBeenCalled();
  });

  it('beholder den usendte offline-kø — en udløbet session er ikke et valg', async () => {
    setSession(sessionFor('bruger-1'));

    await hydrateAuth();

    expect(mockClearQueue).not.toHaveBeenCalled();
  });

  it('giver køen tilbage til samme bruger, men ikke til en anden konto', () => {
    setSession(sessionFor('bruger-1'));
    setSession(sessionFor('bruger-1'));
    expect(mockAdoptOwner).toHaveBeenLastCalledWith('bruger-1');

    setSession(sessionFor('bruger-2'));
    expect(mockAdoptOwner).toHaveBeenLastCalledWith('bruger-2');
  });
});

it('afmelder push, mens login-cookien stadig findes, før serveren logger ud', async () => {
  mockOrder.length = 0;
  jest.mocked(authClient.signOut).mockImplementationOnce(async () => {
    mockOrder.push('signOut');
    return {};
  });
  setSession(sessionFor('bruger-1'));
  await signOut();
  expect(mockOrder).toEqual(['push', 'signOut']);
  expect(useAuthStore.getState().status).toBe('signOut');
});

describe('en session, serveren har tilbagekaldt', () => {
  const revoked = { data: null, error: null } as Awaited<ReturnType<typeof authClient.getSession>>;

  it('sender brugeren til login med en forklaring og beholder køen', async () => {
    __setCookie('session=test');
    setSession(sessionFor('bruger-1'));
    jest.mocked(authClient.getSession).mockResolvedValueOnce(revoked);

    await hydrateAuth();

    expect(useAuthStore.getState().status).toBe('signOut');
    expect(mockClearQueue).not.toHaveBeenCalled();
    expect(mockShowMessage).toHaveBeenCalledTimes(1);
    expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.session_ended', type: 'warning' }));
  });

  it('forklarer det ikke to gange, og ikke efter et log ud, brugeren selv valgte', async () => {
    __setCookie('session=test');
    setSession(sessionFor('bruger-1'));
    await signOut();
    __setCookie('session=test');
    jest.mocked(authClient.getSession).mockResolvedValueOnce(revoked);

    await hydrateAuth();

    expect(mockShowMessage).not.toHaveBeenCalled();
  });
});

describe('netskift, når cookien allerede er slettet', () => {
  it('forklarer, hvorfor login-skærmen kommer', async () => {
    setSession(sessionFor('bruger-1'));
    await hydrateAuth();
    expect(useAuthStore.getState().status).toBe('signOut');
    expect(mockShowMessage).toHaveBeenCalledTimes(1);
    expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.session_ended' }));
  });

  it('venter på en åben tidsformular', async () => {
    setSession(sessionFor('bruger-1'));
    const release = holdLostSession();
    await hydrateAuth();
    expect(useAuthStore.getState()).toMatchObject({ status: 'signIn', checking: false });
    release();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(useAuthStore.getState().status).toBe('signOut');
  });

  it('siger intet til en, der aldrig har været logget ind', async () => {
    await hydrateAuth();
    expect(useAuthStore.getState().status).toBe('signOut');
    expect(mockShowMessage).not.toHaveBeenCalled();
  });
});

describe('beskeden om en lukket session', () => {
  it.each([
    ['en post i køen', () => mockQueueItems.push({ id: 'k1' })],
    ['et afbrudt stop', () => (mockJournal.current = { stoppedAt: '2026-12-25T09:00:00.000Z' })],
    ['en timer, serveren aldrig har set', () => (mockTimer.state = { startTime: '2026-12-25T08:00:00.000Z', pendingSync: true })],
  ])('lover kun, at tid bliver sendt, når telefonen har %s', async (_what, arrange) => {
    setSession(sessionFor('bruger-1'));
    arrange();
    await hydrateAuth();
    expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.session_ended_unsent' }));
  });

  it('lover ikke at sende en post, serveren har afvist endeligt', async () => {
    setSession(sessionFor('bruger-1'));
    mockQueueItems.push({ id: 'k1', failed: true, lastError: 'Projektet er lukket' });
    await hydrateAuth();
    expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.session_ended' }));
  });
});

type Reply = Awaited<ReturnType<typeof authClient.getSession>>;
const getSession = jest.mocked(authClient.getSession);
const gone = { data: null, error: null } as Reply;
const alive = { data: sessionFor('bruger-1'), error: null } as unknown as Reply;

async function settle() {
  for (let i = 0; i < 10; i++)
    await Promise.resolve();
}

function openAppSignedIn() {
  getSession.mockReset();
  getSession.mockResolvedValue(gone);
  __setCookie('session=test');
  useAuthStore.setState({ status: 'signIn', session: null });
  setSession(sessionFor('bruger-1'));
}

describe('401 fra et kald, mens appen er åben', () => {
  beforeEach(openAppSignedIn);

  it('spørger serveren én gang ved flere samtidige 401 og logger ud med en forklaring', async () => {
    reportUnauthorized();
    reportUnauthorized();
    reportUnauthorized();
    await settle();
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(getSession).toHaveBeenCalledWith(expect.objectContaining({ query: { disableCookieCache: true } }));
    expect(useAuthStore.getState().status).toBe('signOut');
    expect(mockShowMessage).toHaveBeenCalledTimes(1);
    expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth.session_ended' }));
    expect(mockClearQueue).not.toHaveBeenCalled();
  });

  it('logger også ud, når sessionstjekket selv svarer 401', async () => {
    getSession.mockResolvedValue({ data: null, error: { status: 401 } } as unknown as Reply);
    reportUnauthorized();
    await settle();
    expect(useAuthStore.getState().status).toBe('signOut');
  });

  it('bliver logget ind, når sessionstjekket svarer 403: det siger intet om sessionen', async () => {
    getSession.mockResolvedValue({ data: null, error: { status: 403 } } as unknown as Reply);
    reportUnauthorized();
    await settle();
    expect(useAuthStore.getState().status).toBe('signIn');
    expect(mockShowMessage).not.toHaveBeenCalled();
  });

  it('bliver logget ind, når sessionen lever, og spørger ikke igen lige efter', async () => {
    getSession.mockResolvedValue(alive);
    const key = useAuthStore.getState().navigationKey;
    reportUnauthorized();
    await settle();
    reportUnauthorized();
    await settle();
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe('signIn');
    // Skærmen, brugeren er i gang med, må ikke bygges op på ny.
    expect(useAuthStore.getState().navigationKey).toBe(key);
    expect(mockShowMessage).not.toHaveBeenCalled();
  });

  it('spørger igen, når der er gået et stykke tid', async () => {
    getSession.mockResolvedValue(alive);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    reportUnauthorized();
    await settle();
    clock.mockReturnValue(now + 31_000);
    getSession.mockResolvedValue(gone);
    reportUnauthorized();
    await settle();
    clock.mockRestore();
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().status).toBe('signOut');
  });

  it('bliver logget ind, når tjekket ikke når serveren, og prøver igen ved næste 401', async () => {
    getSession.mockRejectedValueOnce(new TypeError('Network request failed'));
    reportUnauthorized();
    await settle();
    getSession.mockResolvedValueOnce({ data: null, error: { status: 503 } } as unknown as Reply);
    reportUnauthorized();
    await settle();
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().status).toBe('signIn');
    expect(mockShowMessage).not.toHaveBeenCalled();
  });
});

describe('401, hvor sessionen ikke skal tjekkes', () => {
  beforeEach(openAppSignedIn);

  it('spørger ikke under et organisationsskift', async () => {
    getSession.mockResolvedValue(alive);
    await changeActiveOrganization(async () => {
      reportUnauthorized();
      await settle();
      expect(getSession).not.toHaveBeenCalled();
    });
  });

  it('spørger ikke, når brugeren selv logger ud eller allerede er logget ud', async () => {
    const leaving = signOut();
    reportUnauthorized();
    await leaving;
    reportUnauthorized();
    await settle();
    expect(getSession).not.toHaveBeenCalled();
    expect(mockShowMessage).not.toHaveBeenCalled();
  });

  it('ignorerer et svar, der kommer efter et nyt login', async () => {
    let reply!: (value: Reply) => void;
    getSession.mockImplementationOnce(() => new Promise((resolve) => {
      reply = resolve;
    }));
    reportUnauthorized();
    setSession(sessionFor('bruger-1'));
    reply(gone);
    await settle();
    expect(useAuthStore.getState().status).toBe('signIn');
  });
});

describe('en åben tidsformular', () => {
  beforeEach(openAppSignedIn);
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));

  it('holder login-skærmen tilbage, til formularen er lukket', async () => {
    const release = holdLostSession();
    reportUnauthorized();
    await settle();
    expect(useAuthStore.getState().status).toBe('signIn');
    expect(mockShowMessage).not.toHaveBeenCalled();
    // Svaret kendes: flere 401 fra formularens egne kald spørger ikke igen.
    reportUnauthorized();
    await settle();
    expect(getSession).toHaveBeenCalledTimes(1);

    release();
    await tick();
    expect(useAuthStore.getState().status).toBe('signOut');
    expect(mockShowMessage).toHaveBeenCalledTimes(1);
  });

  it('spærrer ikke skærmen, når det er hydreringen, der finder sessionen lukket', async () => {
    const release = holdLostSession();
    await hydrateAuth();
    expect(useAuthStore.getState()).toMatchObject({ status: 'signIn', checking: false });
    release();
    await tick();
    expect(useAuthStore.getState().status).toBe('signOut');
  });

  it('gør intet ved lukning, når sessionen lever', async () => {
    holdLostSession()();
    await tick();
    expect(useAuthStore.getState().status).toBe('signIn');
  });

  it('glemmer den mistede session efter et nyt login', async () => {
    const release = holdLostSession();
    reportUnauthorized();
    await settle();
    setSession(sessionFor('bruger-1'));
    release();
    await tick();
    expect(useAuthStore.getState().status).toBe('signIn');
  });
});

describe('en timer, serveren aldrig har set', () => {
  const local = { startTime: '2026-12-25T08:00:00.000Z', pendingSync: true };

  beforeEach(() => {
    setSession(sessionFor('bruger-1'));
    mockOwner.id = 'bruger-1';
    mockResetTimer.mockClear();
  });

  it('kører videre, når sessionen forsvinder, og samme konto logger ind igen', () => {
    mockTimer.state = local;
    setSession(null);
    setSession(sessionFor('bruger-1'));
    expect(mockResetTimer).not.toHaveBeenCalled();
    expect(mockQueueTimerStop).not.toHaveBeenCalled();
  });

  it('ryddes stadig, når serveren kender den', () => {
    mockTimer.state = { ...local, pendingSync: false };
    setSession(null);
    expect(mockResetTimer).toHaveBeenCalled();
  });

  it('ryddes, når brugeren selv logger ud', async () => {
    mockTimer.state = local;
    await signOut();
    expect(mockResetTimer).toHaveBeenCalled();
    expect(mockSetPendingStop).toHaveBeenCalledWith(null);
    expect(mockQueueTimerStop).not.toHaveBeenCalled();
  });

  it('gemmes i ejerens kø, før en anden konto overtager telefonen', () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-25T10:00:00.000Z').getTime());
    mockTimer.state = local;
    setSession(null);
    clock.mockRestore();
    mockAdoptOwner.mockClear();
    mockQueueTimerStop.mockImplementation(() => {
      expect(mockAdoptOwner).not.toHaveBeenCalled();
      expect(mockResetTimer).not.toHaveBeenCalled();
    });
    setSession(sessionFor('bruger-2'));
    expect(mockQueueTimerStop).toHaveBeenCalledTimes(1);
    expect(mockQueueTimerStop).toHaveBeenCalledWith(local, 'timer.default_description', { now: new Date('2026-12-25T10:00:00.000Z') });
    expect(mockResetTimer).toHaveBeenCalled();
    expect(mockHandOver).toHaveBeenCalledWith('bruger-1', 'bruger-2');
    expect(mockAdoptOwner).toHaveBeenCalledWith('bruger-2');
  });

  describe('sluttidspunktet, når en anden konto logger ind senere', () => {
    const lostAt = new Date('2026-12-25T10:00:00.000Z').getTime();
    const later = new Date('2026-12-27T07:00:00.000Z').getTime();
    let clock: jest.SpyInstance;
    beforeEach(() => {
      clock = jest.spyOn(Date, 'now').mockReturnValue(lostAt);
      mockTimer.state = local;
    });
    afterEach(() => clock.mockRestore());

    it('er det øjeblik, sessionen forsvandt, også efter en genstart af appen', () => {
      setSession(null);
      clock.mockReturnValue(later);
      // Kold start uden cookie går samme vej igen og må ikke flytte tidspunktet.
      useAuthStore.setState({ status: 'idle', session: null });
      setSession(null);
      setSession(sessionFor('bruger-2'));
      expect(mockQueueTimerStop).toHaveBeenCalledWith(local, 'timer.default_description', { now: new Date(lostAt) });
    });

    it('glemmes, når ejeren selv logger ind igen', () => {
      setSession(null);
      setSession(sessionFor('bruger-1'));
      clock.mockReturnValue(later);
      setSession(sessionFor('bruger-2'));
      expect(mockQueueTimerStop).toHaveBeenCalledWith(local, 'timer.default_description', { now: undefined });
    });
  });
});
