import { act, renderHook } from '@testing-library/react-native';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { offlineQueue } from '~/features/offline/queue-store';
import { removeDraftsOf } from './draft-store';
import { discardDraft, useFormDraft } from './use-form-draft';

const mockDisk = new Map<string, string>();
const mockShowMessage = jest.fn();
let mockLeave: (() => void) | undefined;

jest.mock('~/lib/encrypted-storage', () => ({
  encryptedStorage: () => ({
    open: () => ({
      getString: (k: string) => mockDisk.get(k),
      set: (k: string, v: string) => mockDisk.set(k, v),
      remove: (k: string) => mockDisk.delete(k),
      getAllKeys: () => [...mockDisk.keys()],
    }),
    invalidate: jest.fn(),
  }),
}));
jest.mock('expo-router', () => {
  const navigation = {
    addListener: (_event: string, listener: () => void) => {
      mockLeave = listener;
      return () => {};
    },
  };
  return { useNavigation: () => navigation };
});
jest.mock('~/features/server/server-config', () => ({ getApiUrl: () => 'https://example.test' }));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));
jest.mock('~/lib/notify', () => ({ showMessage: (...a: unknown[]) => mockShowMessage(...a) }));
jest.mock('~/features/auth/use-auth-store', () => ({
  useAuthStore: jest.requireActual('zustand').create(() => ({ status: 'signOut', session: null, offlineUserId: null })),
}));
jest.mock('~/features/offline/queue-store', () => {
  const store = jest.requireActual('zustand').create(() => ({ activeOrgId: undefined }));
  return {
    offlineQueue: () => ({ ...store.getState(), set: store.setState }),
    useOfflineQueue: { use: { activeOrgId: () => store((s: { activeOrgId: unknown }) => s.activeOrgId) } },
  };
});

type Values = { name: string; note: string; deadline: Date | null };
type Options = Parameters<typeof useFormDraft>[2];
const EMPTY: Values = { name: '', note: '', deadline: null };

const setOrg = (activeOrgId: string | null | undefined) => (offlineQueue() as unknown as { set: (s: object) => void }).set({ activeOrgId });
function login(user: string, { org }: { org?: string } = { org: 'org-1' }) {
  act(() => {
    useAuthStore.setState({ status: 'signIn', session: { user: { id: user } } as never });
    setOrg(org);
  });
}
function loseSession() {
  act(() => {
    useAuthStore.setState({ status: 'signOut', session: null });
    setOrg(undefined);
  });
}

function open(options?: Options, initial = EMPTY, form = 'clients/new') {
  const view = renderHook(() => useFormDraft<Values>(form, () => initial, options));
  return {
    ...view,
    values: () => view.result.current.values,
    type: (patch: Partial<Values>) => act(() => view.result.current.setValues(prev => ({ ...prev, ...patch }))),
    leave: () => {
      act(() => mockLeave?.());
      view.unmount();
    },
  };
}

/** Som i appen: sessionen forsvinder først, og så lukker login-skærmen formularen. */
function interrupted(patch: Partial<Values>, options?: Options, initial = EMPTY) {
  const form = open(options, initial);
  form.type(patch);
  loseSession();
  form.leave();
}

beforeEach(() => {
  removeDraftsOf('a');
  removeDraftsOf('b');
  mockDisk.clear();
  mockShowMessage.mockClear();
  mockLeave = undefined;
  login('a');
});

it('henter det skrevne frem igen, når samme bruger logger ind', () => {
  const deadline = new Date('2026-12-28T12:00:00Z');
  interrupted({ name: 'Acme', deadline });
  login('a');

  const form = open();
  expect(form.values()).toEqual({ name: 'Acme', note: '', deadline });
  expect(form.result.current.restored).toBe(true);
  expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'common.draft_restored' }));
});

it('viser aldrig kladden til en anden konto, men giver ejeren den tilbage', () => {
  interrupted({ name: 'Acme' });
  login('b');
  const other = open();
  expect(other.values()).toEqual(EMPTY);
  other.type({ name: 'B skriver' });
  other.leave();
  loseSession();

  login('a');
  expect(open().values().name).toBe('Acme');
});

it('viser ikke kladden i en anden organisation', () => {
  interrupted({ name: 'Acme' });
  login('a', { org: 'org-2' });
  expect(open().values()).toEqual(EMPTY);
});

it('venter på organisationen og henter så kladden frem', () => {
  interrupted({ name: 'Acme' });
  login('a', {});
  const form = open();
  expect(form.values()).toEqual(EMPTY);
  act(() => setOrg('org-1'));
  expect(form.values().name).toBe('Acme');
});

it('lader ny tekst vinde, når organisationen først bliver kendt bagefter', () => {
  interrupted({ name: 'Acme' });
  login('a', {});
  const form = open();
  form.type({ name: 'Ny tekst' });
  act(() => setOrg('org-1'));
  expect(form.values().name).toBe('Ny tekst');
});

it('sletter kladden, når brugeren forlader formularen', () => {
  const form = open();
  form.type({ name: 'Acme' });
  expect(mockDisk.size).toBe(1);
  form.leave();
  expect(mockDisk.size).toBe(0);
  expect(open().values()).toEqual(EMPTY);
});

it('sletter kladden, når formularen er gemt, også selv om sessionen så forsvinder', () => {
  const form = open();
  form.type({ name: 'Acme' });
  act(() => form.result.current.clear());
  loseSession();
  form.leave();
  login('a');
  expect(open().values()).toEqual(EMPTY);
});

it('gemmer ændringer efter et gem som en ny kladde', () => {
  const form = open();
  form.type({ name: 'Acme' });
  act(() => form.result.current.clear());
  form.type({ note: 'Mere' });
  loseSession();
  form.leave();
  login('a');
  expect(open().values()).toEqual({ ...EMPTY, name: 'Acme', note: 'Mere' });
});

it('sletter kladden ved annullering, selv om organisationen er ukendt imens', () => {
  const form = open(undefined, EMPTY, 'tasks/1');
  form.type({ name: 'Acme' });
  act(() => setOrg(undefined));
  discardDraft('tasks/1');
  expect(mockDisk.size).toBe(0);
});

it('lægger kun de ændrede felter oven på serverens nyere værdier ved redigering', () => {
  interrupted({ note: 'Min note' }, { edit: true }, { ...EMPTY, name: 'Gammelt navn' });
  login('a');
  const form = open({ edit: true }, { ...EMPTY, name: 'Nyt navn' });
  expect(form.values()).toEqual({ ...EMPTY, name: 'Nyt navn', note: 'Min note' });
});

it('melder intet, når serveren allerede har ændringen', () => {
  interrupted({ name: 'Acme' }, { edit: true });
  login('a');
  const form = open({ edit: true }, { ...EMPTY, name: 'Acme' });
  expect(form.result.current.restored).toBe(false);
  expect(mockShowMessage).not.toHaveBeenCalled();
});

it('henter ikke en kladde fra en anden kundes side, men sletter den heller ikke', () => {
  interrupted({ name: 'Projekt A' }, { context: 'kunde-a' });
  login('a');
  const other = open({ context: 'kunde-b' });
  expect(other.values()).toEqual(EMPTY);
  other.leave();
  expect(open({ context: 'kunde-a' }).values().name).toBe('Projekt A');
  expect(open().values().name).toBe('Projekt A');
});

it('husker, hvilken kunde kladden kom fra, når den er hentet frem uden forvalg', () => {
  interrupted({ name: 'Projekt A' }, { context: 'kunde-a' });
  login('a');
  const fromList = open();
  expect(fromList.values().name).toBe('Projekt A');
  fromList.type({ note: 'Mere' });
  loseSession();
  fromList.leave();
  login('a');
  expect(open({ context: 'kunde-a' }).values()).toEqual({ ...EMPTY, name: 'Projekt A', note: 'Mere' });
});

it('læser kladden fra disken, når appen har været lukket', () => {
  const form = open();
  form.type({ name: 'Acme' });
  const [[key, text]] = [...mockDisk];
  removeDraftsOf('a'); // Tømmer også hukommelsen, som en genstart gør.
  mockDisk.set(key, text);
  form.unmount();
  expect(open().values().name).toBe('Acme');
});
