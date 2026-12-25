import { act, renderHook } from '@testing-library/react-native';
import { useAuthStore } from './use-auth-store';
import { useLoginAfterLostSession } from './use-lost-session';

const mockRouter = { canDismiss: jest.fn(() => true), dismissAll: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('./use-auth-store', () => {
  const store = jest.requireActual('zustand').create(() => ({ status: 'idle' }));
  return { useAuthStore: Object.assign(store, { use: { status: () => store((s: { status: string }) => s.status) } }) };
});

const setStatus = (status: 'idle' | 'signIn' | 'signOut') => act(() => useAuthStore.setState({ status }));

beforeEach(() => jest.clearAllMocks());

it('fører til login fra enhver skærm, når brugeren ikke længere er logget ind', () => {
  setStatus('signIn');
  renderHook(() => useLoginAfterLostSession());
  expect(mockRouter.replace).not.toHaveBeenCalled();
  setStatus('signOut');
  expect(mockRouter.dismissAll).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).toHaveBeenCalledWith('/');
});

it('rører ikke navigationen ved en opstart uden login', () => {
  setStatus('idle');
  renderHook(() => useLoginAfterLostSession());
  setStatus('signOut');
  setStatus('signIn');
  expect(mockRouter.replace).not.toHaveBeenCalled();
});
