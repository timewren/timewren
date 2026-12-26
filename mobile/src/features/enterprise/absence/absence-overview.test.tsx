import * as React from 'react';
import i18n, { translate } from '~/lib/i18n';
import { cleanup, render, screen } from '~/lib/test-utils';
import { AbsenceOverview } from './absence-overview';

const mockBalance = jest.fn();

jest.mock('~/lib/api', () => {
  const tom = () => ({ data: [], isLoading: false, isError: false, error: null, refetch: jest.fn() });
  return {
    trpc: {
      enterprise: {
        getVacationBalance: { useQuery: () => mockBalance() },
        listRequests: { useQuery: tom },
        listHolidays: { useQuery: tom },
        listClosurePeriods: { useQuery: tom },
      },
    },
  };
});

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('~/features/auth/use-auth-store', () => ({ useAuthStore: () => null }));

/** `StatTile` skjuler sit indhold for skærmlæseren, fordi kortet er ét stop. */
const SKJULT = { includeHiddenElements: true } as const;

afterEach(cleanup);
afterAll(() => i18n.changeLanguage('en'));

describe('feriesaldoen på fraværssiden', () => {
  it.each([
    ['da', '29,2 dage', 'Ferieår 2026/27'],
    ['en', '29,2 days', 'Vacation year 2026/27'],
  ])('viser saldo og ferieår på appens sprog (%s)', async (language, saldo, ferieår) => {
    await i18n.changeLanguage(language);
    // `translate` husker teksten uden sproget; appen genstarter ved sprogskift, testen gør ikke
    translate.cache.clear?.();
    mockBalance.mockReturnValue({
      data: [{
        remaining: 29.2,
        usedDays: '0.80',
        totalDays: '30.00',
        extraRemaining: 5,
        extraUsedDays: '0.00',
        extraTotalDays: '5.00',
        // Serverens `periodLabel` er altid dansk
        periodLabel: 'Ferieår 2026/27',
        periodStart: '2026-09-01',
        periodEnd: '2027-08-31',
      }],
      isLoading: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    });

    render(<AbsenceOverview />);

    expect(screen.getByText(saldo, SKJULT)).toBeTruthy();
    expect(screen.getByText(ferieår)).toBeTruthy();
  });
});
