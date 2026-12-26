import * as React from 'react';
import { cleanup, screen, setup } from '~/lib/test-utils';
import { TaskFormScreen } from './task-form-screen';

const mockCreate = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ addListener: () => () => {} }),
  useRouter: () => ({ back: jest.fn(), replace: jest.fn() }),
}));
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  trpc: {
    useUtils: () => ({}),
    projects: { list: { useQuery: () => ({ data: [], isError: false }) } },
    tasks: { create: { useMutation: () => ({ mutate: mockCreate, isPending: false }) } },
  },
}));

beforeEach(() => mockCreate.mockClear());
afterEach(cleanup);

it('gemmer ikke opgaven uden estimat, når estimatet ikke kan læses', async () => {
  const { user } = setup(<TaskFormScreen />);
  await user.type(screen.getByTestId('task-form-title'), 'Ring til Acme');
  await user.type(screen.getByTestId('task-form-estimate'), '5 1/2');
  await user.press(screen.getByTestId('task-form-save'));

  expect(mockCreate).not.toHaveBeenCalled();
  expect(screen.getByTestId('task-form-estimate-error')).toBeOnTheScreen();

  await user.clear(screen.getByTestId('task-form-estimate'));
  await user.type(screen.getByTestId('task-form-estimate'), '5,5');
  await user.press(screen.getByTestId('task-form-save'));

  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ estimatedMinutes: 330 }));
});
