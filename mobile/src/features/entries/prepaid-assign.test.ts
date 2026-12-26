// Paritet med web's klip-afrunding. `@/*` peger på ../src.
import { normalizePrepaidDeductionHours as webNormalize } from '@/lib/prepaid/hours';
import { assignReceipt, expectedDeduction, normalizePrepaidDeductionHours } from './prepaid-assign';

const base = { assigned: 0, alreadyOnPackage: 0, overflowed: 0, hoursDeducted: 0, remainingHours: null, packageName: 'Juni' };

describe('normalizePrepaidDeductionHours', () => {
  it('matches web for a grid of hours and clip sizes', () => {
    for (const clip of [null, 0, 1, 15, 20, 30, 60]) {
      for (let cents = 1; cents <= 500; cents += 1) {
        const hours = cents / 100;
        expect([hours, clip, normalizePrepaidDeductionHours(hours, clip)]).toEqual([hours, clip, webNormalize(hours, clip)]);
      }
    }
  });
});

describe('expectedDeduction', () => {
  it('rounds every entry up to the clip size on its own', () => {
    // 2 × 10 min på et kort med 30 min klip: to klip, ikke ét.
    const entries = [{ hours: '0.17' }, { hours: '0.17' }];
    expect(expectedDeduction(entries, 'p1', 30)).toBe(1);
    expect(expectedDeduction(entries, 'p1', null)).toBe(0.34);
  });

  it('skips entries already on the chosen package', () => {
    // Forskellige tal pr. kort: springes det forkerte over, bliver svaret 2.
    const entries = [{ hours: '2', prepaidPackageId: 'p1' }, { hours: '0.5', prepaidPackageId: 'p2' }];
    expect(expectedDeduction(entries, 'p1', 60)).toBe(1);
  });
});

describe('assignReceipt', () => {
  it('reports what the server deducted, not the selected time', () => {
    expect(assignReceipt({ ...base, assigned: 1, hoursDeducted: 1, remainingHours: 0 })).toEqual({
      parts: [{ key: 'deducted', hours: 1, remaining: 0 }],
      warn: false,
    });
  });

  it('calls an overflow under the invoice policy billable, not deducted', () => {
    // 2 t på et kort med 1 t og reglen «Fakturér»: hele posten blev fakturerbar.
    expect(assignReceipt({ ...base, overflowed: 1 })).toEqual({
      parts: [{ key: 'overflowed', count: 1 }],
      warn: true,
    });
  });

  it('mentions entries that were already on the package', () => {
    expect(assignReceipt({ ...base, assigned: 1, hoursDeducted: 0.5, alreadyOnPackage: 2, remainingHours: 3 }).parts).toEqual([
      { key: 'deducted', hours: 0.5, remaining: 3 },
      { key: 'already', count: 2 },
    ]);
  });

  it('says nothing was deducted when the server did nothing', () => {
    expect(assignReceipt(base)).toEqual({ parts: [{ key: 'nothing' }], warn: true });
  });
});
