import * as React from 'react';
import { View } from 'react-native';
import { useOfflineQueue } from '~/features/offline/queue-store';
import { queueTimerStop } from '~/features/offline/timer-offline';
import { TimerActivityField } from '~/features/timer/components/timer-activity-field';
import { rememberTimerActivity, timerActivityChoice } from '~/features/timer/timer-activity';
import { act, cleanup, setup } from '~/lib/test-utils';
import { lastUsedActivity, saveLastUsedActivity } from './last-used';

const mockPicker = {
  types: [
    { id: 'std', name: 'Administration', color: null, isDefault: true },
    { id: 'raad', name: 'Rådgivning', color: null },
  ],
  allowedByProject: { p3: ['std'] },
};
const mockMemory = new Map<string, string>();
const mockField: { value: string | null; pick: (id: string | null) => void } = { value: null, pick: () => {} };

jest.mock('~/lib/storage', () => ({
  storage: { getString: () => undefined, set: () => {}, remove: () => {}, delete: () => {} },
  getItem: (key: string) => JSON.parse(mockMemory.get(key) ?? 'null'),
  setItem: async (key: string, value: unknown) => void mockMemory.set(key, JSON.stringify(value)),
  removeItem: async (key: string) => void mockMemory.delete(key),
}));
jest.mock('./use-activity-picker', () => ({ useActivityPicker: () => ({ picker: mockPicker, hasTypes: true }) }));
jest.mock('~/features/entries/components/picker-field', () => ({
  PickerField: (props: { value: string | null; onChange: (id: string | null) => void }) => {
    Object.assign(mockField, { value: props.value, pick: props.onChange });
    return null;
  },
}));

beforeEach(() => mockMemory.clear());
afterEach(cleanup);

const START = '2026-12-26T08:00:00.000Z';
const timer = (projectId: string | null) => <View><TimerActivityField startTime={START} projectId={projectId} /></View>;
const saved = (projectId: string | null) => timerActivityChoice({ startTime: START, projectId }).activityTypeId;

// Timeren kører på p1 uden historik og viser standardtypen. Imens registreres
// en manuel post på p1 med en anden aktivitet.
it('det viste og det gemte er ens, når sidst brugte ændres under en kørende timer', () => {
  const r = setup(timer('p1'));
  expect(mockField.value).toBe('std');
  saveLastUsedActivity('p1', 'raad');
  r.rerender(timer('p1'));
  expect(saved('p1')).toBe(mockField.value);
});

// Projektets sidst brugte er siden arkiveret (ikke i listen).
it('det viste og det gemte er ens, når projektets sidst brugte er arkiveret', () => {
  saveLastUsedActivity('p1', 'arkiveret');
  const r = setup(timer(null));
  r.rerender(timer('p1'));
  expect(mockField.value).toBe('std');
  expect(saved('p1')).toBe('std');
});

it('den arkiverede type bliver ikke husket igen', () => {
  saveLastUsedActivity('p1', 'arkiveret');
  const r = setup(timer(null));
  r.rerender(timer('p1'));
  rememberTimerActivity(timerActivityChoice({ startTime: START, projectId: 'p1' }));
  expect(lastUsedActivity('p1')).toBe('std');
});

// Projektet skiftes på web, og timeren stoppes uden net, før kortet har tegnet.
function stopOffline(projectId: string) {
  queueTimerStop({ startTime: START, projectId, clientId: null, description: 'x', accumulatedSeconds: 0, isRunning: true, pendingSync: true } as never, 'x', { now: new Date('2026-12-26T09:00:00.000Z') });
  return (useOfflineQueue.getState().items.at(-1)?.payload as { activityTypeId?: string }).activityTypeId;
}

it('sender ikke en arkiveret type i et køet stop uden skærm', () => {
  saveLastUsedActivity('p2', 'arkiveret');
  setup(timer('p1'));
  expect(stopOffline('p2')).toBe('std');
});

it('sender det viste i et køet stop, også når sidst brugte er ændret imens', () => {
  setup(timer('p1'));
  saveLastUsedActivity('p1', 'raad');
  expect(stopOffline('p1')).toBe('std');
});

it('viser og gemmer projektets sidst brugte, selv om den ændres bagefter', () => {
  saveLastUsedActivity('p1', 'raad');
  const r = setup(timer('p1'));
  saveLastUsedActivity('p1', 'std');
  r.rerender(timer('p1'));
  expect(mockField.value).toBe('raad');
  expect(saved('p1')).toBe('raad');
});

it('beholder brugerens valg, til projektet ikke tillader det', () => {
  const r = setup(timer('p1'));
  act(() => mockField.pick('raad'));
  r.rerender(timer('p2'));
  expect(mockField.value).toBe('raad');
  r.rerender(timer('p3'));
  expect(mockField.value).toBe('std');
  expect(saved('p3')).toBe('std');
});
