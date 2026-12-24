import type { EntryFormState } from './form-state';
import * as React from 'react';
import { cleanup, render } from '~/lib/test-utils';
import { NewEntryScreen } from './new-entry-screen';

const mockStates: EntryFormState[] = [];
const mockParams: { current: Record<string, string> } = { current: {} };

jest.mock('./entry-form', () => ({
  EntryForm: (props: { state: EntryFormState }) => {
    mockStates.push(props.state);
    return null;
  },
}));
jest.mock('./use-entries', () => ({ showApiError: jest.fn(), useInvalidateEntries: () => jest.fn() }));
jest.mock('./apply-tags', () => ({ applyTagsToEntry: jest.fn() }));
jest.mock('~/features/offline/run-or-queue', () => ({ runOrQueue: jest.fn() }));
jest.mock('~/features/capabilities/use-capabilities', () => ({ useCapabilities: () => ({ isEnabled: () => false }) }));
jest.mock('~/lib/api', () => ({ trpc: { time: { create: { useMutation: () => ({ mutateAsync: jest.fn() }) } } } }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams.current,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

afterEach(cleanup);

it('forudfylder opgaven, når formularen åbnes fra en opgave', () => {
  mockParams.current = { taskId: 't1', projectId: 'p1' };
  render(<NewEntryScreen />);
  expect(mockStates.at(-1)).toMatchObject({ taskId: 't1', projectId: 'p1' });
});
