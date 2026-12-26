import * as React from 'react';
import { View } from 'react-native';
import { TimerActivityField } from '~/features/timer/components/timer-activity-field';
import { setTimerActivity, timerActivityChoice } from '~/features/timer/timer-activity';
import { act, cleanup, setup } from '~/lib/test-utils';
import { ActivityField } from './activity-field';
import { saveLastUsedActivity } from './last-used';

const mockPicker = {
  types: [
    { id: 'std', name: 'Administration', color: null, isDefault: true },
    { id: 'raad', name: 'Rådgivning', color: null },
  ],
  allowedByProject: {},
};
const mockMemory = new Map<string, string>();
/** Feltets aktuelle værdi og det, brugeren vælger med. */
const mockField: { value: string | null; pick: (id: string | null) => void } = { value: null, pick: () => {} };

// Den fælles jest-opsætning har et MMKV uden hukommelse.
jest.mock('~/lib/storage', () => ({
  storage: { getString: () => undefined },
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

beforeEach(() => {
  mockMemory.clear();
  saveLastUsedActivity('p1', 'raad');
});

afterEach(cleanup);

function Host({ project }: { project: string | null }) {
  const [value, setValue] = React.useState<string | null>(null);
  return <View><ActivityField projectId={project} value={value} onChange={setValue} prefill /></View>;
}

/** Ny registrering: uden projekt først, som skærmen åbner. Returnerer projektskiftet. */
function openNewEntry() {
  const r = setup(<Host project={null} />);
  return (id: string | null) => r.rerender(<Host project={id} />);
}

const START = '2026-12-26T08:00:00.000Z';
const timer = (projectId: string | null) => <View><TimerActivityField startTime={START} projectId={projectId} /></View>;

it('lader projektets sidst brugte vinde over den forvalgte standardtype', () => {
  const choose = openNewEntry();
  expect(mockField.value).toBe('std');
  choose('p1');
  expect(mockField.value).toBe('raad');
  // Et projekt uden historik får standardtypen igen, ikke det forrige projekts.
  choose('p2');
  expect(mockField.value).toBe('std');
});

it('beholder brugerens eget valg ved projektskift, også når det er standardtypen', () => {
  const choose = openNewEntry();
  act(() => mockField.pick('std'));
  choose('p1');
  expect(mockField.value).toBe('std');
});

it('beholder en aktivitet, skærmen sætter sammen med projektet', () => {
  function Both({ project, activity }: { project: string | null; activity: string | null }) {
    const [value, setValue] = React.useState<string | null>(null);
    const [seen, setSeen] = React.useState(activity);
    if (seen !== activity) {
      setSeen(activity);
      setValue(activity);
    }
    return <View><ActivityField projectId={project} value={value} onChange={setValue} prefill /></View>;
  }
  const r = setup(<Both project={null} activity={null} />);
  // Fx en skabelon: projekt og aktivitet på én gang. p2 har ingen historik.
  r.rerender(<Both project="p2" activity="raad" />);
  expect(mockField.value).toBe('raad');
});

it('gør det samme på den kørende timer, og stoppet får det sidst brugte med', () => {
  const r = setup(timer(null));
  expect(mockField.value).toBe('std');
  expect(timerActivityChoice({ startTime: START, projectId: null })).toMatchObject({ activityTypeId: 'std', explicit: false });
  // Projektet kan skifte (fx på web), uden at kortet når at tegne: stoppet skal stadig ramme rigtigt.
  expect(timerActivityChoice({ startTime: START, projectId: 'p1' }).activityTypeId).toBe('raad');
  r.rerender(timer('p1'));
  expect(mockField.value).toBe('raad');
});

it('lader «Ingen aktivitet» på timeren stå ved projektskift', () => {
  setTimerActivity(START, null);
  const r = setup(timer(null));
  r.rerender(timer('p1'));
  expect(mockField.value).toBeNull();
  expect(timerActivityChoice({ startTime: START, projectId: 'p1' })).toMatchObject({ activityTypeId: null, explicit: true });
});

it('beholder et valg på timeren ved projektskift', () => {
  const r = setup(timer(null));
  act(() => mockField.pick('std'));
  r.rerender(timer('p1'));
  expect(mockField.value).toBe('std');
  expect(timerActivityChoice({ startTime: START, projectId: 'p1' })).toMatchObject({ activityTypeId: 'std', explicit: true });
});
