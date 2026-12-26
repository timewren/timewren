import type { TimerPersisted } from '~/features/timer/timer-logic';
import { onlineManager } from '@tanstack/react-query';
import { lastUsedActivity } from '~/features/activity-types/last-used';
import { stopTimerNow } from '~/features/timer/stop-timer';
import { setTimerActivity } from '~/features/timer/timer-activity';
import { getPendingStop, recoverPendingStop, setPendingStop } from '~/features/timer/timer-recovery';
import { getTimerState, timerActions } from '~/features/timer/timer-store';
import { queryClient } from '~/lib/api/provider';
import { drainQueue } from './drain';
import { offlineQueue } from './queue-store';

/**
 * Stop med aktivitet uden net og efter udløbet login: intet må gå tabt, og
 * intet må gemmes to gange. Kun `fetch` er falsk.
 */

const mockDisk = new Map<string, string>();
jest.mock('~/lib/storage', () => ({
  storage: {
    getString: (key: string) => mockDisk.get(key),
    set: (key: string, value: string) => mockDisk.set(key, value),
    remove: (key: string) => mockDisk.delete(key),
  },
  getItem: (key: string) => {
    const raw = mockDisk.get(key);
    return raw === undefined ? null : JSON.parse(raw);
  },
  setItem: async (key: string, value: unknown) => {
    mockDisk.set(key, JSON.stringify(value));
  },
  removeItem: async (key: string) => {
    mockDisk.delete(key);
  },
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

type Sent = { path: string; input: any };
type Saved = { id: string; startTime: string | null; endTime: string | null; projectId: string | null; activityTypeId: string | null };

/** En lille server: gemte poster, sessionens række og de procedurer, der skal afvise med 401. */
const server = {
  entries: [] as Saved[],
  intent: null as 'stopping' | null,
  running: true,
  rejected: new Set<string>(),
  sent: [] as Sent[],
};

function answer(path: string, input: any): unknown {
  switch (path) {
    case 'time.list':
      return { entries: server.entries };
    case 'time.create': {
      const id = `e${server.entries.length + 1}`;
      server.entries.push({ id, startTime: input.startTime ?? null, endTime: input.endTime ?? null, projectId: input.projectId ?? null, activityTypeId: input.activityTypeId ?? null });
      return { id };
    }
    case 'timerSync.getStateWithVersion':
      return server.running
        ? { isRunning: true, startTime: START, version: 3, sessionId: 's1', intent: server.intent, intentFrom: server.intent ? 'web' : null, elapsedSeconds: 3600, baseSeconds: 0, projectId: 'p1', clientId: null, description: '' }
        : { isRunning: false, startTime: null, version: 5, sessionId: null, intent: null, elapsedSeconds: 0, baseSeconds: 0 };
    case 'timerSync.getState':
      return { taskId: null };
    case 'timerSync.claimForStop':
      server.intent = 'stopping';
      return { success: true, version: 4, sessionId: 's1' };
    case 'timerSync.confirmStop':
    case 'timerSync.clear':
      server.running = false;
      server.intent = null;
      return { success: true, version: 5 };
    default:
      return {};
  }
}

function fakeFetch(url: string, init?: { body?: string }) {
  const [address, query = ''] = url.split('?');
  const paths = address!.split('/').pop()!.split(',');
  const raw = init?.body ?? decodeURIComponent(/input=([^&]*)/.exec(query)?.[1] ?? '{}');
  const inputs = JSON.parse(raw);
  const body = paths.map((path, i) => {
    const input = inputs[i]?.json;
    server.sent.push({ path, input });
    if (server.rejected.has(path))
      return { error: { json: { message: 'Du er logget ud.', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401, path } } } };
    return { result: { data: { json: answer(path, input) } } };
  });
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

const creates = () => server.sent.filter(s => s.path === 'time.create');

function running(patch: Partial<TimerPersisted> = {}): void {
  timerActions().replace({ ...getTimerState(), startTime: START, version: 3, pendingSync: false, sessionId: 's1', projectId: 'p1', ...patch });
  setTimerActivity(START, 'a1');
}

beforeEach(() => {
  mockDisk.clear();
  offlineQueue().clearAll();
  setPendingStop(null);
  timerActions().reset(0);
  Object.assign(server, { entries: [], intent: null, running: true, rejected: new Set<string>(), sent: [] });
  globalThis.fetch = jest.fn(fakeFetch) as never;
  onlineManager.setOnline(true);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  queryClient.clear();
  onlineManager.setOnline(true);
});

it('stop uden net: aktiviteten følger posten, og den sendes præcis én gang', async () => {
  running();
  onlineManager.setOnline(false);

  await expect(stopTimerNow()).resolves.toBe(true);
  expect(server.sent).toEqual([]);
  expect(getTimerState().startTime).toBeNull();
  expect(offlineQueue().items).toMatchObject([{ type: 'time.create', payload: { activityTypeId: 'a1' } }]);
  expect(lastUsedActivity('p1')).toBe('a1');

  onlineManager.setOnline(true);
  await drainQueue();
  await drainQueue();
  expect(creates()).toHaveLength(1);
  expect(server.entries).toMatchObject([{ activityTypeId: 'a1' }]);
  expect(offlineQueue().items).toEqual([]);
});

it('udløbet login ved gemningen: journalen beholdes, og næste login gemmer én post med aktiviteten', async () => {
  running();
  server.rejected.add('time.create');

  await expect(stopTimerNow()).resolves.toBe(false);
  expect(server.entries).toEqual([]);
  expect(getTimerState().startTime).toBe(START);
  expect(getPendingStop()).not.toBeNull();
  expect(offlineQueue().items).toEqual([]);

  server.rejected.clear();
  await recoverPendingStop({ fallbackDescription: 'timer' });
  await recoverPendingStop({ fallbackDescription: 'timer' });
  expect(server.entries).toMatchObject([{ activityTypeId: 'a1' }]);
  expect(server.entries).toHaveLength(1);
  expect(getPendingStop()).toBeNull();
  expect(offlineQueue().items).toEqual([]);
});

it('udløbet login ved bekræftelsen: den gemte post oprettes ikke igen', async () => {
  running();
  server.rejected.add('timerSync.confirmStop');

  await expect(stopTimerNow()).resolves.toBe(false);
  expect(server.entries).toHaveLength(1);
  expect(getPendingStop()).not.toBeNull();

  server.rejected.clear();
  await recoverPendingStop({ fallbackDescription: 'timer' });
  expect(creates()).toHaveLength(1);
  expect(server.entries).toMatchObject([{ activityTypeId: 'a1' }]);
  expect(server.running).toBe(false);
  expect(getPendingStop()).toBeNull();
});

it('udløbet login for en session startet uden net: posten venter i køen og sendes én gang', async () => {
  running({ pendingSync: true, sessionId: null });
  server.rejected.add('time.create');

  await expect(stopTimerNow()).resolves.toBe(true);
  expect(getTimerState().startTime).toBeNull();
  expect(offlineQueue().items).toMatchObject([{ type: 'time.create', authBlocked: true, payload: { activityTypeId: 'a1' } }]);

  // Før et nyt login sendes intet.
  server.sent = [];
  await drainQueue();
  expect(creates()).toEqual([]);

  server.rejected.clear();
  offlineQueue().adoptOwner('u1');
  await drainQueue();
  await drainQueue();
  expect(creates()).toHaveLength(1);
  expect(server.entries).toMatchObject([{ activityTypeId: 'a1' }]);
  expect(offlineQueue().items).toEqual([]);
});
