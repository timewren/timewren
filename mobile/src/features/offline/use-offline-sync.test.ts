const mockMemory = new Map<string, string>();

jest.mock('~/lib/storage', () => ({
  storage: {
    getString: (k: string) => mockMemory.get(k),
    set: (k: string, v: string) => mockMemory.set(k, v),
    remove: (k: string) => mockMemory.delete(k),
  },
}));

const mockCounter = { n: 0 };
jest.mock('expo-crypto', () => ({ randomUUID: () => `uuid-${++mockCounter.n}` }));

jest.mock('expo-network', () => ({ addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })) }));

type DrainDeps = { onTimerStart: (item: unknown, outcome: { kind: string }, dropped: number) => void };
const mockDrain = jest.fn(async (_deps: DrainDeps) => ({ succeeded: 0 }));
jest.mock('./drain', () => ({ drainQueue: (deps: DrainDeps) => mockDrain(deps) }));
jest.mock('./timer-offline', () => ({ applyStartOutcomeLocally: jest.fn() }));

const mockCaps = { hasData: true, isLoading: false, isError: false, orgId: 'org-a' as string | null };
jest.mock('~/features/capabilities/use-capabilities', () => ({ useCapabilities: () => mockCaps }));

jest.mock('~/features/auth/use-auth-store', () => ({ useAuthStore: { use: { status: () => 'signIn' } } }));

jest.mock('~/lib/api', () => {
  const invalidate = jest.fn();
  const utils = { time: { invalidate }, prepaid: { invalidate }, dashboard: { invalidate }, timerSync: { invalidate } };
  return { trpc: { useUtils: () => utils } };
});

jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));

// eslint-disable-next-line import/first
import { onlineManager } from '@tanstack/react-query';
// eslint-disable-next-line import/first
import { act, renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { showMessage } from '~/lib/notify';
// eslint-disable-next-line import/first
import { offlineQueue, useOfflineQueue } from './queue-store';
// eslint-disable-next-line import/first
import { useOfflineSync } from './use-offline-sync';

const createPayload = { description: 'Web', hours: 1.5, date: '2026-09-06', isBillable: true };

/** Lad effekter og løfter (drain er async) løbe færdig. */
const flush = () => act(() => Promise.resolve());

describe('useOfflineSync', () => {
  beforeEach(() => {
    mockMemory.clear();
    mockDrain.mockClear();
    mockCaps.hasData = true;
    mockCaps.isLoading = false;
    mockCaps.orgId = 'org-a';
    useOfflineQueue.setState({ items: [], isOnline: false, isSyncing: false, ownerUserId: undefined, activeOrgId: undefined });
  });

  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it('sender køen, når forbindelsen kommer tilbage, mens appen er åben', async () => {
    onlineManager.setOnline(false);
    offlineQueue().enqueue({ type: 'time.create', payload: createPayload });
    renderHook(() => useOfflineSync());
    await flush();
    expect(mockDrain).not.toHaveBeenCalled();

    // Provideren melder først online, når sessionen er tjekket — efter
    // expo-network-eventet. Det er dét øjeblik, køen skal sendes.
    await act(async () => {
      onlineManager.setOnline(true);
    });
    expect(mockDrain).toHaveBeenCalledTimes(1);
  });

  it('prøver igen, når organisationen bliver kendt efter kold start', async () => {
    onlineManager.setOnline(true);
    mockCaps.hasData = false;
    mockCaps.isLoading = true;
    offlineQueue().enqueue({ type: 'time.create', payload: createPayload });
    const { rerender } = renderHook(() => useOfflineSync());
    await flush();
    mockDrain.mockClear();

    mockCaps.hasData = true;
    mockCaps.isLoading = false;
    rerender({});
    await flush();
    expect(mockDrain).toHaveBeenCalled();
    expect(offlineQueue().activeOrgId).toBe('org-a');
  });

  it.each([
    ['timer_started', 1],
    ['timer_paused', 0],
  ])('kvitterer ikke oven på en advarsel om timeren (%s)', async (kind, receipts) => {
    onlineManager.setOnline(true);
    (showMessage as jest.Mock).mockClear();
    mockDrain.mockImplementationOnce(async (deps) => {
      deps.onTimerStart({}, { kind }, 0);
      return { succeeded: 1 };
    });
    offlineQueue().enqueue({ type: 'time.create', payload: createPayload });
    renderHook(() => useOfflineSync());
    await flush();
    expect(showMessage).toHaveBeenCalledTimes(receipts);
  });

  it('regner organisationen for ukendt, mens hentningen er på pause uden net', async () => {
    // Et kald på pause er hverken `isLoading` eller `isError`, og `orgId` er null.
    mockCaps.hasData = false;
    mockCaps.orgId = null;
    renderHook(() => useOfflineSync());
    await flush();
    expect(offlineQueue().activeOrgId).toBeUndefined();
  });
});
