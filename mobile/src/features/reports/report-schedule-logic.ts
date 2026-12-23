import type { ReportConfig } from './report-logic';
import type { RouterInputs, RouterOutputs } from '~/api/app-router';
import z from 'zod';
import { weekdayName } from '~/features/recurring/recurring-logic';
import { formatDateShort } from '~/lib/format';
import { translate } from '~/lib/i18n';

export type ReportSchedule = RouterOutputs['reports']['listSchedules'][number];
export type ReportTemplate = RouterOutputs['reportTemplates']['list'][number];
export type CreateScheduleInput = RouterInputs['reports']['createSchedule'];
export type ScheduleFrequency = CreateScheduleInput['frequency'];
export type ScheduleFormat = NonNullable<CreateScheduleInput['format']>;

/** Serverens `.max(10)` på `createSchedule.recipients`. */
export const MAX_RECIPIENTS = 10;
/** Serverens `.max(28)`: dag 29–31 findes ikke i alle måneder. */
export const MAX_MONTH_DAY = 28;
/** Serveren afviser en ugentlig `sendDay` over 7 (1 = mandag, 7 = søndag). */
export const MAX_WEEKDAY = 7;

export type ScheduleAccess = 'loading' | 'error' | 'locked' | 'available';

export type PlanDetails = Pick<
  NonNullable<RouterOutputs['subscription']['getDetails']>,
  'status' | 'isFree' | 'isTrialExpired' | 'pastDueSince'
>;

const GRACE_MS = 7 * 86_400_000;

/**
 * Har kontoen en plan, der dækker planlagte rapporter?
 *
 * Følger serverens `resolvePlanTier` med én bevidst forskel: serveren lader
 * også Gratis igennem, men featuren hører til de betalte planer (#94). En
 * prøveperiode tæller som betalt, så længe den løber.
 */
export function hasPaidPlan(details: PlanDetails | null | undefined, now = Date.now()): boolean {
  if (!details || details.isFree)
    return false;
  if (details.status === 'trialing')
    return !details.isTrialExpired;
  if (details.status === 'past_due')
    return !details.pastDueSince || now - new Date(details.pastDueSince).getTime() <= GRACE_MS;
  return details.status === 'active';
}

/**
 * Uden betaling på serveren (selvhost) svarer `getDetails` null, og serveren
 * åbner alt. Null betyder altså kun «ingen plan», når betaling er slået til.
 */
export function scheduleAccess(
  billing: { data?: { enabled: boolean }; isError: boolean },
  details: { data?: PlanDetails | null; isError: boolean },
): ScheduleAccess {
  if (billing.data?.enabled === false)
    return 'available';
  if (billing.data && details.data !== undefined)
    return hasPaidPlan(details.data) ? 'available' : 'locked';
  return billing.isError || details.isError ? 'error' : 'loading';
}

export type ScheduleFormValues = {
  templateId: string | null;
  frequency: ScheduleFrequency;
  sendDay: number;
  recipients: string;
  format: ScheduleFormat;
};

export type ScheduleFormErrors = Partial<Record<'templateId' | 'sendDay' | 'recipients', string>>;

export function emptySchedule(): ScheduleFormValues {
  return { templateId: null, frequency: 'monthly', sendDay: 1, recipients: '', format: 'pdf' };
}

/** Samme skilletegn som web. Gentagelser fjernes, så ingen får rapporten to gange. */
export function parseRecipients(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[,;\s]+/).filter((address) => {
    const key = address.toLowerCase();
    if (!address || seen.has(key))
      return false;
    seen.add(key);
    return true;
  });
}

// Samme zod-regel som serverens, så appen og serveren er enige om hver adresse.
const emailSchema = z.string().email();

function recipientsError(recipients: string[]): string | undefined {
  if (recipients.length === 0)
    return translate('reports.schedule.error_recipients');
  const invalid = recipients.find(address => !emailSchema.safeParse(address).success);
  if (invalid)
    return translate('reports.schedule.error_email', { address: invalid });
  if (recipients.length > MAX_RECIPIENTS)
    return translate('reports.schedule.error_too_many', { max: MAX_RECIPIENTS });
}

export function validateSchedule(values: ScheduleFormValues): ScheduleFormErrors {
  const errors: ScheduleFormErrors = {};
  if (!values.templateId)
    errors.templateId = translate('reports.schedule.error_template');
  const maxDay = values.frequency === 'weekly' ? MAX_WEEKDAY : MAX_MONTH_DAY;
  if (!Number.isInteger(values.sendDay) || values.sendDay < 1 || values.sendDay > maxDay)
    errors.sendDay = translate('reports.schedule.error_day');
  const recipients = recipientsError(parseRecipients(values.recipients));
  if (recipients)
    errors.recipients = recipients;
  return errors;
}

/** Kald kun efter en `validateSchedule` uden fejl. */
export function toCreateScheduleInput(values: ScheduleFormValues & { templateId: string }): CreateScheduleInput {
  return {
    reportTemplateId: values.templateId,
    frequency: values.frequency,
    sendDay: values.sendDay,
    recipients: parseRecipients(values.recipients),
    format: values.format,
  };
}

/** Serverens ISO-ugedag (7 = søndag) til `weekdayName`s 0 = søndag. */
export function isoWeekdayName(day: number): string {
  return weekdayName(day % 7) ?? String(day);
}

export function formatLabel(format: string): string {
  return format === 'xlsx' ? 'Excel' : format.toUpperCase();
}

export function scheduleTiming(schedule: Pick<ReportSchedule, 'frequency' | 'sendDay'>): string {
  return schedule.frequency === 'weekly'
    ? translate('recurring.frequency_weekly_day', { day: isoWeekdayName(schedule.sendDay) })
    : translate('reports.schedule.monthly_on', { day: schedule.sendDay });
}

export function lastSentLabel(lastSentAt: ReportSchedule['lastSentAt']): string {
  return lastSentAt
    ? translate('reports.schedule.last_sent', { date: formatDateShort(lastSentAt) })
    : translate('reports.schedule.never_sent');
}

type ReportFilters = NonNullable<ReportConfig['filters']>;

const ROLLING_RANGES: ReportFilters['dateRange'][] = ['thisMonth', 'lastMonth', 'thisQuarter', 'thisYear'];

/**
 * Hvilken periode rapporten dækker, når den sendes. Den ligger i skabelonen og
 * kan ikke ændres her. Serverens egne skabeloner dækker indeværende måned, så
 * en afsendelse den 1. er næsten tom, og det skal siges før oprettelsen.
 */
export function periodHint(config: unknown): string | null {
  // `config` er rå jsonb i skabelonens række, så formen er ikke garanteret.
  const { dateRange = 'thisMonth', customStart = '', customEnd = '' } = (config as { filters?: ReportFilters } | null)?.filters ?? {};
  if (dateRange === 'custom')
    return translate('reports.schedule.covers.custom', { start: customStart, end: customEnd });
  return ROLLING_RANGES.includes(dateRange) ? translate(`reports.schedule.covers.${dateRange}`) : null;
}
