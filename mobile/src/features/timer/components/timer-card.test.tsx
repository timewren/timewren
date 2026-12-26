import type { UseTimer } from '../use-timer';
import { fireEvent, render, screen } from '~/lib/test-utils';
import { EMPTY_TIMER } from '../timer-logic';
import { TimerCard } from './timer-card';

// Vælgeren, favoritterne og aktiviteten henter fra serveren; de er ikke en del af stoppet.
jest.mock('./save-favorite-button', () => ({ SaveFavoriteButton: () => null }));
jest.mock('./timer-activity-field', () => ({ TimerActivityField: () => null }));
jest.mock('./project-picker-modal', () => ({ ProjectPickerModal: () => null }));
jest.mock('./favorites-row', () => ({ FavoritesRow: () => null }));
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  ImpactFeedbackStyle: { Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success' },
}));

// Testene kører i Europe/Copenhagen: 08:00 UTC er 10:00 lokal.
const START = '2026-09-29T08:00:00.000Z';

const SESSION = { startTime: START, sessionId: 's1' };

function controller(stop: UseTimer['stop'], timer = { ...EMPTY_TIMER, ...SESSION, projectId: 'p1', projectName: 'Projekt' }): UseTimer {
  return {
    isRunning: true,
    timer,
    isBusy: false,
    start: jest.fn(async () => true),
    stop,
    discard: jest.fn(async () => {}),
    updateDescription: jest.fn(),
    switchTo: jest.fn(async () => {}),
    reconcile: jest.fn(async () => {}),
  };
}

function mountAt(nowIso: string) {
  jest.setSystemTime(new Date(nowIso));
  const stop = jest.fn(async () => true);
  const view = render(<TimerCard controller={controller(stop)} />);
  return Object.assign(stop, { view });
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
});
afterEach(() => jest.useRealTimers());

it('stopper med det samme under grænsen, uden spørgsmål', () => {
  const stop = mountAt('2026-09-29T15:00:00.000Z'); // 7 t
  fireEvent.press(screen.getByTestId('timer-stop'));
  expect(stop).toHaveBeenCalledWith();
  expect(screen.queryByTestId('long-session-keep-all')).toBeNull();
});

function press(testID: string, times = 1) {
  for (let i = 0; i < times; i++)
    fireEvent.press(screen.getByTestId(testID));
}

it('spørger over grænsen og gemmer hele tiden ved "behold"', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z'); // 22 t, glemt natten over
  fireEvent.press(screen.getByTestId('timer-stop'));
  expect(stop).not.toHaveBeenCalled();
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('08:00');

  fireEvent.press(screen.getByTestId('long-session-keep-all'));
  expect(stop).toHaveBeenCalledTimes(1);
  // Svaret bærer sessionen, så stop-kæden kan afvise det, hvis timeren er skiftet.
  expect(stop).toHaveBeenCalledWith({ session: SESSION });
});

it('spørger over grænsen og gemmer til det valgte sluttidspunkt', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z'); // 08:00 lokal
  fireEvent.press(screen.getByTestId('timer-stop'));

  // Dagen før stopper ét minut efter starten (10:01), +8 t er 18:01, og seks
  // minuttrin (18:05, 18:10 … 18:30) ender på 18:30 lokal 29/9 = 16:30 UTC.
  press('long-session-day-earlier');
  press('long-session-hour-later', 8);
  press('long-session-minute-later', 6);
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('18:30');
  expect(screen.getByTestId('long-session-save-end')).toHaveTextContent(/8[,.]5/);
  fireEvent.press(screen.getByTestId('long-session-save-end'));
  expect(stop).toHaveBeenCalledWith({ endAt: new Date('2026-09-29T16:30:00.000Z'), session: SESSION });
});

it('kan ikke vælge et sluttidspunkt senere end nu', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z'); // 08:00 lokal
  fireEvent.press(screen.getByTestId('timer-stop'));

  press('long-session-hour-later');
  press('long-session-day-later');
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('08:00');
  fireEvent.press(screen.getByTestId('long-session-save-end'));
  expect(stop).toHaveBeenCalledWith({ endAt: new Date('2026-09-30T06:00:00.000Z'), session: SESSION });
});

it('kan ikke vælge et sluttidspunkt før start', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z');
  fireEvent.press(screen.getByTestId('timer-stop'));

  // 08:00 i går ligger før start kl. 10; vælgeren stopper ét minut efter
  // starten, for serveren afviser en post med slut lig start.
  press('long-session-day-earlier');
  press('long-session-hour-earlier');
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('10:01');
  expect(screen.getByTestId('long-session-hour-earlier')).toBeDisabled();
  fireEvent.press(screen.getByTestId('long-session-save-end'));
  expect(stop).toHaveBeenCalledWith({ endAt: new Date('2026-09-29T08:01:00.000Z'), session: SESSION });
  expect(stop).not.toHaveBeenCalledWith(expect.objectContaining({ endAt: new Date(START) }));
});

it('gemmer det næste gyldige trin efter starten', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z');
  fireEvent.press(screen.getByTestId('timer-stop'));

  press('long-session-day-earlier');
  press('long-session-minute-later');
  expect(screen.getByTestId('long-session-end-clock')).toHaveTextContent('10:05');
  fireEvent.press(screen.getByTestId('long-session-save-end'));
  expect(stop).toHaveBeenCalledWith({ endAt: new Date('2026-09-29T08:05:00.000Z'), session: SESSION });
});

it('lukker spørgsmålet uden at stoppe, når timeren skifter til en anden session', () => {
  const stop = mountAt('2026-09-30T06:00:00.000Z');
  fireEvent.press(screen.getByTestId('timer-stop'));
  expect(screen.getByTestId('long-session-keep-all')).toBeOnTheScreen();

  // Web stoppede sessionen og startede en ny; afstemningen har hentet den.
  const next = { ...EMPTY_TIMER, startTime: '2026-09-30T05:59:00.000Z', sessionId: 's2', projectId: 'p1', projectName: 'Projekt' };
  stop.view.rerender(<TimerCard controller={controller(stop, next)} />);
  expect(screen.queryByTestId('long-session-keep-all')).toBeNull();
  expect(stop).not.toHaveBeenCalled();
});
