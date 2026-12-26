import type { RouterInputs, RouterOutputs } from '~/api/app-router';
import { blankToUndefined } from '~/features/clients/client-logic';
import { toISODate } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { prepaidExpiryDateStr } from '~/lib/prepaid-expiry';
import { isISODate, parseDecimal } from './prepaid-logic';

type PrepaidInput = RouterInputs['prepaid']['create'];
type PrepaidPackage = RouterOutputs['prepaid']['getById'];

/** Hvad sker der, når kortet løber tomt (web #93): afvis, overtræk som gæld, eller fakturér. */
export type OverdraftPolicy = 'block' | 'allow' | 'invoice';
export const OVERDRAFT_POLICIES: readonly OverdraftPolicy[] = ['block', 'allow', 'invoice'];

/** Klipstørrelser i minutter; '' = præcise timer (ingen oprunding). */
export const CLIP_SIZES = ['', '15', '30', '60'] as const;

export type PrepaidFormValues = {
  name: string;
  clientId: string | null;
  totalHours: string;
  hourlyRate: string;
  expiryDate: string;
  description: string;
  autoDeduct: boolean;
  overdraftPolicy: OverdraftPolicy;
  /** Minutter som tekst; '' = præcise timer */
  clipSizeMinutes: string;
};

export type PrepaidFormErrors = Partial<Record<keyof PrepaidFormValues, string>>;

export function emptyPrepaid(clientId: string | null): PrepaidFormValues {
  return {
    name: '',
    clientId,
    totalHours: '',
    hourlyRate: '',
    expiryDate: '',
    description: '',
    autoDeduct: true,
    overdraftPolicy: 'block',
    clipSizeMinutes: '',
  };
}

function isPolicy(value: unknown): value is OverdraftPolicy {
  return typeof value === 'string' && (OVERDRAFT_POLICIES as readonly string[]).includes(value);
}

/** Et eksisterende kort → formularens værdier (redigér). */
export function prepaidValuesFrom(pkg: PrepaidPackage): PrepaidFormValues {
  // Den danske kalenderdag, som web viser og tester udløb på; telefonens
  // tidszone må ikke flytte den (UTC-midnat er dagen før i New York).
  const expiry = prepaidExpiryDateStr(pkg.expiryDate) ?? '';
  return {
    name: pkg.name,
    clientId: pkg.clientId,
    totalHours: String(Number.parseFloat(pkg.totalHours)).replace('.', ','),
    hourlyRate: String(Number.parseFloat(pkg.hourlyRate)).replace('.', ','),
    expiryDate: expiry,
    description: pkg.description ?? '',
    autoDeduct: pkg.autoDeduct !== false,
    overdraftPolicy: isPolicy(pkg.overdraftPolicy) ? pkg.overdraftPolicy : 'block',
    clipSizeMinutes: pkg.clipSizeMinutes ? String(pkg.clipSizeMinutes) : '',
  };
}

/** Spejler backendens `prepaidPackageInput`. */
export function validatePrepaid(v: PrepaidFormValues): PrepaidFormErrors {
  const errors: PrepaidFormErrors = {};
  if (v.name.trim().length < 2)
    errors.name = translate('prepaid.error_name');
  if (!v.clientId)
    errors.clientId = translate('prepaid.error_client');
  const hours = parseDecimal(v.totalHours);
  if (hours === null || hours < 0.01)
    errors.totalHours = translate('prepaid.error_hours');
  const rate = parseDecimal(v.hourlyRate);
  if (rate === null || rate < 0)
    errors.hourlyRate = translate('prepaid.error_rate');
  if (v.expiryDate.trim() && !isISODate(v.expiryDate.trim()))
    errors.expiryDate = translate('prepaid.error_date');
  return errors;
}

function clipMinutes(text: string): number | null {
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n >= 1 && n <= 480 ? n : null;
}

/**
 * Formular → `prepaid.create`/`update`-input. Købsdatoen er i dag; ved
 * redigering overskriver kalderen den med kortets egen.
 */
export function toPrepaidInput(v: PrepaidFormValues, today: Date = new Date()): PrepaidInput {
  return {
    name: v.name.trim(),
    clientId: v.clientId ?? '',
    totalHours: parseDecimal(v.totalHours) ?? 0,
    hourlyRate: parseDecimal(v.hourlyRate) ?? 0,
    purchaseDate: toISODate(today),
    expiryDate: blankToUndefined(v.expiryDate),
    description: blankToUndefined(v.description),
    autoDeduct: v.autoDeduct,
    overdraftPolicy: v.overdraftPolicy,
    clipSizeMinutes: clipMinutes(v.clipSizeMinutes),
  };
}

/** Et øjeblik fra serveren (Date eller ISO-tekst) som ISO-tekst, uændret. */
function asIso(value: Date | string): string {
  return new Date(value).toISOString();
}

/**
 * Formular → `prepaid.update`-input for et eksisterende kort. Købsdatoen
 * sendes tilbage præcis som serveren har den, og det samme gør udløbsdatoen,
 * når brugeren ikke har ændret den. Ellers ville en navnerettelse skrive
 * telefonens lokale kalenderdag tilbage og flytte datoen i en anden tidszone.
 */
export function toPrepaidEditInput(
  v: PrepaidFormValues,
  original: { purchaseDate: Date | string; expiryDate: Date | string | null },
): PrepaidInput {
  const unchangedExpiry = original.expiryDate !== null && v.expiryDate.trim() === prepaidExpiryDateStr(original.expiryDate);
  return {
    ...toPrepaidInput(v),
    purchaseDate: asIso(original.purchaseDate),
    expiryDate: unchangedExpiry && original.expiryDate !== null ? asIso(original.expiryDate) : blankToUndefined(v.expiryDate),
  };
}
