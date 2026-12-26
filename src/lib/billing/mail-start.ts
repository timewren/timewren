/**
 * Startdatoer for mails, læst ved kørsel. En dato i stedet for til/fra: når en
 * mail tændes, må den ikke sendes om gamle hændelser. Der er med vilje ingen
 * standardværdi: alt andet end et gyldigt ISO-tidspunkt med tidszone betyder
 * slukket.
 */
export type MailStartEnv =
  | "DUNNING_INVOICE_LINK_FROM"
  | "FIRST_PAYMENT_NOTICE_FROM"
  | "PLAN_END_NOTICE_FROM"
  | "WIN_BACK_EMAILS_FROM";

const ISO_INSTANT =
  /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Startdatoen, eller null når mailen er slukket (tom, ugyldig eller fremtidig). */
export function mailStart(name: MailStartEnv, now = Date.now()): Date | null {
  const value = process.env[name]?.trim() ?? "";
  const day = ISO_INSTANT.exec(value)?.[1];
  if (!day) return null;
  // Date ruller 2027-02-30 videre til 2. marts; det er en tastefejl.
  const midnight = new Date(`${day}T00:00:00Z`);
  if (
    Number.isNaN(midnight.getTime()) ||
    midnight.toISOString().slice(0, 10) !== day
  ) {
    return null;
  }
  const start = new Date(value);
  return start.getTime() <= now ? start : null;
}

/** Skete hændelsen på eller efter startdatoen? Altid false, når den er slukket. */
export function isAfterMailStart(
  name: MailStartEnv,
  at: Date | number | null | undefined,
  now = Date.now(),
): boolean {
  const start = mailStart(name, now);
  return !!start && at != null && new Date(at).getTime() >= start.getTime();
}
