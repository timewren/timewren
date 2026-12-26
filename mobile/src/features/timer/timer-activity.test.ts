const mockMemory = new Map<string, string>();
jest.mock('~/lib/storage', () => ({
  getItem: <T>(key: string): T | null => {
    const raw = mockMemory.get(key);
    return raw === undefined ? null : JSON.parse(raw) as T;
  },
  setItem: (key: string, value: unknown) => {
    mockMemory.set(key, JSON.stringify(value));
    return Promise.resolve();
  },
  removeItem: (key: string) => {
    mockMemory.delete(key);
    return Promise.resolve();
  },
}));

// eslint-disable-next-line import/first
import { lastUsedActivity, saveLastUsedActivity } from '~/features/activity-types/last-used';
// eslint-disable-next-line import/first
import { clearTimerActivity, rememberTimerActivity, setTimerActivity, timerActivityChoice, timerActivityFor, withTimerActivity } from './timer-activity';

const START = '2026-12-21T08:00:00.000Z';

describe('timer activity', () => {
  beforeEach(() => {
    mockMemory.clear();
  });

  it('uses the explicit choice for the same session', () => {
    setTimerActivity(START, 'meet');
    expect(timerActivityFor({ startTime: START, projectId: 'p1' })).toBe('meet');
  });

  it('never carries a choice over to another session', () => {
    setTimerActivity(START, 'meet');
    saveLastUsedActivity('p1', 'adv');
    expect(timerActivityFor({ startTime: '2026-12-21T10:00:00.000Z', projectId: 'p1' })).toBe('adv');
    expect(timerActivityFor({ startTime: '2026-12-21T10:00:00.000Z', projectId: 'p2' })).toBeNull();
  });

  it('an explicit "none" beats the last used type', () => {
    saveLastUsedActivity('p1', 'adv');
    setTimerActivity(START, null);
    expect(timerActivityFor({ startTime: START, projectId: 'p1' })).toBeNull();
  });

  it('adds the activity to the entry input', () => {
    setTimerActivity(START, 'meet');
    const input = withTimerActivity({ hours: 1, projectId: 'p1' }, timerActivityChoice({ startTime: START, projectId: 'p1' }));
    expect(input).toEqual({ hours: 1, projectId: 'p1', activityTypeId: 'meet' });
  });

  it('does not touch the last used activity while building the input', () => {
    // Stoppet kan stadig blive afvist og timeren kasseret: «Møder» skal blive.
    saveLastUsedActivity('p1', 'meet');
    setTimerActivity(START, null);
    expect(withTimerActivity({ hours: 1 }, timerActivityChoice({ startTime: START, projectId: 'p1' }))).toEqual({ hours: 1 });
    expect(lastUsedActivity('p1')).toBe('meet');
  });

  it('remembers the chosen activity for the project once the entry is saved', () => {
    setTimerActivity(START, 'meet');
    rememberTimerActivity(timerActivityChoice({ startTime: START, projectId: 'p1' }));
    expect(lastUsedActivity('p1')).toBe('meet');
  });

  it('remembers an explicit "none", so the next session on the project starts without one', () => {
    // Møder på første session, udtrykkeligt ingen på den næste.
    saveLastUsedActivity('p1', 'meet');
    setTimerActivity(START, null);
    rememberTimerActivity(timerActivityChoice({ startTime: START, projectId: 'p1' }));
    clearTimerActivity();
    expect(timerActivityFor({ startTime: '2026-12-21T10:00:00.000Z', projectId: 'p1' })).toBeNull();
  });

  it('leaves the input untouched without any activity', () => {
    clearTimerActivity();
    expect(withTimerActivity({ hours: 1 }, timerActivityChoice({ startTime: START, projectId: null }))).toEqual({ hours: 1 });
  });

  it('ignores a choice without a session', () => {
    setTimerActivity(null, 'meet');
    expect(timerActivityFor({ startTime: null, projectId: null })).toBeNull();
  });
});
