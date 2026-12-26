import { TRPCClientError } from '@trpc/client';
import { trpcClient } from '~/lib/api/trpc';
import { drainQueue } from './drain';
import { offlineQueue } from './queue-store';

jest.mock('~/lib/api/trpc', () => ({
  trpcClient: {
    time: { create: { mutate: jest.fn() }, list: { query: jest.fn().mockResolvedValue({ entries: [] }) } },
    timerSync: { getStateWithVersion: { query: jest.fn() } },
    tags: { setForEntry: { mutate: jest.fn() } },
  },
}));

const create = trpcClient.time.create.mutate as jest.Mock;

/** Serverens regel (web, time.create): kun timer-stop og afspilninger må få en ugyldig aktivitet droppet. */
beforeEach(() => {
  create.mockReset();
  create.mockImplementation(async (input: { fromTimer?: boolean; offlineReplay?: boolean }) => {
    if (input.fromTimer || input.offlineReplay)
      return { id: 'e1' };
    const data = { code: 'BAD_REQUEST', httpStatus: 400 };
    throw new TRPCClientError('Aktiviteten er arkiveret', { result: { error: { code: -32600, message: 'Aktiviteten er arkiveret', data } } } as never);
  });
  offlineQueue().clearAll();
});

const payload = { description: 'Møde', hours: 2, date: '2026-12-26', activityTypeId: '11111111-1111-4111-8111-111111111111' };

it('sender en manuel registrering fra køen som afspilning, så en arkiveret aktivitet ikke spærrer den', async () => {
  offlineQueue().enqueue({ type: 'time.create', payload });
  await drainQueue({ onTimerStart: () => {} });
  expect(create.mock.calls[0][0]).toMatchObject({ offlineReplay: true });
  expect(offlineQueue().items).toEqual([]);
});

it('får også en post igennem, der lå i køen og allerede var afvist', async () => {
  offlineQueue().enqueue({ type: 'time.create', payload });
  const [queued] = offlineQueue().items;
  offlineQueue().replace({ ...queued, failed: true, attempts: 1, lastError: 'Aktiviteten er arkiveret' });
  offlineQueue().retry(queued.id);
  await drainQueue({ onTimerStart: () => {} });
  expect(offlineQueue().items).toEqual([]);
});
