import * as React from 'react';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { discardDraft } from '~/features/drafts/use-form-draft';
import { offlineQueue } from '~/features/offline/queue-store';
import { act, cleanup, screen, setup, waitFor } from '~/lib/test-utils';
import { PrepaidFormScreen } from './prepaid-form-screen';

let mockParams: { id?: string } = {};
const mockUpdate = jest.fn();
/** Det, serveren har nu, og det, skærmens cache viser. Web kan ændre serveren imens. */
const mockServer: Record<string, Record<string, unknown>> = {};
const mockCache: Record<string, Record<string, unknown>> = {};
const mockNet = { offline: false };
const mockFetch = jest.fn(async ({ id }: { id: string }) => {
  if (mockNet.offline)
    throw new Error('offline');
  mockCache[id] = { ...mockServer[id] };
  return mockCache[id];
});

jest.mock('expo-router', () => {
  const navigation = { addListener: () => () => {} };
  return {
    useLocalSearchParams: () => mockParams,
    useNavigation: () => navigation,
    useRouter: () => ({ back: jest.fn() }),
  };
});
jest.mock('~/lib/api', () => {
  return {
    errorMessage: () => 'fejl',
    trpc: {
      useUtils: () => ({ prepaid: { invalidate: jest.fn(), getById: { fetch: mockFetch } }, clients: { invalidate: jest.fn() } }),
      clients: { list: { useQuery: () => ({ data: [], isError: false }) } },
      prepaid: {
        getById: { useQuery: ({ id }: { id: string }) => ({ data: mockCache[id], isLoading: false, isError: false, refetch: jest.fn() }) },
        create: { useMutation: () => ({ mutate: jest.fn(), isPending: false }) },
        update: { useMutation: () => ({ mutate: mockUpdate, isPending: false }) },
      },
    },
  };
});

function pkg(id: string) {
  return {
    id,
    name: `Kort ${id}`,
    clientId: 'c1',
    totalHours: '10',
    usedHours: '0',
    hourlyRate: '800',
    purchaseDate: '2026-11-01T00:00:00.000Z',
    expiryDate: null,
    description: null,
    autoDeduct: true,
    overdraftPolicy: 'block',
    clipSizeMinutes: null,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockNet.offline = false;
  for (const id of ['p1', 'p2']) {
    mockServer[id] = pkg(id);
    mockCache[id] = pkg(id);
  }
  offlineQueue().clearAll();
  act(() => {
    useAuthStore.setState({ status: 'signIn', session: { user: { id: 'a' } } as never });
    offlineQueue().setActiveOrgId('org-1');
  });
  // Hver test starter uden den forriges kladder.
  for (const form of ['prepaid/new', 'prepaid/p1', 'prepaid/p2'])
    discardDraft(form);
});

afterEach(cleanup);

/** Skærmen lukkes uden `beforeRemove`, som når login-skærmen tager over: kladden bliver. */
function open(params: { id?: string }) {
  mockParams = params;
  return setup(<PrepaidFormScreen />);
}

it('holder kladden til et nyt klippekort ude af et eksisterende, og hvert kort har sin egen', async () => {
  const fresh = open({});
  await fresh.user.type(screen.getByTestId('prepaid-name'), 'Nyt kort');
  fresh.unmount();

  const first = open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-name')).toHaveDisplayValue('Kort p1');
  await first.user.type(screen.getByTestId('prepaid-name'), ' rettet');
  first.unmount();

  const second = open({ id: 'p2' });
  expect(screen.getByTestId('prepaid-name')).toHaveDisplayValue('Kort p2');
  second.unmount();

  const again = open({});
  expect(screen.getByTestId('prepaid-name')).toHaveDisplayValue('Nyt kort');
  again.unmount();

  const edit = open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-name')).toHaveDisplayValue('Kort p1 rettet');
  await edit.user.press(screen.getByTestId('prepaid-submit'));
  await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
  expect(mockUpdate).toHaveBeenCalledWith({ id: 'p1', data: expect.objectContaining({ name: 'Kort p1 rettet' }) });
});

/** Hvad `prepaid.update` fik sidst. */
const sent = () => mockUpdate.mock.calls.at(-1)?.[0].data;

it('ruller ikke en opfyldning tilbage, når genhentningen lander i en åben formular', async () => {
  const r = open({ id: 'p1' });
  mockServer.p1 = { ...mockServer.p1, totalHours: '20' };
  mockCache.p1 = { ...mockServer.p1 };
  r.rerender(<PrepaidFormScreen />);
  await r.user.type(screen.getByTestId('prepaid-name'), ' x');
  await r.user.press(screen.getByTestId('prepaid-submit'));
  await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
  expect(sent()).toMatchObject({ name: 'Kort p1 x', totalHours: 20 });
});

it('henter kortet friskt før gem, så en forældet cache ikke skriver 10 timer tilbage', async () => {
  const r = open({ id: 'p1' });
  mockServer.p1 = { ...mockServer.p1, totalHours: '20', autoDeduct: false };
  await r.user.type(screen.getByTestId('prepaid-name'), ' x');
  await r.user.press(screen.getByTestId('prepaid-submit'));
  await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
  expect(sent()).toMatchObject({ name: 'Kort p1 x', totalHours: 20, autoDeduct: false });
});

it.each(['før gem', 'ved gem'])('gemmer ikke uset oven på samme felt ændret på web (opdaget %s)', async (when) => {
  const r = open({ id: 'p1' });
  await r.user.clear(screen.getByTestId('prepaid-hours'));
  await r.user.type(screen.getByTestId('prepaid-hours'), '12');
  mockServer.p1 = { ...mockServer.p1, totalHours: '20' };
  if (when === 'før gem') {
    mockCache.p1 = { ...mockServer.p1 };
    r.rerender(<PrepaidFormScreen />);
  }
  else {
    await r.user.press(screen.getByTestId('prepaid-submit'));
  }
  expect(await screen.findByTestId('prepaid-conflict')).toHaveTextContent(/20/);
  expect(mockUpdate).not.toHaveBeenCalled();
  // Brugerens eget tal står der stadig, og næste tryk gælder.
  expect(screen.getByTestId('prepaid-hours')).toHaveDisplayValue('12');
  await r.user.press(screen.getByTestId('prepaid-submit'));
  await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
  expect(sent()).toMatchObject({ totalHours: 12 });
});

it('gemmer intet, når det friske kort ikke kan hentes', async () => {
  const r = open({ id: 'p1' });
  mockNet.offline = true;
  await r.user.type(screen.getByTestId('prepaid-name'), ' x');
  await r.user.press(screen.getByTestId('prepaid-submit'));
  await waitFor(() => expect(mockFetch).toHaveBeenCalled());
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(screen.getByTestId('prepaid-name')).toHaveDisplayValue('Kort p1 x');
});

it('advarer på et brugt kort og viser, hvad der bliver tilbage', () => {
  mockCache.p1 = { ...mockCache.p1, usedHours: '4' };
  open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-used-warning')).toHaveTextContent(/4.*6/);
});

it('viser ingen advarsel på et ubrugt kort', () => {
  open({ id: 'p1' });
  expect(screen.queryByTestId('prepaid-used-warning')).toBeNull();
});

it('opdager ved gendannelse, at feltet i kladden siden er ændret på web', async () => {
  const first = open({ id: 'p1' });
  await first.user.clear(screen.getByTestId('prepaid-hours'));
  await first.user.type(screen.getByTestId('prepaid-hours'), '15');
  first.unmount();
  mockServer.p1 = { ...mockServer.p1, totalHours: '20' };
  mockCache.p1 = { ...mockServer.p1 };

  const restored = open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-hours')).toHaveDisplayValue('15');
  expect(screen.getByTestId('prepaid-conflict')).toHaveTextContent(/20/);
  // Lukkes den igen af login, inden der er gemt, skal den næste stadig sige det.
  restored.unmount();
  open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-conflict')).toHaveTextContent(/20/);
});

it('advarer ikke ved gendannelse, når andre felter er ændret på web', async () => {
  const first = open({ id: 'p1' });
  await first.user.type(screen.getByTestId('prepaid-name'), ' x');
  first.unmount();
  mockCache.p1 = { ...mockServer.p1, totalHours: '20' };
  open({ id: 'p1' });
  expect(screen.getByTestId('prepaid-hours')).toHaveDisplayValue('20');
  expect(screen.queryByTestId('prepaid-conflict')).toBeNull();
});
