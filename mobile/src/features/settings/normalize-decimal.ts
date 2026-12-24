import { formatDecimalInput, parseLeadingDecimal } from '~/lib/format';

/** Tal-felt som streng til backenden; tom eller ugyldig streng betyder "ikke sat". Komma accepteres som decimal. */
export function normalizeDecimal(value: string): string | undefined {
  const n = parseLeadingDecimal(value);
  return Number.isFinite(n) && n >= 0 ? String(n) : undefined;
}

/** Backend-decimal ("37.0", "450.00") → visning i inputfelt ("37", "450"). Tom ved null. */
export function displayDecimal(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '')
    return '';
  const n = Number(value);
  if (!Number.isFinite(n))
    return String(value);
  return formatDecimalInput(n);
}
