import { fireEvent, render, screen } from '~/lib/test-utils';
import { LocalImportScreen } from './local-import-screen';
import { localStore } from './local-store';

const mockStart = jest.fn(async (_timerEndAt?: Date) => false);
jest.mock('./use-local-import', () => ({
  useLocalImport: () => ({ start: mockStart, progress: null, error: null, running: false }),
}));
jest.mock('~/lib/api', () => ({ errorMessage: String }));
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: jest.fn() }) }));

// Testene kører i Europe/Copenhagen: 16:00 UTC er 18:00 lokal.
const START = '2026-09-29T16:00:00.000Z';

function press(testID: string, times = 1) {
  for (let i = 0; i < times; i++)
    fireEvent.press(screen.getByTestId(testID));
}

function transferAt(nowIso: string) {
  localStore().startTimer(new Date(START));
  jest.setSystemTime(new Date(nowIso));
  render(<LocalImportScreen />);
  press('local-import-run');
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  mockStart.mockClear();
  localStore().clearAll();
});
afterEach(() => jest.useRealTimers());

it('overfører med det samme, når timeren er under grænsen', () => {
  transferAt('2026-09-29T23:00:00.000Z'); // 7 t
  expect(mockStart).toHaveBeenCalledWith(undefined);
});

it('spørger om en glemt timer, før noget overføres, og kan gemme hele tiden', () => {
  transferAt('2026-09-30T06:00:00.000Z'); // 14 t
  expect(mockStart).not.toHaveBeenCalled();
  expect(localStore().timer).not.toBeNull();

  press('long-session-keep-all');
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockStart).toHaveBeenCalledWith(undefined);
});

it('overfører med det valgte sluttidspunkt', () => {
  transferAt('2026-09-30T06:00:00.000Z');
  press('long-session-hour-earlier', 10); // 22:00 lokal
  press('long-session-save-end');
  expect(mockStart).toHaveBeenCalledWith(new Date('2026-09-29T20:00:00.000Z'));
});
