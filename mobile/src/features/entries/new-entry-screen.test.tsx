import type { EntryFormState } from './form-state';
import * as React from 'react';
import { showMessage } from '~/lib/notify';
import { act, cleanup, render } from '~/lib/test-utils';
import { initialFormState } from './form-state';
import { NewEntryScreen } from './new-entry-screen';

const mockSubmit: { current: () => void } = { current: () => {} };
const mockStates: EntryFormState[] = [];
const mockParams: { current: Record<string, string> } = { current: {} };

jest.mock('./entry-form', () => ({
  EntryForm: (props: { state: EntryFormState; onSubmit: () => void }) => {
    mockSubmit.current = props.onSubmit;
    mockStates.push(props.state);
    return null;
  },
}));
jest.mock('./use-entries', () => ({ showApiError: jest.fn(), useInvalidateEntries: () => jest.fn() }));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('./apply-tags', () => ({ applyTagsToEntry: jest.fn() }));
jest.mock('~/features/offline/run-or-queue', () => ({ runOrQueue: jest.fn() }));
jest.mock('~/features/capabilities/use-capabilities', () => ({ useCapabilities: () => ({ isEnabled: () => false }) }));
jest.mock('~/lib/api', () => ({ trpc: { time: { create: { useMutation: () => ({ mutateAsync: jest.fn() }) } } } }));
const mockHold = jest.fn();
jest.mock('~/features/auth/use-lost-session', () => ({ useHoldLostSession: () => mockHold() }));

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.current,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

afterEach(cleanup);

it('forudfylder opgaven, når formularen åbnes fra en opgave', () => {
  mockParams.current = { taskId: 't1', projectId: 'p1' };
  render(<NewEntryScreen />);
  expect(mockStates.at(-1)).toMatchObject({ taskId: 't1', projectId: 'p1' });
  // Et 401 i baggrunden må ikke tømme formularen, mens den er åben.
  expect(mockHold).toHaveBeenCalled();
});

it('viser et taleksempel i beskeden om et ugyldigt timetal, ikke den rå pladsholder', () => {
  render(<NewEntryScreen initialState={{ ...initialFormState(), description: 'Møde', hoursText: '1,2,3' }} />);
  act(() => mockSubmit.current());
  const { message } = jest.mocked(showMessage).mock.calls[0][0];
  expect(message).toMatch(/1[.,]5/);
  expect(message).not.toContain('{{');
});
