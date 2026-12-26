import { Portal, PortalProvider } from '@gorhom/portal';
import * as React from 'react';
import { TextInput } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '~/lib/test-utils';
import { BottomSheetTextInput } from './bottom-sheet';
import { Input } from './input';
import { InsideSheetContext } from './sheet-context';

// React Natives eget TextInput (jest-opsætningen erstatter det ellers), for det er dets
// tilbageskrivning til det native felt, der flytter markøren.
jest.mock('react-native/Libraries/Components/TextInput/TextInput', () =>
  jest.requireActual('react-native/Libraries/Components/TextInput/TextInput'));

const mockWriteNative = jest.fn();
jest.mock('react-native/Libraries/Components/TextInput/RCTSingelineTextInputNativeComponent', () => ({
  __esModule: true,
  default: jest.requireActual('react-native/Libraries/Components/TextInput/RCTSingelineTextInputNativeComponent').default,
  Commands: { setTextAndSelection: (_ref: unknown, _count: number, text: string) => mockWriteNative(text) },
}));

jest.mock('@gorhom/bottom-sheet', () => ({
  ...jest.requireActual('@gorhom/bottom-sheet/mock'),
  BottomSheetTextInput: require('react-native').TextInput,
}));

let setFromOutside: (text: string) => void;
const onChange = jest.fn();

type Field = (value: string, onChangeText: (text: string) => void) => React.ReactNode;

function Sheet({ field }: { field: Field }) {
  const [value, setValue] = React.useState('Hej verden');
  React.useEffect(() => {
    setFromOutside = setValue;
  }, []);
  return (
    <Portal>
      {field(value, (text) => {
        onChange(text);
        setValue(text);
      })}
    </Portal>
  );
}

let eventCount = 0;
function type(text: string) {
  eventCount += 1;
  fireEvent(screen.getByTestId('felt'), 'change', { nativeEvent: { text, eventCount } });
}
const shown = () => screen.getByTestId('felt').props.text;

const fields: [string, Field][] = [
  ['Input', (value, onChangeText) => (
    <InsideSheetContext value><Input testID="felt" value={value} onChangeText={onChangeText} /></InsideSheetContext>
  )],
  ['BottomSheetTextInput', (value, onChangeText) => (
    <BottomSheetTextInput testID="felt" value={value} onChangeText={onChangeText} />
  )],
];

afterEach(cleanup);

describe.each(fields)('%s bag arkets portal', (_name, field) => {
  beforeEach(() => jest.clearAllMocks());

  it('skriver ikke tilbage i det native felt, mens brugeren retter midt i teksten', () => {
    render(<PortalProvider><Sheet field={field} /></PortalProvider>);
    const steps = ['Hej Averden', 'Hej ABverden', 'Hej ABCverden', 'Hej ABCDverden', 'Hej ABCverden'];
    steps.forEach(type);
    expect(mockWriteNative).not.toHaveBeenCalled();
    expect(onChange.mock.calls.flat()).toEqual(steps);
    expect(shown()).toBe('Hej ABCverden');
  });

  it('skriver ikke tilbage, når flere tegn når frem, før arket har fulgt med', () => {
    render(<PortalProvider><Sheet field={field} /></PortalProvider>);
    act(() => ['a', 'ab', 'abc'].forEach(type));
    expect(mockWriteNative).not.toHaveBeenCalled();
    expect(shown()).toBe('abc');
  });

  it('viser en værdi, som skærmen selv sætter', () => {
    render(<PortalProvider><Sheet field={field} /></PortalProvider>);
    type('Hej');
    mockWriteNative.mockClear();
    act(() => setFromOutside(''));
    expect(mockWriteNative.mock.calls).toEqual([['']]);
    expect(shown()).toBe('');
  });
});

it('tester mod React Natives eget felt, som skriver en forældet værdi tilbage', () => {
  render(<TextInput testID="felt" value="gammel" />);
  mockWriteNative.mockClear();
  type('ny');
  expect(mockWriteNative.mock.calls).toEqual([['gammel']]);
});
