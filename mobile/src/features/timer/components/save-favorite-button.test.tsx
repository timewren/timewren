import * as React from 'react';
import { View } from 'react-native';
import { cleanup, screen, setup } from '~/lib/test-utils';
import { SaveFavoriteButton } from './save-favorite-button';

const mockList: { current: unknown[] | undefined } = { current: undefined };
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  trpc: {
    useUtils: () => ({ timerTemplates: { invalidate: jest.fn() } }),
    timerTemplates: {
      list: { useQuery: () => ({ data: mockList.current }) },
      recordUsage: { useMutation: () => ({ mutateAsync: jest.fn() }) },
      create: { useMutation: () => ({ mutateAsync: jest.fn(), isPending: false }) },
    },
  },
}));

afterEach(cleanup);

/** Med en ramme om: en skjult knap alene giver et tomt træ. */
const show = () => setup(<View><SaveFavoriteButton selection={selection as never} /></View>);

const selection = { projectId: 'p1', projectName: 'Web', clientId: 'c1', clientName: 'Kunde', description: 'Support' };

it.each([
  ['ikke er hentet', undefined, false],
  ['er hentet uden match', [], true],
])('tilbyder kun at gemme, når favoritlisten %s', (_, list, shown) => {
  mockList.current = list as unknown[] | undefined;
  show();
  expect(screen.queryByTestId('timer-save-favorite') !== null).toBe(shown);
});
