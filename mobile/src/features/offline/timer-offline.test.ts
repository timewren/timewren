import type { QueuedMutation } from './queue-logic';

const enqueued: QueuedMutation[] = [];
const mockEnqueue = jest.fn((mutation: QueuedMutation) => {
  enqueued.push(mutation);
});

jest.mock('~/features/timer/timer-activity', () => ({
  ...jest.requireActual('~/features/timer/timer-activity'),
  rememberTimerActivity: jest.fn(),
}));

jest.mock('./queue-store', () => ({
  offlineQueue: () => ({ enqueue: (mutation: QueuedMutation) => mockEnqueue(mutation) }),
}));

// eslint-disable-next-line import/first
import { EMPTY_TIMER, startLocal } from '~/features/timer/timer-logic';
// eslint-disable-next-line import/first
import { queueTimerStop } from './timer-offline';

const mockRemember = jest.requireMock('~/features/timer/timer-activity').rememberTimerActivity as jest.Mock;

const T0 = new Date('2026-09-29T08:00:00.000Z');

function lastCreate() {
  const item = enqueued.at(-1);
  if (item?.type !== 'time.create')
    throw new Error('Forventede en time.create i køen');
  return item;
}

beforeEach(() => {
  enqueued.length = 0;
});

describe('queueTimerStop', () => {
  it('lægger tidsposten i køen med den udløbne tid', () => {
    const state = { ...EMPTY_TIMER, startTime: T0.toISOString(), projectId: 'p1' };
    const hours = queueTimerStop(state, 'Tidsregistrering', { now: new Date(T0.getTime() + 1_800_000) });

    expect(hours).toBe(0.5);
    expect(lastCreate().payload).toMatchObject({ hours: 0.5, fromTimer: true, projectId: 'p1' });
  });

  it('husker aktiviteten som sidst brugt, når posten er lagt i køen', () => {
    mockRemember.mockClear();
    mockEnqueue.mockClear();
    const state = { ...EMPTY_TIMER, startTime: T0.toISOString(), projectId: 'p1' };
    queueTimerStop(state, 'x', { now: T0 });
    expect(mockRemember).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1' }));
    expect(mockEnqueue.mock.invocationCallOrder[0]).toBeLessThan(mockRemember.mock.invocationCallOrder[0]);
  });

  it('sender og husker det fastholdte valg i stedet for at læse det igen', () => {
    mockRemember.mockClear();
    const state = { ...EMPTY_TIMER, startTime: T0.toISOString(), projectId: 'p1' };
    const activity = { projectId: 'p1', activityTypeId: 'a1', explicit: true };
    queueTimerStop(state, 'x', { now: T0, activity });
    expect(lastCreate().payload).toMatchObject({ activityTypeId: 'a1' });
    expect(mockRemember).toHaveBeenCalledWith(activity);
  });

  it('husker ikke aktiviteten, når posten ikke kan lægges i køen', () => {
    mockRemember.mockClear();
    mockEnqueue.mockImplementationOnce(() => {
      throw new Error('Køen er fuld');
    });
    const state = { ...EMPTY_TIMER, startTime: T0.toISOString(), projectId: 'p1' };
    expect(() => queueTimerStop(state, 'x', { now: T0 })).toThrow('Køen er fuld');
    expect(mockRemember).not.toHaveBeenCalled();
  });

  it('rydder serverens session når den faktisk har vores timer', () => {
    const state = { ...EMPTY_TIMER, startTime: T0.toISOString(), pendingSync: false };
    queueTimerStop(state, 'x', { now: T0 });
    expect(lastCreate().meta).toMatchObject({ clearTimer: true });
  });

  it('ryder IKKE serverens session for en lokalt startet timer', () => {
    // Serveren har ingen kørende session at rydde. En clear ville ramme en
    // helt anden enheds timer og slette den.
    const state = startLocal({ ...EMPTY_TIMER, projectId: 'p1' }, T0);
    queueTimerStop(state, 'x', { now: T0 });
    expect(lastCreate().meta).toMatchObject({ clearTimer: false });
  });

  it('markeres ubekræftet når time.create faktisk blev kaldt og døde', () => {
    // Serveren kan have gemt posten, før svaret forsvandt. Uden flaget ville
    // dræningen oprette samme tidsrum igen.
    queueTimerStop({ ...EMPTY_TIMER, startTime: T0.toISOString() }, 'x', { now: T0, unconfirmed: true });
    expect(lastCreate().meta).toMatchObject({ unconfirmed: true });
  });

  it('er bekræftet for et rent offline-stop, der aldrig har været sendt', () => {
    queueTimerStop({ ...EMPTY_TIMER, startTime: T0.toISOString() }, 'x', { now: T0 });
    expect(lastCreate().meta).toMatchObject({ unconfirmed: false });
  });
});
