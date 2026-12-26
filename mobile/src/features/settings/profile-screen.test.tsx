import * as React from 'react';
import { cleanup, screen, setup } from '~/lib/test-utils';
import { ProfileScreen } from './profile-screen';

const mockUpdate = jest.fn();
const mockProfile = { name: 'Test Bruger', email: 'test@example.com', defaultHourlyRate: '850.00', weeklyHourGoal: '37.0', timezone: null };

jest.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }), useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
jest.mock('~/features/capabilities/use-capabilities', () => ({ useCapabilities: () => ({ isEnterprise: false }) }));
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  trpc: {
    useUtils: () => ({}),
    user: {
      getProfile: { useQuery: () => ({ data: mockProfile, isLoading: false, isError: false }) },
      updateProfile: { useMutation: () => ({ mutate: mockUpdate, isPending: false }) },
    },
  },
}));

beforeEach(() => mockUpdate.mockClear());
afterEach(cleanup);

it.each(['profile-rate', 'profile-goal'])('melder ikke gemt, når %s ikke kan læses', async (testID) => {
  const { user } = setup(<ProfileScreen />);
  await user.clear(screen.getByTestId(testID));
  await user.type(screen.getByTestId(testID), '5 1/2');
  await user.press(screen.getByTestId('profile-save'));

  expect(mockUpdate).not.toHaveBeenCalled();
  expect(screen.getByTestId(`${testID}-error`)).toBeOnTheScreen();
});

it('gemmer timepris og ugemål med punktum', async () => {
  const { user } = setup(<ProfileScreen />);
  await user.press(screen.getByTestId('profile-save'));

  expect(mockUpdate).toHaveBeenCalledWith({ name: 'Test Bruger', defaultHourlyRate: '850', weeklyHourGoal: '37' });
});
