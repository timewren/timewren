import { z } from "zod";
import { alunta, resolveAluntaPlanTier } from "@/lib/alunta";
import { aluntaPlanIdGroups } from "@/lib/config";
import {
  addDaysToDateStr,
  addMonthsToDateStr,
  isDateStr,
} from "@/lib/time/copenhagen";

/**
 * Den første betaling efter en prøve, læst hos Alunta. Kilden er Aluntas egen
 * forhåndsvisning af næste opkrævning (`upcoming-invoices`): beløbet er det,
 * der bliver trukket, med rabat og moms. Vi regner intet selv ud, og
 * passer abonnementet og opkrævningen ikke sammen, er svaret en grund i stedet
 * for et beløb.
 */
export interface FirstPayment {
  /** Dagen beløbet trækkes (yyyy-MM-dd). */
  date: string;
  /** Prøvens sidste dag; en opsigelse til og med den stopper betalingen. */
  trialEnd: string;
  /** Beløbet inkl. moms i valutaens mindste enhed. */
  amountMinor: number;
  vatMinor: number;
  currency: string;
  /** Måneder mellem betalinger. TimeTrack sælger kun månedlig og årlig. */
  interval: 1 | 12;
  planTier: "privat" | "solo" | "team" | "business";
}

export interface PaymentReading {
  payment: FirstPayment | NoFirstPayment;
  /**
   * Prøvens sidste dag, når Alunta siger, at den løber; ellers null. En mail
   * må kun nævne prøvens dato, når den står her: vores kopi kan være gammel.
   */
  trialEnd: string | null;
}

/** Hvorfor der ikke er en sikker første betaling. Tælles i cron-loggen. */
export type NoFirstPayment =
  | "cancelled"
  | "not_in_trial"
  | "no_charge"
  | "blocked"
  | "terms_unclear"
  | "price_unclear"
  | "period_unclear"
  | "unreadable";

/** Statusser, hvor et andet abonnement hverken løber eller koster noget. */
const ENDED = new Set(["cancelled", "canceled", "ended", "expired"]);

// Datoer kommer både som yyyy-MM-dd og som midnat UTC; datodelen er dagen.
const day = z
  .string()
  .transform((value) => value.slice(0, 10))
  .refine(isDateStr);
const minor = z.number().int();
const currency = z.string().regex(/^[A-Z]{3}$/);

const subscriptionSchema = z.object({
  uuid: z.string(),
  status: z.string(),
  start_date: z.string().nullish(),
  end_date: z.string().nullable(),
  interval: z.number(),
  currency,
  // Binding ville gøre "opsig inden, så trækkes der intet" forkert.
  binding_months: z.number().nullable(),
  trial: z.object({ end_date: day, is_active: z.boolean() }).nullable(),
  customer: z.object({ uuid: z.string().min(1) }),
});

const upcomingSchema = z.object({
  estimated: z.boolean(),
  invoices: z.array(
    z.object({
      collection: z.string(),
      estimated: z.boolean(),
      invoice: z
        .object({
          currency,
          total: minor,
          vat: minor,
          total_with_vat: minor,
          invoice_lines: z.array(
            z.object({
              type: z.string(),
              is_proration: z.boolean(),
              subscription_uuid: z.string().nullable(),
              plan_uuid: z.string().nullable(),
              period_start: day.nullable(),
              period_end: day.nullable(),
            }),
          ),
        })
        .nullable(),
    }),
  ),
  charges: z.array(z.object({ currency, amount: minor, charge_date: day })),
});

const isCancelled = (sub: z.infer<typeof subscriptionSchema>) =>
  sub.end_date !== null ||
  sub.status === "under_cancellation" ||
  ENDED.has(sub.status);

/**
 * Er en prøve hos Alunta slut før `day`, så den første betaling er kommet?
 * `lastDay` er prøvens sidste dag hos os. Opsagt senest den dag kommer der
 * ingen betaling; opsagt senere er den trukket. Har abonnementet ingen prøve,
 * er det enten købt efter prøven eller en prøve, Alunta ikke viser mere. Har
 * Alunta vist den før (`shownBefore`), er det det sidste. Ellers skiller
 * startdatoen dem. Kan svaret ikke læses, er det ja, så en manglende mail
 * hellere meldes end overses. Kaster, når Alunta ikke svarer.
 */
export async function trialEndedBefore(
  subscriptionUuid: string,
  day: string,
  lastDay: string,
  shownBefore: boolean,
): Promise<boolean> {
  const parsed = subscriptionSchema.safeParse(
    (await alunta.subscriptions.get(subscriptionUuid)).data,
  );
  if (!parsed.success) return true;
  const { trial, start_date: started, end_date: end } = parsed.data;
  const trialEnd = trial?.end_date ?? lastDay;
  if (isCancelled(parsed.data) && (!end || end.slice(0, 10) <= trialEnd))
    return false;
  if (trial) return trialEnd < day;
  return shownBefore || !started || started.slice(0, 10) < lastDay;
}

const runningTrial = z.object({
  trial: z.object({ end_date: day, is_active: z.literal(true) }),
});

/** En hel periode; månedsslut kan forskyde den sidste dag et par dage. */
function isFullPeriod(start: string, end: string, months: number): boolean {
  const expected = addDaysToDateStr(addMonthsToDateStr(start, months), -1);
  return Math.abs(Date.parse(expected) - Date.parse(end)) <= 3 * 86_400_000;
}

/** Læs den første betaling set fra `today`. Kaster, når Alunta ikke svarer. */
export async function readFirstPayment(
  subscriptionUuid: string,
  today: string,
): Promise<PaymentReading> {
  const { data } = await alunta.subscriptions.get(subscriptionUuid);
  const running = runningTrial.safeParse(data).data?.trial.end_date;
  const trialEnd = running && running >= today ? running : null;
  return { payment: await paymentFrom(data, trialEnd), trialEnd };
}

async function paymentFrom(
  data: unknown,
  trialEnd: string | null,
): Promise<FirstPayment | NoFirstPayment> {
  const parsedSub = subscriptionSchema.safeParse(data);
  if (!parsedSub.success) return "unreadable";
  const sub = parsedSub.data;
  if (isCancelled(sub)) return "cancelled";
  // En anden status er ikke en opsigelse: kunden kan stadig blive opkrævet.
  if (sub.status !== "active") return "unreadable";
  if (!trialEnd) return "not_in_trial";
  if (sub.binding_months !== null) return "terms_unclear";
  if (sub.interval !== 1 && sub.interval !== 12) return "terms_unclear";

  const parsed = upcomingSchema.safeParse(
    (await alunta.customers.upcomingInvoices(sub.customer.uuid)).data,
  );
  if (!parsed.success) return "unreadable";
  const { invoices, charges, estimated } = parsed.data;
  if (invoices.some(({ collection }) => collection === "blocked"))
    return "blocked";
  // Uden et korttræk er der ingen betalingsdato at varsle, fx ved faktura.
  if (charges.length === 0) return "no_charge";
  if (charges.length !== 1 || invoices.length !== 1) return "price_unclear";

  const [charge] = charges;
  const [{ invoice, estimated: invoiceEstimated }] = invoices;
  if (charge.amount <= 0) return "no_charge";
  if (
    !invoice ||
    estimated ||
    invoiceEstimated ||
    charge.amount !== invoice.total_with_vat ||
    invoice.total + invoice.vat !== invoice.total_with_vat ||
    charge.currency !== invoice.currency ||
    charge.currency !== sub.currency
  )
    return "price_unclear";

  // Kun TimeTrack-planer for hele perioder: et engangsbeløb, et gebyr, en
  // regulering eller et andet produkt er ikke planens pris.
  const lines = invoice.invoice_lines;
  const known = new Set(Object.values(aluntaPlanIdGroups()).flat());
  const own = lines.find((line) => line.subscription_uuid === sub.uuid);
  if (
    !own?.plan_uuid ||
    lines.some(
      (line) =>
        line.type !== "subscription" ||
        line.is_proration ||
        !line.plan_uuid ||
        !known.has(line.plan_uuid),
    )
  )
    return "price_unclear";

  // Ekstra pladser er deres eget abonnement hos Alunta. En opsigelse i appen
  // stopper begge fornyelser, men de kan være betalt og fornyes en anden dag end
  // planen, og så står de ikke på denne faktura. Varslet har kun ét beløb og én
  // dato. Derfor slås kundens abonnementer også op.
  if (lines.some((line) => line.subscription_uuid !== sub.uuid))
    return "terms_unclear";
  const others = await alunta.subscriptions.listAllForCustomer(
    [],
    sub.customer.uuid,
  );
  if (
    others.some(({ uuid, status }) => uuid !== sub.uuid && !ENDED.has(status))
  )
    return "terms_unclear";

  const start = own.period_start;
  const end = own.period_end;
  if (
    !start ||
    !end ||
    start !== addDaysToDateStr(trialEnd, 1) ||
    !isFullPeriod(start, end, sub.interval) ||
    lines.some((l) => l.period_start !== start || l.period_end !== end) ||
    charge.charge_date < start
  )
    return "period_unclear";

  return {
    date: charge.charge_date,
    trialEnd,
    amountMinor: charge.amount,
    vatMinor: invoice.vat,
    currency: charge.currency,
    interval: sub.interval,
    planTier: resolveAluntaPlanTier(own.plan_uuid),
  };
}
