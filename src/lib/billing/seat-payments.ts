import {
  type AluntaInvoice,
  type AluntaSubscription,
  alunta,
} from "@/lib/alunta";

/**
 * Er en betalt periode faktisk betalt (#1683)? Alunta giver en opsagt plads en
 * slutdato, også når fornyelsens faktura stadig mangler betaling. Derfor læses
 * fakturaerne, før pladserne må bruges efter planen. Kun opslag.
 */

interface SeatLine {
  uuid?: string;
  subscription_uuid?: string | null;
  /** Første og sidste dag, linjen dækker, begge inklusive. */
  period_start?: string | null;
  period_end?: string | null;
  /** Ændring af antal midt i perioden. */
  is_proration?: boolean;
  /** Beløb uden moms i mindste enhed; negativt for rabat og kredit. */
  total?: number;
  /** På en kreditnota: linjen, der krediteres. */
  original_invoice_line_uuid?: string | null;
}

type SeatInvoice = AluntaInvoice & {
  is_cancelled?: boolean;
  outstanding?: number;
  invoice_lines?: SeatLine[];
};

const PER_PAGE = 100;
const MAX_PAGES = 10;

/**
 * Alle kundens fakturaer, eller null, når de ikke kan læses til ende. Kaster,
 * hvis Alunta fejler.
 */
export async function loadSeatInvoices(
  customerUuid: string | null | undefined,
): Promise<AluntaInvoice[] | null> {
  if (!customerUuid) return null;
  const all: AluntaInvoice[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, meta } = await alunta.invoices.list({
      customer_uuid: customerUuid,
      per_page: String(PER_PAGE),
      page: String(page),
    });
    all.push(...data);
    const done = meta ? page >= meta.last_page : data.length < PER_PAGE;
    if (done) return all;
  }
  return null;
}

/** Dagen i Danmark, fx "2027-09-02". */
export const danishDay = (date: Date) =>
  date.toLocaleDateString("sv-SE", { timeZone: "Europe/Copenhagen" });

export type SeatPayment =
  /**
   * Antal pladser, der er betalt for hele perioden. `reduced`: betaling for
   * pladser, der er lagt til undervejs, er givet tilbage.
   */
  | { state: "paid"; quantity: number; reduced: boolean }
  /** Betalingen kan ikke ses, eller en faktura mangler betaling. */
  | { state: "unclear" }
  /** Perioden er krediteret eller refunderet. */
  | { state: "refunded" };

const UNCLEAR: SeatPayment = { state: "unclear" };
const REFUNDED: SeatPayment = { state: "refunded" };

const DAY_MS = 86_400_000;

/** Antal dage, linjen dækker, eller null, når perioden ikke er oplyst. */
function daysOf(line: SeatLine): number | null {
  if (!line.period_start || !line.period_end) return null;
  const from = Date.parse(line.period_start.slice(0, 10));
  const to = Date.parse(line.period_end.slice(0, 10));
  return to >= from ? Math.round((to - from) / DAY_MS) + 1 : null;
}

/**
 * Dækker linjen et helt interval? En forkortet eller forlænget første periode
 * koster en del af prisen, så beløbet siger ikke, hvor mange pladser der er.
 * Nogle dages afvigelse skyldes måneder af forskellig længde.
 */
function isWholePeriod(line: SeatLine, months: number): boolean {
  const days = daysOf(line);
  if (!days || !line.period_start) return false;
  const start = new Date(line.period_start.slice(0, 10));
  const next = new Date(start);
  next.setUTCMonth(next.getUTCMonth() + months);
  const whole = (next.getTime() - start.getTime()) / DAY_MS;
  return Math.abs(days - whole) <= 3;
}

const sumOf = (lines: SeatLine[]) =>
  lines.reduce((sum, l) => sum + (l.total ?? 0), 0);

/**
 * Beløbet, periodens linjer ville have uden rabat, og prisen for en plads, der
 * er kommet til undervejs. Null, når rabatten ikke kan regnes sikkert fra.
 */
function withoutDiscount(
  seat: AluntaSubscription,
  period: SeatLine[],
  lastDay: string,
): { list: number; perAddedSeat: number } | null {
  const unitPrice = Number(seat.unit_price);
  const positive = sumOf(period.filter((l) => (l.total ?? 0) > 0));
  // Rabatten står på sin egen linje, eller der er ingen.
  if (!seat.discount || period.some((l) => (l.total ?? 0) < 0)) {
    return { list: positive, perAddedSeat: unitPrice };
  }
  const { type, value, end_date } = seat.discount as {
    type?: string;
    value?: number;
    end_date?: string | null;
  };
  const amount = Number(value);
  if (!(amount > 0)) return null;
  // Slutter rabatten undervejs, dækker den kun en del af perioden.
  if (end_date && end_date.slice(0, 10) <= lastDay) return null;
  if (type === "percent" && amount < 100) {
    const share = 1 - amount / 100;
    return { list: positive / share, perAddedSeat: unitPrice * share };
  }
  // Et fast beløb gives én gang pr. periode, uanset antallet.
  if (type === "fixed") {
    return { list: positive + amount, perAddedSeat: unitPrice };
  }
  return null;
}

/**
 * Hvor mange af pladserne er betalt? Antallet på abonnementet tæller også
 * pladser, der er kommet til midt i perioden og endnu ikke er betalt eller
 * faktureret. Alunta viser kun beløb på fakturaerne, så antallet regnes ud af
 * dem: periodens egen linje uden rabat delt med prisen pr. plads, plus betalte
 * reguleringer omregnet til en hel periode. Null, når det ikke går op, eller
 * perioden er forkortet: et gæt før opsigelsen kunne love flere pladser, end
 * slutfakturaen bagefter viser.
 */
function paidQuantity(
  seat: AluntaSubscription,
  period: SeatLine[],
  paidExtra: SeatLine[],
  lastDay: string,
): number | null {
  const quantity = Math.max(0, seat.quantity ?? 0);
  const unitPrice = Number(seat.unit_price);
  const prices = withoutDiscount(seat, period, lastDay);
  const main = period.find(
    (l) => (l.total ?? 0) > 0 && (l.period_end ?? "").slice(0, 10) >= lastDay,
  );
  if (!prices || !(unitPrice > 0) || !main) return null;
  if (!isWholePeriod(main, seat.interval)) return null;
  // `base_price` dækker de første `included_quantity` pladser.
  const exact =
    (prices.list - Number(seat.base_price ?? 0)) / unitPrice +
    Number(seat.included_quantity ?? 0);
  const inPeriod = Math.round(exact);
  if (!(inPeriod >= 1) || Math.abs(exact - inPeriod) >= 0.01) return null;
  if (inPeriod >= quantity) return quantity;

  const days = daysOf(main);
  let extra = 0;
  for (const line of paidExtra) {
    const covered = daysOf(line);
    if (!days || !covered) return null;
    extra += ((line.total ?? 0) * days) / covered;
  }
  const added = Math.floor(extra / prices.perAddedSeat + 0.05);
  return Math.min(quantity, inPeriod + added);
}

/**
 * Hvor mange af pladserne er betalt til og med `endsAt`? Der skal være en betalt
 * faktura for perioden, som dækker datoen, og ingen åben. Er perioden krediteret,
 * skal den være faktureret igen.
 * Reguleringer (ændret antal midt i perioden) faktureres for sig, ofte først ved
 * opsigelsen. De rører ikke det, der allerede er betalt, men pladser, der kun er
 * lagt til med en ubetalt regulering, tæller ikke med.
 */
export function seatPayment(
  seat: AluntaSubscription,
  endsAt: Date,
  invoices: readonly AluntaInvoice[],
  now: Date,
): SeatPayment {
  // En kreditnota for rester af reguleringer ses blandt fakturaerne.
  const settlement = seat.credit_settlement as
    | { method?: string; status?: string }
    | null
    | undefined;
  if (settlement && settlement.method !== "credit_note") {
    return settlement.status === "completed" ? REFUNDED : UNCLEAR;
  }
  // Slutdatoen er dagens udgang i Danmark, som kan være midnat bagefter.
  const lastDay = danishDay(new Date(endsAt.getTime() - 1000));
  const today = danishDay(now);
  const covers = (day: string, among: SeatLine[]) =>
    among.some((l) => !!l.period_end && l.period_end.slice(0, 10) >= day);

  // En annulleret faktura er aldrig opkrævet, fx en nulfaktura.
  const relevant = (invoices as readonly SeatInvoice[])
    .filter((invoice) => !invoice.is_cancelled)
    .map((invoice) => ({
      invoice,
      lines: (invoice.invoice_lines ?? []).filter(
        (l) => l.subscription_uuid === seat.uuid,
      ),
    }))
    .filter(({ lines }) => lines.length > 0);
  const prorations = new Set(
    relevant.flatMap(({ lines }) =>
      lines.flatMap((l) => (l.is_proration && l.uuid ? [l.uuid] : [])),
    ),
  );
  const isProration = (l: SeatLine) =>
    !!l.is_proration || prorations.has(l.original_invoice_line_uuid ?? "");

  let period: SeatLine[] | null = null;
  const paidExtra: SeatLine[] = [];
  let open = false;
  let rebilled = false;
  let reduced = false;
  /** Krediterede fakturaer for perioden og de kreditnotaer, der hører til. */
  const credited: SeatLine[] = [];
  const creditNotes: SeatLine[] = [];
  for (const { invoice, lines } of relevant) {
    const ofPeriod = lines.filter((l) => !isProration(l));
    const extra = lines.filter(
      (l) => isProration(l) && (l.total ?? 0) > 0 && covers(today, [l]),
    );
    if (invoice.status === "credited" || invoice.status === "creditnote") {
      // En kreditering af en periode, der er slut, rører ikke den nuværende.
      const over =
        ofPeriod.every((l) => l.period_end) && !covers(today, ofPeriod);
      if (!over) {
        (invoice.status === "credited" ? credited : creditNotes).push(
          ...ofPeriod,
        );
      }
      if (lines.some((l) => isProration(l) && covers(today, [l]))) {
        reduced = true;
      }
    } else if (
      (invoice.status === "paid" || invoice.status === "overpaid") &&
      !((invoice.outstanding ?? 0) > 0)
    ) {
      if (covers(lastDay, ofPeriod)) period = [...(period ?? []), ...ofPeriod];
      paidExtra.push(...extra);
    } else if (ofPeriod.length > 0) {
      open = true;
      if (covers(lastDay, ofPeriod)) rebilled = true;
    }
  }
  if (credited.length > 0 || creditNotes.length > 0) {
    // Er perioden faktureret igen, gælder den nye faktura.
    if (!period) return rebilled ? UNCLEAR : REFUNDED;
    const noted = Math.abs(sumOf(creditNotes));
    const back = noted - sumOf(credited);
    if (back >= sumOf(period) || (credited.length === 0 && noted === 0)) {
      return REFUNDED;
    }
    // En delvis kreditering siger ikke, hvor mange pladser den gælder.
    if (back > 0) return UNCLEAR;
  }
  if (open || !period) return UNCLEAR;
  const quantity = paidQuantity(seat, period, paidExtra, lastDay);
  return quantity === null ? UNCLEAR : { state: "paid", quantity, reduced };
}
