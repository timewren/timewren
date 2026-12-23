import { fireEvent, render, screen } from '~/lib/test-utils';
import { localStore } from '../local-store';
import { LocalTimerCard } from './local-timer-card';

jest.mock('./selection-fields', () => ({ SelectionFields: () => null }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  ImpactFeedbackStyle: { Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success' },
}));

// Testene kører i Europe/Copenhagen: 16:00 UTC er 18:00 lokal.
const START = '2026-09-29T16:00:00.000Z';
const NEXT_MORNING = '2026-09-30T06:00:00.000Z'; // 08:00 lokal, 14 t senere

function stopAt(nowIso: string, startIso = START) {
  localStore().startTimer(new Date(startIso));
  jest.setSystemTime(new Date(nowIso));
  render(<LocalTimerCard />);
  fireEvent.press(screen.getByTestId('local-timer-stop'));
}

function press(testID: string, times = 1) {
  for (let i = 0; i < times; i++)
    fireEvent.press(screen.getByTestId(testID));
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  localStore().clearAll();
});
afterEach(() => jest.useRealTimers());

it('gemmer med det samme under grænsen, uden spørgsmål', () => {
  stopAt('2026-09-29T23:00:00.000Z'); // 7 t
  expect(localStore().entries).toMatchObject([{ startedAt: START, endedAt: '2026-09-29T23:00:00.000Z' }]);
  expect(screen.queryByTestId('long-session-keep-all')).toBeNull();
});

it('spørger over grænsen, før noget gemmes, og kan gemme hele tiden', () => {
  stopAt(NEXT_MORNING);
  expect(localStore().entries).toHaveLength(0);
  expect(localStore().timer).not.toBeNull();

  press('long-session-keep-all');
  expect(localStore().entries).toMatchObject([{ startedAt: START, endedAt: NEXT_MORNING }]);
  expect(localStore().timer).toBeNull();
});

it('gemmer til det valgte sluttidspunkt', () => {
  stopAt(NEXT_MORNING);
  press('long-session-hour-earlier', 10); // 22:00 lokal
  press('long-session-save-end');
  expect(localStore().entries).toMatchObject([{ startedAt: START, endedAt: '2026-09-29T20:00:00.000Z' }]);
});

it('kasserer ikke sessionen, når det tidligste sluttidspunkt vælges', () => {
  // Start med sekunder: vælgerens tidligste slut (18:01) er kun 23 s efter start.
  stopAt(NEXT_MORNING, '2026-09-29T16:00:37.000Z');
  press('long-session-day-earlier');
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('18:01');
  press('long-session-save-end');
  expect(localStore().entries).toMatchObject([{ endedAt: '2026-09-29T16:01:37.000Z' }]);
});
