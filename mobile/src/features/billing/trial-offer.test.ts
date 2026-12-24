import { showTrialOffer } from './trial-offer';

jest.mock('~/lib/api', () => ({ trpc: {} }));
jest.mock('./store-billing-api', () => ({ useStoreBillingConfig: jest.fn() }));

describe('showTrialOffer', () => {
  const show = (timeWren: boolean, billingEnabled?: boolean, storeBillingEnabled?: boolean) =>
    showTrialOffer(timeWren, { billingEnabled, storeBillingEnabled });

  it('lover prøveperioden i TimeTrack, når serveren tager betaling', () => {
    expect(show(false, true)).toBe(true);
    expect(show(false, true, false)).toBe(true);
  });

  it('lover intet, når serveren ikke tager betaling (selvhost)', () => {
    expect(show(false, false)).toBe(false);
    expect(show(true, false, true)).toBe(false);
  });

  it('lover intet, mens serverens svar mangler', () => {
    expect(show(false, undefined)).toBe(false);
    expect(show(true, undefined, true)).toBe(false);
  });

  it('kræver i TimeWren også bekræftede butikskøb', () => {
    expect(show(true, true)).toBe(false);
    expect(show(true, true, false)).toBe(false);
    expect(show(true, true, true)).toBe(true);
  });
});
