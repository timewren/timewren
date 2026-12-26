import { router, Stack } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import * as React from 'react';
import { Text, TextInput } from 'react-native';
import { useAuthStore } from '~/features/auth/use-auth-store';
import { useLoginAfterLostSession } from '~/features/auth/use-lost-session';
import { offlineQueue } from '~/features/offline/queue-store';
import { useFormDraft } from './use-form-draft';

/**
 * Hele forløbet med den ægte router og den ægte auth-store, med samme `key` på
 * navigationen som i `app/_layout.tsx`. Kun "tilbage" prøver lytteren på
 * `beforeRemove` her. At den bevarer kladden, når sessionen er væk, prøves i
 * `use-form-draft.test.ts`.
 */
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));

function Root() {
  useLoginAfterLostSession();
  return <Stack key={useAuthStore.use.navigationKey()} />;
}
function Form() {
  const { values, setValues } = useFormDraft('test/new', () => ({ name: '' }));
  return <TextInput testID="name" value={values.name} onChangeText={name => setValues({ name })} />;
}

function login(id: string) {
  act(() => {
    useAuthStore.getState().setSession({ user: { id } } as never);
    offlineQueue().setActiveOrgId('org-1');
  });
}
const type = (text: string) => act(() => screen.getByTestId('name').props.onChangeText(text));

function start() {
  const Home = () => <Text>Hjem</Text>;
  renderRouter({ _layout: Root, index: Home, form: Form });
  const openForm = () => act(() => router.push('/form'));
  return { openForm, back: () => act(() => router.back()) };
}

it('beholder kladden, når login tager over, og sletter den, når brugeren går tilbage', () => {
  login('a');
  const { openForm, back } = start();
  openForm();
  type('Acme');

  act(() => useAuthStore.getState().setSession(null));
  expect(screen.getByText('Hjem')).toBeOnTheScreen();
  expect(screen.queryByTestId('name')).toBeNull();

  login('a');
  openForm();
  expect(screen.getByTestId('name').props.value).toBe('Acme');

  back();
  openForm();
  expect(screen.getByTestId('name').props.value).toBe('');
});
