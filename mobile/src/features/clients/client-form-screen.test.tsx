import * as React from 'react';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { offlineQueue } from '~/features/offline/queue-store';
import { act, cleanup, screen, setup } from '~/lib/test-utils';
import { ClientFormScreen } from './client-form-screen';

const mockCreate = jest.fn();
let mockLeave: (() => void) | undefined;

jest.mock('expo-router', () => {
  const navigation = {
    addListener: (_event: string, listener: () => void) => {
      mockLeave = listener;
      return () => {};
    },
  };
  return {
    useLocalSearchParams: () => ({}),
    useNavigation: () => navigation,
    useRouter: () => ({ back: () => mockLeave?.() }),
  };
});
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  useInvalidateDirectory: () => jest.fn(),
  trpc: {
    clients: {
      getById: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
      create: { useMutation: ({ onSuccess }: { onSuccess: () => void }) => ({
        mutate: (input: unknown) => {
          mockCreate(input);
          onSuccess();
        },
        isPending: false,
      }) },
      update: { useMutation: () => ({ mutate: jest.fn(), isPending: false }) },
    },
    integrations: { cvrLookup: { useMutation: () => ({ mutate: jest.fn(), isPending: false }) } },
  },
}));

function login(id: string) {
  act(() => {
    useAuthStore.setState({ status: 'signIn', session: { user: { id } } as never });
    offlineQueue().setActiveOrgId('org-1');
  });
}

afterEach(cleanup);

it('har Ny kunde udfyldt igen efter et nyt login, men kun for samme bruger', async () => {
  login('a');
  const first = setup(<ClientFormScreen />);
  await first.user.type(screen.getByTestId('client-name'), 'Acme');
  await first.user.type(screen.getByTestId('client-notes'), 'Ring mandag');

  // Serveren lukker sessionen, og login-skærmen tager over.
  act(() => useAuthStore.getState().setSession(null));
  act(() => mockLeave?.());
  first.unmount();

  login('b');
  const other = setup(<ClientFormScreen />);
  expect(screen.getByTestId('client-name')).toHaveDisplayValue('');
  other.unmount();

  login('a');
  const again = setup(<ClientFormScreen />);
  expect(screen.getByTestId('client-name')).toHaveDisplayValue('Acme');
  expect(screen.getByTestId('client-notes')).toHaveDisplayValue('Ring mandag');

  await again.user.press(screen.getByTestId('client-submit'));
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Acme', notes: 'Ring mandag' }));
  again.unmount();

  setup(<ClientFormScreen />);
  expect(screen.getByTestId('client-name')).toHaveDisplayValue('');
});

it('sletter kladden, når brugeren selv logger ud', async () => {
  login('a');
  const first = setup(<ClientFormScreen />);
  await first.user.type(screen.getByTestId('client-name'), 'Acme');
  await act(() => useAuthStore.getState().signOut());
  first.unmount();

  login('a');
  setup(<ClientFormScreen />);
  expect(screen.getByTestId('client-name')).toHaveDisplayValue('');
});
