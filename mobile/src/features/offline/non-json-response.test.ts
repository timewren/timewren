import type { TimerPersisted } from '~/features/timer/timer-logic';
import { MutationObserver, QueryObserver } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react-native';
import { showMessage } from 'react-native-flash-message';
import { stopTimerNow } from '~/features/timer/stop-timer';
import { getPendingStop, recoverPendingStop, setPendingStop } from '~/features/timer/timer-recovery';
import { getTimerState, timerActions } from '~/features/timer/timer-store';
import { useTimerCommands } from '~/features/timer/use-timer-commands';
import { errorMessage, trpcClient } from '~/lib/api';
import { queryClient } from '~/lib/api/provider';
import { captureError } from '~/lib/monitoring';
import { drainQueue } from './drain';
import { offlineQueue } from './queue-store';
import { runOrQueue } from './run-or-queue';

/**
 * Hele vejen fra HTTP-svar til kø, timer og besked (#117): kun `fetch` er falsk.
 * Et svar uden JSON kommer fra en loginside, en proxy eller en afbrudt overførsel.
 */

const mockDisk = new Map<string, string>();
jest.mock('~/lib/storage', () => ({
  storage: {
    getString: (key: string) => mockDisk.get(key),
    set: (key: string, value: string) => mockDisk.set(key, value),
    remove: (key: string) => mockDisk.delete(key),
  },
  // Timerens aktivitetsvalg.
  getItem: () => null,
  setItem: async () => {},
  removeItem: async () => {},
}));
jest.mock('react-native-flash-message', () => ({ showMessage: jest.fn() }));
jest.mock('@dev-plugins/react-query', () => ({ useReactQueryDevTools: jest.fn() }));
jest.mock('~/lib/monitoring', () => ({ captureError: jest.fn() }));
jest.mock('~/lib/i18n', () => ({ translate: (key: string) => key }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` };
});

const START = '2026-12-25T08:00:00.000Z';
const originalFetch = globalThis.fetch;

/** Som React Natives `Response`: `json()` læser teksten og parser den. */
function reply(body: string) {
  return { ok: true, status: 200, json: async () => JSON.parse(body) } as Response;
}

/** Procedurer i `known` svarer rigtigt, resten svarer med `body`. */
function serve(body: string, known: Record<string, unknown> = {}) {
  const calls: string[] = [];
  globalThis.fetch = jest.fn(async (url: string) => {
    const paths = url.split('?')[0]!.split('/').pop()!.split(',');
    calls.push(...paths);
    return paths.every(path => path in known)
      ? reply(JSON.stringify(paths.map(path => ({ result: { data: { json: known[path] } } }))))
      : reply(body);
  }) as never;
  return calls;
}

function running(): TimerPersisted {
  return { ...getTimerState(), startTime: START, version: 3, pendingSync: false, sessionId: 's1' };
}

const server = { isRunning: true, startTime: START, version: 3, sessionId: 's1', intent: null, elapsedSeconds: 0, baseSeconds: 0 };

beforeEach(() => {
  jest.clearAllMocks();
  mockDisk.clear();
  offlineQueue().clearAll();
  setPendingStop(null);
  timerActions().reset(0);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  queryClient.clear();
});

describe.each([
  ['et tomt svar', ''],
  ['en HTML-side', '<!DOCTYPE html><html><body>Log ind på netværket</body></html>'],
])('%s med status 200', (_name, body) => {
  it('starter timeren lokalt og lægger starten i køen', async () => {
    serve(body);
    const deps = { reconcile: jest.fn(async () => {}), setBusy: jest.fn(), utils: { timerSync: { invalidate: jest.fn() } } } as never;
    const { result } = renderHook(() => useTimerCommands(deps));
    await expect(result.current.start({ description: 'Test' })).resolves.toBe(true);
    expect(getTimerState()).toMatchObject({ description: 'Test', pendingSync: true });
    expect(getTimerState().startTime).not.toBeNull();
    expect(offlineQueue().items).toMatchObject([{ type: 'timer.start' }]);
    expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'timer.started_offline' }));
    expect(captureError).not.toHaveBeenCalled();
  });

  it('beholder timeren og stoptidspunktet, når stoppet ikke når serveren', async () => {
    serve(body);
    timerActions().replace(running());
    await expect(stopTimerNow({ reconcile: async () => {} })).resolves.toBe(false);
    expect(getTimerState().startTime).toBe(START);
    expect(getPendingStop()?.state.startTime).toBe(START);
    expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'common.no_server' }));
    expect(captureError).not.toHaveBeenCalled();
  });

  it('frigiver ikke stoppet, når kun svaret på gemningen mangler', async () => {
    const calls = serve(body, {
      'timerSync.getStateWithVersion': server,
      'timerSync.claimForStop': { success: true, version: 4 },
      'timerSync.getState': { taskId: null },
      'time.list': { entries: [] },
      'prepaid.list': [],
    });
    timerActions().replace(running());
    await expect(stopTimerNow({ reconcile: async () => {} })).resolves.toBe(false);
    expect(calls).toContain('time.create');
    expect(calls).not.toContain('timerSync.cancelStop');
    expect(getPendingStop()?.state.startTime).toBe(START);
    expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'timer.save_uncertain' }));
    expect(captureError).not.toHaveBeenCalled();
  });

  it('beholder et afbrudt stop, når genoptagelsen heller ikke får svar', async () => {
    // Første læsning lykkes, og resten af kæden får intet svar.
    let first = true;
    globalThis.fetch = jest.fn(async () => {
      const answer = first ? JSON.stringify([{ result: { data: { json: server } } }]) : body;
      first = false;
      return reply(answer);
    }) as never;
    setPendingStop({ state: running(), stoppedAt: '2026-12-25T09:00:00.000Z' });
    await expect(recoverPendingStop()).resolves.toEqual({ kind: 'resumed', saved: false });
    expect(getPendingStop()?.stoppedAt).toBe('2026-12-25T09:00:00.000Z');
    expect(captureError).not.toHaveBeenCalled();
  });

  it('gemmer tiden i køen som ubekræftet og beholder den efter en ny dræning', async () => {
    serve(body);
    const payload = { description: 'Test', hours: 1.5, date: '2026-12-25', isBillable: true };
    await expect(runOrQueue({ type: 'time.create', payload }, () => trpcClient.time.create.mutate(payload)))
      .resolves
      .toEqual({ kind: 'queued' });
    expect(offlineQueue().items).toMatchObject([{ type: 'time.create', payload, meta: { unconfirmed: true } }]);
    await drainQueue();
    expect(offlineQueue().items).toMatchObject([{ payload, failed: false }]);
    expect(captureError).not.toHaveBeenCalled();
  });

  it('viser en forståelig besked og rapporterer hverken queries eller mutationer', async () => {
    serve(body);
    const query = new QueryObserver(queryClient, { queryKey: ['x'], retry: false, queryFn: () => trpcClient.mobile.getCapabilities.query() });
    const { error } = await query.refetch();
    expect(errorMessage(error)).toBe('common.no_server');
    const mutation = new MutationObserver(queryClient, { mutationFn: () => trpcClient.time.delete.mutate({ id: 'e1' }) });
    await expect(mutation.mutate()).rejects.toBeDefined();
    expect(captureError).not.toHaveBeenCalled();
  });
});
