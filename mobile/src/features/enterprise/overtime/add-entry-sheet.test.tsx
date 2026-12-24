import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import * as React from 'react';
import i18n from '~/lib/i18n';
import { fireEvent, screen, setup } from '~/lib/test-utils';
import { AddEntrySheet } from './add-entry-sheet';

let mockIsTimeWren = false;
jest.mock('~/features/server/server-config', () => Object.defineProperty(
  { ...jest.requireActual('~/features/server/server-config') },
  'isTimeWren',
  { get: () => mockIsTimeWren },
));

jest.mock('~/lib/api', () => ({
  errorMessage: (error: unknown) => (error as Error)?.message ?? 'fejl',
  trpc: {
    useUtils: () => ({}),
    enterprise: { addOvertimeEntry: { useMutation: () => ({ mutate: jest.fn(), isPending: false }) } },
  },
}));

jest.mock('~/features/enterprise/absence/use-approval', () => ({ haptic: jest.fn() }));

function Harness() {
  const ref = React.useRef<BottomSheetModal | null>(null);
  React.useEffect(() => {
    ref.current?.present();
  }, []);
  return <AddEntrySheet sheetRef={ref} members={[]} />;
}

afterAll(() => i18n.changeLanguage('en'));

it.each([
  ['TimeTrack', 'da', '2,5', '−1,5 / 2'],
  ['TimeTrack', 'en', '2,5', '−1,5 / 2'],
  ['TimeWren', 'da', '2,5', '−1,5 / 2'],
  ['TimeWren', 'en', '2.5', '−1.5 / 2'],
])('timefeltets eksempel i %s på %s følger talformatet', async (brand, language, ...placeholders) => {
  mockIsTimeWren = brand === 'TimeWren';
  await i18n.changeLanguage(language);
  setup(<Harness />);
  const [hours, adjustment] = placeholders;

  expect(screen.getByTestId('overtime-hours').props.placeholder).toBe(hours);
  fireEvent.press(screen.getByTestId('overtime-type-item-adjustment'));
  expect(screen.getByTestId('overtime-hours').props.placeholder).toBe(adjustment);
});
