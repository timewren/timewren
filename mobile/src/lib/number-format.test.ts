import { toClientInput, validateClient } from '~/features/clients/client-form-logic';
import { formatDays } from '~/features/enterprise/absence/absence-logic';
import { formatDelta as formatFlexDelta } from '~/features/enterprise/flex/flex-logic';
import { parseOvertimeHours } from '~/features/enterprise/overtime/overtime-logic';
import { formatDelta, parseHoursInput as parseTimesheetHours } from '~/features/enterprise/timesheet/week';
import { formatHoursInput, parseHoursInput } from '~/features/entries/duration';
import { lineAmount, savedLines } from '~/features/invoices/invoice-lines-logic';
import { entriesToCsv } from '~/features/local/local-logic';
import { parseDecimal } from '~/features/prepaid/prepaid-logic';
import { usageText } from '~/features/project-health/project-health-logic';
import { emptyProject, toProjectInput, validateProject } from '~/features/projects/project-form-logic';
import { displayDecimal, normalizeDecimal } from '~/features/settings/normalize-decimal';
import { formatMinutes, parseHoursToMinutes } from '~/features/tasks/task-logic';
import { formatGapHours } from '~/features/waste/waste-logic';
import {
  decimalText,
  formatHours,
  formatHoursClock,
  formatMoney,
  formatNumber,
  formatPercent,
  formatPercentValue,
  formatRawNumber,
  localizeDecimalText,
  parseLeadingDecimal,
} from '~/lib/format';
import i18n from '~/lib/i18n';
import { intlLocale } from '~/lib/locale';

let mockIsTimeWren = false;
jest.mock('~/features/server/server-config', () => Object.defineProperty(
  { ...jest.requireActual('~/features/server/server-config') },
  'isTimeWren',
  { get: () => mockIsTimeWren },
));

type BrandName = 'TimeTrack' | 'TimeWren';

async function use(brand: BrandName, language: string) {
  mockIsTimeWren = brand === 'TimeWren';
  await i18n.changeLanguage(language);
}

afterAll(() => use('TimeTrack', 'en'));

/** Alle visninger af timer, beløb, dage og procenter for ét brand og ét sprog. */
function shown() {
  return {
    hours: [formatHours(20.75), formatHours(-7.5), formatHours('1234.5'), formatHours(1234.5, { unit: false })],
    money: [formatMoney(1234.5), formatMoney(-1234.5), formatMoney(1234567)],
    percent: [formatPercent(0.25), formatPercentValue(-5), formatPercentValue(1250), formatPercentValue(12.5)],
    usage: usageText({ estimatedBudget: 1000, budgetPercentage: 1250 } as Parameters<typeof usageText>[0]),
    deltas: [formatDelta(-1.5), formatFlexDelta(1234.5)],
    other: [formatDays('2.50'), formatMinutes(90), formatGapHours(96), formatNumber(1.234), formatRawNumber('7.40')],
    inputs: [formatHoursInput(1.5), displayDecimal('1234.50'), localizeDecimalText('850.50')],
  };
}

const DANISH = {
  hours: ['20,75 t', '-7,5 t', '1.234,5 t', '1.234,5'],
  money: ['1.234,50 kr.', '-1.234,50 kr.', '1.234.567 kr.'],
  deltas: ['−1,5 t', '+1.234,5 t'],
};

describe('talvisning pr. brand og sprog', () => {
  it('timeWren på engelsk bruger engelsk format', async () => {
    await use('TimeWren', 'en');
    expect(shown()).toEqual({
      hours: ['20.75 h', '-7.5 h', '1,234.5 h', '1,234.5'],
      money: ['1,234.50 kr.', '-1,234.50 kr.', '1,234,567 kr.'],
      percent: ['25%', '-5%', '1,250%', '12.5%'],
      usage: '1,250%',
      deltas: ['−1.5 h', '+1,234.5 h'],
      other: ['2.5 days', '1.5 h', '1.6 h', '1.234', '7.4'],
      inputs: ['1.5', '1234.5', '850.50'],
    });
  });

  it('timeWren på dansk bruger dansk format', async () => {
    await use('TimeWren', 'da');
    expect(shown()).toEqual({
      ...DANISH,
      percent: ['25 %', '-5 %', '1.250 %', '12,5 %'],
      usage: '1.250 %',
      other: ['2,5 dage', '1,5 t', '1,6 t', '1,234', '7,4'],
      inputs: ['1,5', '1234,5', '850,50'],
    });
  });

  it('timeTrack på dansk er uændret', async () => {
    await use('TimeTrack', 'da');
    expect(shown()).toEqual({
      ...DANISH,
      percent: ['25 %', '-5 %', '1250 %', '12.5 %'],
      usage: '1250 %',
      other: ['2,5 dage', '1,5 t', '1,6 t', '1,234', '7.40'],
      inputs: ['1,5', '1234,5', '850.50'],
    });
  });

  it('timeTrack på engelsk beholder dansk talformat', async () => {
    await use('TimeTrack', 'en');
    expect(shown()).toEqual({
      hours: ['20,75 h', '-7,5 h', '1.234,5 h', '1.234,5'],
      money: DANISH.money,
      percent: ['25 %', '-5 %', '1250 %', '12.5 %'],
      usage: '1250 %',
      deltas: ['−1,5 h', '+1.234,5 h'],
      other: ['2,5 days', '1,5 h', '1,6 h', '1,234', '7.40'],
      inputs: ['1,5', '1234,5', '850.50'],
    });
  });

  it.each(['de', 'es'])('%s har samme format i begge brands', async (language) => {
    await use('TimeTrack', language);
    const timetrack = [formatHours(-20.75), formatMoney(1234567.5), formatPercent(0.25)];
    await use('TimeWren', language);
    expect([formatHours(-20.75), formatMoney(1234567.5), formatPercent(0.25)]).toEqual(timetrack);
  });

  it('procenter i oversættelser får tegnet fra hjælperen', async () => {
    await use('TimeWren', 'en');
    expect(i18n.t('invoices.vat', { rate: formatPercentValue(25) })).toBe('VAT (25%)');
    await use('TimeTrack', 'da');
    expect(i18n.t('invoices.vat', { rate: formatPercentValue(25) })).toBe('Moms (25 %)');
  });

  it('varigheder og sortering ændres ikke', async () => {
    await use('TimeWren', 'en');
    expect(formatHoursClock(2.5)).toBe('2:30');
    expect(intlLocale()).toBe('da-DK');
  });
});

describe.each<[BrandName, string]>([
  ['TimeTrack', 'da'],
  ['TimeTrack', 'en'],
  ['TimeWren', 'da'],
  ['TimeWren', 'en'],
])('indtastning i %s på %s', (brand, language) => {
  beforeEach(() => use(brand, language));

  it('læser ét komma eller punktum som decimaltegn i alle felter', () => {
    for (const text of ['1.5', '1,5']) {
      expect(parseHoursInput(text)).toBe(1.5);
      expect(parseTimesheetHours(text)).toBe(1.5);
      expect(parseDecimal(text)).toBe(1.5);
      expect(parseHoursToMinutes(text)).toBe(90);
      expect(parseOvertimeHours(`-${text}`, 'adjustment')).toBe(-1.5);
      expect(normalizeDecimal(text)).toBe('1.5');
      expect(lineAmount(text, '100')).toBe('150.00');
      expect(toProjectInput({ ...emptyProject(null), hourlyRate: text }, undefined).hourlyRate).toBe('1.5');
    }
  });

  it('læser tusindtal, når begge tegn eller flere grupper gør det entydigt', () => {
    for (const text of ['1.234,50', '1,234.50', '1 234,50']) {
      expect(parseDecimal(text)).toBe(1234.5);
      expect(normalizeDecimal(text)).toBe('1234.5');
      expect(lineAmount('1', text)).toBe('1234.50');
      const project = { ...emptyProject(null), name: 'Projekt', fixedPrice: text };
      expect(validateProject(project)).toEqual({});
      expect(toProjectInput(project, undefined).fixedPrice).toBe('1234.50');
    }
    expect(decimalText('1.234.567')).toBe('1234567');
    expect(decimalText('-1,234,567.8')).toBe('-1234567.8');
  });

  it('læser ét tegn foran tre cifre som decimaltegn og afviser ulæselige tal', () => {
    expect(decimalText('1,234')).toBe('1.234');
    expect(decimalText('1.234')).toBe('1.234');
    for (const text of ['', '.', '1.2.3', '1,23,4', '1.23,4,5', '12.34,5', 'abc', '5 kr.'])
      expect(decimalText(text)).toBeNull();
    const client = { defaultHourlyRate: '1,234', name: 'Kunde', email: '' } as Parameters<typeof validateClient>[0];
    expect(validateClient(client).defaultHourlyRate).toBeTruthy();
  });

  it('tåler tekst efter tallet, men gætter ikke på ulæselige tal', () => {
    expect(parseLeadingDecimal('5 t')).toBe(5);
    for (const text of ['1.234,50 kr.', '1,234.50 kr.', '1 234,50 kr.'])
      expect(normalizeDecimal(text)).toBe('1234.5');
    for (const text of ['1.2.3', '1234.567,50', 'kr. 5', ''])
      expect(parseLeadingDecimal(text)).toBeNaN();
  });

  it('læser kun mellemrum som tusindtalsskilletegn foran præcis tre cifre', () => {
    for (const space of [' ', '\u00A0', '\u202F']) {
      expect(decimalText(`1${space}234`)).toBe('1234');
      expect(decimalText(`-12${space}345${space}678,5`)).toBe('-12345678.5');
      expect(parseLeadingDecimal(`1${space}234,50${space}kr.`)).toBe(1234.5);
      for (const text of [`5${space}1`, `1${space}23`, `1${space}2345`, `1234${space}567`, `1${space}${space}234`, `1${space}234.567,5`])
        expect(decimalText(text)).toBeNull();
      expect(parseLeadingDecimal(`5${space}1`)).toBeNaN();
      expect(parseHoursInput(`1${space}2`)).toBeNull();
    }
    expect(decimalText(' 7,5 ')).toBe('7.5');
    expect(parseHoursInput('2t 15m')).toBe(2.25);
  });

  it('afviser brøker i stedet for at gætte', () => {
    for (const text of ['5 1/2', '1/2', '5/2', '5 t / 2']) {
      expect(decimalText(text)).toBeNull();
      expect(parseLeadingDecimal(text)).toBeNaN();
      expect(parseHoursInput(text)).toBeNull();
      expect(parseHoursToMinutes(text)).toBeNull();
      expect(parseOvertimeHours(text, 'used')).toBeNull();
      expect(normalizeDecimal(text)).toBeUndefined();
    }
  });

  it('afviser brøktegn og klokkeslæt i felter, der kun tager decimaltal', () => {
    for (const text of ['5½', '5 ½', '½', '1⅓', '5 1\u20442', '1:30', '1:30 t']) {
      expect(parseLeadingDecimal(text)).toBeNaN();
      expect(parseHoursToMinutes(text)).toBeNull();
      expect(parseOvertimeHours(text, 'used')).toBeNull();
      expect(normalizeDecimal(text)).toBeUndefined();
    }
    expect(parseHoursInput('1:30')).toBe(1.5);
  });

  it('sender punktum til API\'et og lader gyldige værdier være', () => {
    const line = { id: 'a', description: 'Timer', quantity: '7,5', unitPrice: '1.234,50', timeEntryId: null };
    expect(savedLines([line])[0]).toMatchObject({ quantity: '7.5', unitPrice: '1234.50', amount: '9258.75' });
    expect(savedLines([{ ...line, quantity: '2.00', unitPrice: '500.00' }])[0]).toMatchObject({ quantity: '2.00', unitPrice: '500.00' });
    const client = { name: 'Kunde', company: '', email: '', phone: '', cvrNumber: '', address: '', postalCode: '', city: '', defaultHourlyRate: localizeDecimalText('850.00'), color: null, notes: '' };
    expect(toClientInput(client, undefined).defaultHourlyRate).toBe('850.00');
  });

  it('beholder dansk decimalkomma i CSV-eksporten', () => {
    const entry = { id: 'e', description: 'Møde', startedAt: '2026-09-21T08:00:00.000Z', endedAt: '2026-09-21T09:30:00.000Z', projectId: null, clientId: null, tagIds: [] };
    const data = { entries: [entry], projects: [], clients: [], tags: [] } as unknown as Parameters<typeof entriesToCsv>[0];
    expect(entriesToCsv(data, { start: '2026-09-21', end: '2026-09-21' })).toContain(';1,50;Møde;');
  });
});
