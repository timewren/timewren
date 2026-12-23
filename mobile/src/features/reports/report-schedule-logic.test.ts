import type { PlanDetails, ScheduleFormValues } from './report-schedule-logic';
import i18n from '~/lib/i18n';
import {
  emptySchedule,
  hasPaidPlan,
  isoWeekdayName,
  lastSentLabel,
  parseRecipients,
  periodHint,
  scheduleAccess,
  scheduleTiming,
  toCreateScheduleInput,
  validateSchedule,
} from './report-schedule-logic';

const NOW = new Date('2026-12-23T12:00:00Z').getTime();
const DAY = 86_400_000;

function plan(partial: Partial<PlanDetails> = {}): PlanDetails {
  return { status: 'active', isFree: false, isTrialExpired: false, pastDueSince: null, ...partial };
}

function values(partial: Partial<ScheduleFormValues> = {}): ScheduleFormValues {
  return { ...emptySchedule(), templateId: 't1', recipients: 'kunde@firma.dk', ...partial };
}

beforeAll(async () => {
  await i18n.changeLanguage('da');
});

describe('hasPaidPlan', () => {
  it.each([
    ['aktiv betalt plan', plan(), true],
    ['aktiv række på Gratis', plan({ isFree: true }), false],
    ['løbende prøve', plan({ status: 'trialing' }), true],
    ['udløbet prøve', plan({ status: 'trialing', isTrialExpired: true }), false],
    ['restance på 6 dage', plan({ status: 'past_due', pastDueSince: new Date(NOW - 6 * DAY) }), true],
    ['restance på 8 dage', plan({ status: 'past_due', pastDueSince: new Date(NOW - 8 * DAY) }), false],
    ['ukendt status', plan({ status: 'incomplete' }), false],
    ['intet abonnement', null, false],
  ])('%s', (_, details, expected) => {
    expect(hasPaidPlan(details, NOW)).toBe(expected);
  });
});

describe('scheduleAccess', () => {
  const ok = <T>(data: T) => ({ data, isError: false });
  const pending = { data: undefined, isError: false };
  const failed = { data: undefined, isError: true };

  it('er åben på en server uden betaling, også før abonnementet er hentet', () => {
    expect(scheduleAccess(ok({ enabled: false }), ok(null))).toBe('available');
    expect(scheduleAccess(ok({ enabled: false }), failed)).toBe('available');
  });

  it('er låst uden abonnement, når serveren har betaling', () => {
    expect(scheduleAccess(ok({ enabled: true }), ok(null))).toBe('locked');
  });

  it('åbner aldrig på et manglende svar', () => {
    expect(scheduleAccess(pending, ok(plan()))).toBe('loading');
    expect(scheduleAccess(ok({ enabled: true }), pending)).toBe('loading');
    expect(scheduleAccess(failed, ok(plan()))).toBe('error');
    expect(scheduleAccess(ok({ enabled: true }), failed)).toBe('error');
  });
});

describe('modtagere', () => {
  it('deler på komma, semikolon og mellemrum og fjerner gentagelser', () => {
    expect(parseRecipients(' a@x.dk, b@x.dk;c@x.dk\nA@x.dk ')).toEqual(['a@x.dk', 'b@x.dk', 'c@x.dk']);
  });

  it('kræver mindst én og højst ti', () => {
    const addresses = (count: number) => Array.from({ length: count }, (_, i) => `m${i}@firma.dk`).join(',');
    expect(validateSchedule(values({ recipients: ' , ' })).recipients).toBe('Angiv mindst én modtager');
    expect(validateSchedule(values({ recipients: addresses(10) }))).toEqual({});
    expect(validateSchedule(values({ recipients: addresses(11) })).recipients).toBe('Du kan højst angive 10 modtagere');
  });

  it.each(['kunde@firma', 'kunde..a@firma.dk', 'kunde', 'køb@firma.dk'])('afviser %s som serverens zod gør', (address) => {
    expect(validateSchedule(values({ recipients: `ok@firma.dk, ${address}` })).recipients).toBe(`Ugyldig mailadresse: ${address}`);
  });
});

describe('sendedag og skabelon', () => {
  it.each([
    ['weekly', 7, true],
    ['weekly', 8, false],
    ['monthly', 28, true],
    ['monthly', 29, false],
    ['monthly', 0, false],
    ['monthly', 1.5, false],
  ] as const)('%s dag %s: gyldig = %s', (frequency, sendDay, valid) => {
    expect(validateSchedule(values({ frequency, sendDay })).sendDay === undefined).toBe(valid);
  });

  it('kræver en skabelon', () => {
    expect(validateSchedule(values({ templateId: null })).templateId).toBe('Vælg en skabelon');
  });
});

it('sender serverens felter og intet andet', () => {
  expect(toCreateScheduleInput({ ...values({ frequency: 'weekly', sendDay: 5, format: 'csv' }), templateId: 't1' })).toEqual({
    reportTemplateId: 't1',
    frequency: 'weekly',
    sendDay: 5,
    recipients: ['kunde@firma.dk'],
    format: 'csv',
  });
});

describe('visning', () => {
  it('læser ugedage som ISO: 1 er mandag og 7 er søndag', () => {
    expect(isoWeekdayName(1)).toBe('mandag');
    expect(isoWeekdayName(7)).toBe('søndag');
    expect(scheduleTiming({ frequency: 'weekly', sendDay: 5 })).toBe('Hver fredag');
    expect(scheduleTiming({ frequency: 'monthly', sendDay: 1 })).toBe('Den 1. hver måned');
  });

  it('siger, når rapporten aldrig er sendt', () => {
    expect(lastSentLabel(null)).toBe('Ikke sendt endnu');
    expect(lastSentLabel(new Date('2025-12-01T06:05:00Z'))).toContain('1. dec. 2025');
  });

  it('siger, hvilken periode skabelonen dækker', () => {
    expect(periodHint({ filters: { dateRange: 'thisMonth' } })).toContain('næsten tom');
    expect(periodHint({ filters: { dateRange: 'lastMonth' } })).toContain('måneden før');
    expect(periodHint({ filters: { dateRange: 'custom', customStart: '2026-01-01', customEnd: '2026-01-31' } })).toContain('2026-01-01 – 2026-01-31');
    expect(periodHint({ filters: { dateRange: 'nyt' } })).toBeNull();
  });
});
