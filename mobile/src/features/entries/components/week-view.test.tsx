import * as React from 'react';
import i18n from '~/lib/i18n';
import { cleanup, render, screen, within } from '~/lib/test-utils';
import { WeekView } from './week-view';

const WEEK_45 = new Date(2026, 10, 4, 12, 0);

afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage('en');
});

describe('ugedage følger appens sprog', () => {
  it.each([
    { language: 'en', monday: ['Mon', '2 Nov'], wednesday: ['Wed', '4 Nov'] },
    { language: 'da', monday: ['man.', '2. nov.'], wednesday: ['ons.', '4. nov.'] },
  ])('$language', async ({ language, monday, wednesday }) => {
    await i18n.changeLanguage(language);
    render(<WeekView date={WEEK_45} entries={[]} isLoading={false} goal={undefined} onSelectDay={jest.fn()} onCopyWeek={jest.fn()} copying={false} />);
    const first = within(screen.getByTestId('week-day-2026-11-02'));
    monday.forEach(text => expect(first.getByText(text)).toBeOnTheScreen());
    const third = within(screen.getByTestId('week-day-2026-11-04'));
    wednesday.forEach(text => expect(third.getByText(text)).toBeOnTheScreen());
  });
});
