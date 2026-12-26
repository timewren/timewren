import * as React from 'react';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { offlineQueue } from '~/features/offline/queue-store';
import { act, cleanup, screen, setup } from '~/lib/test-utils';
import { TaskDetailScreen } from './task-detail-screen';

const mockTask = {
  id: 't1',
  title: 'Ring til Acme',
  description: 'Om tilbuddet',
  priority: 'medium',
  status: 'todo',
  deadline: null,
  estimatedMinutes: null,
  actualMinutes: 0,
  subtasks: [],
};

jest.mock('expo-router', () => {
  const navigation = { addListener: () => () => {} };
  return {
    useLocalSearchParams: () => ({ id: 't1' }),
    useNavigation: () => navigation,
    useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  };
});
jest.mock('./components/task-attachments', () => ({ TaskAttachments: () => null }));
jest.mock('./components/task-comments', () => ({ TaskComments: () => null }));
jest.mock('~/lib/api', () => {
  const mutation = { useMutation: () => ({ mutate: jest.fn(), isPending: false }) };
  return {
    errorMessage: () => 'fejl',
    trpc: {
      useUtils: () => ({}),
      taskStatuses: { listForContext: { useQuery: () => ({ data: [], isError: false }) } },
      tasks: {
        getById: { useQuery: () => ({ data: mockTask, isLoading: false, isError: false, isRefetching: false, refetch: jest.fn() }) },
        update: mutation,
        move: mutation,
        createSubtask: mutation,
        markDone: mutation,
        reopen: mutation,
        delete: mutation,
      },
    },
  };
});

function login() {
  act(() => {
    useAuthStore.setState({ status: 'signIn', session: { user: { id: 'a' } } as never });
    offlineQueue().setActiveOrgId('org-1');
  });
}

async function editTask() {
  const view = setup(<TaskDetailScreen />);
  await view.user.press(screen.getByTestId('task-edit'));
  return view;
}

beforeEach(login);
afterEach(cleanup);

// Begge knapper lukker redigeringen, uden at skærmen forlades, så kladden
// slettes ikke af navigationen.
it.each(['task-edit-cancel', 'task-edit'])('viser serverens værdier igen, når redigeringen annulleres med %s', async (button) => {
  const { user } = await editTask();
  await user.type(screen.getByTestId('task-edit-title'), ' i dag');
  await user.type(screen.getByTestId('task-edit-description'), ' og prisen');
  expect(screen.getByTestId('task-edit-title')).toHaveDisplayValue('Ring til Acme i dag');

  await user.press(screen.getByTestId(button));
  expect(screen.queryByTestId('task-edit-title')).toBeNull();

  await user.press(screen.getByTestId('task-edit'));
  expect(screen.getByTestId('task-edit-title')).toHaveDisplayValue('Ring til Acme');
  expect(screen.getByTestId('task-edit-description')).toHaveDisplayValue('Om tilbuddet');
});

it('har redigeringen udfyldt igen efter et nyt login', async () => {
  const first = await editTask();
  await first.user.type(screen.getByTestId('task-edit-title'), ' i dag');
  act(() => useAuthStore.getState().setSession(null));
  first.unmount();

  login();
  await editTask();
  expect(screen.getByTestId('task-edit-title')).toHaveDisplayValue('Ring til Acme i dag');
});
