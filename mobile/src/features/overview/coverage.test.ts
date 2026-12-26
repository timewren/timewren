import type { RouterOutputs } from '~/api/app-router';
import { coverageModel, coveragePeriod } from './coverage';

type Summary = RouterOutputs['coverage']['getSummary'];

function summary(patch: Partial<Summary>): Summary {
  return {
    expectedHours: 37,
    loggedHours: 30,
    billableHours: 21,
    nonBillableHours: 9,
    coveragePct: 81.1,
    billableCoveragePct: 56.8,
    nonBillableCoveragePct: 24.3,
    billableSharePct: 70,
    nonBillablePerBillableHour: 0.43,
    clients: [],
    days: [],
    period: 'week',
    start: '2026-12-21',
    end: '2026-12-27',
    today: '2026-12-21',
    isCurrent: false,
    toDate: null,
    source: 'weekly_goal',
    ...patch,
  } as Summary;
}

describe('coveragePeriod', () => {
  it('maps week and month, and has none for year', () => {
    expect(coveragePeriod('week')).toBe('week');
    expect(coveragePeriod('month')).toBe('month');
    expect(coveragePeriod('year')).toBeNull();
  });
});

describe('coverageModel', () => {
  it('uses the whole period when it is over', () => {
    const model = coverageModel(summary({}));
    expect(model).toMatchObject({ loggedHours: 30, expectedHours: 37, billableShare: 0.7, low: false });
    expect(model?.fraction).toBeCloseTo(0.811);
  });

  it('uses "to date" in a running period so Monday is not 20 %', () => {
    const model = coverageModel(summary({ isCurrent: true, coveragePct: 20, toDate: { expectedHours: 7.4, loggedHours: 7, coveragePct: 94.6 } }));
    expect(model?.expectedHours).toBe(7.4);
    expect(model?.fraction).toBeCloseTo(0.946);
    expect(model?.low).toBe(false);
  });

  it('flags low coverage', () => {
    expect(coverageModel(summary({ coveragePct: 50 }))?.low).toBe(true);
  });

  it('takes the billable share from the same days as "to date"', () => {
    // Mandag 2 fakturerbare timer, tirsdag 2 ikke-fakturerbare forudregistreret.
    // Hele ugen er 50 % fakturerbar, men til og med mandag er det 100 %.
    const model = coverageModel(summary({
      isCurrent: true,
      today: '2026-12-21',
      billableSharePct: 50,
      toDate: { expectedHours: 7.4, loggedHours: 2, coveragePct: 27 },
      days: [
        { date: '2026-12-21', expectedHours: 7.4, loggedHours: 2, billableHours: 2, coveragePct: 27 },
        { date: '2026-12-22', expectedHours: 7.4, loggedHours: 2, billableHours: 0, coveragePct: 27 },
      ],
    }));
    expect(model).toMatchObject({ loggedHours: 2, billableShare: 1 });
  });

  it('has no billable share to date without logged time so far', () => {
    const model = coverageModel(summary({
      isCurrent: true,
      today: '2026-12-21',
      toDate: { expectedHours: 7.4, loggedHours: 0, coveragePct: 0 },
      days: [{ date: '2026-12-22', expectedHours: 7.4, loggedHours: 2, billableHours: 2, coveragePct: 27 }],
    }));
    expect(model?.billableShare).toBeNull();
  });

  it('hides without a coverage percentage, even with working time', () => {
    expect(coverageModel(summary({ coveragePct: null, expectedHours: 37 }))).toBeNull();
  });

  it('hides without working time, even with a percentage', () => {
    expect(coverageModel(summary({ coveragePct: 0, expectedHours: 0 }))).toBeNull();
    expect(coverageModel(undefined)).toBeNull();
  });
});
