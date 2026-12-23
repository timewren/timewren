import { round2 } from "@/lib/einvoice/model";
import { sumMoney } from "@/lib/format";
import {
  entryInvoiceLines,
  entryLineDescription,
} from "@/lib/invoicing/entry-lines";

/** A time entry as the exports load it (with its project). */
export interface ProviderEntry {
  id: string;
  date: Date;
  hours: string;
  billableRate: string | null;
  description: string | null;
  notes: string | null;
  prepaidPackageId: string | null;
  project?: { name: string } | null;
}

export interface ProviderInvoice<E extends ProviderEntry> {
  amount: string;
  notes: string | null;
  lines: {
    description: string;
    quantity: string;
    unitPrice: string;
    amount: string;
    timeEntryId: string | null;
    sortOrder: number;
  }[];
  timeEntries: E[];
}

export interface ProviderLine {
  description: string;
  quantity: number;
  unitPrice: number;
  /** "hours" only when the quantity really is a number of hours. */
  unit: "hours" | "parts";
  /** The line is time covered by a prepaid card (its own product). */
  prepaid: boolean;
}

export interface ProviderLineOptions<E extends ProviderEntry> {
  lineType: "per_entry" | "combined";
  /** The text of a time line; `hours` is the quantity on the invoice. */
  describeEntry: (entry: E, hours: number) => string;
  /** The text of the combined time line; the entries' texts by default. */
  describeCombined?: (hours: number) => string;
}

/** Two factors that give exactly `amount`, or one unit at the whole amount. */
function priced(
  quantity: number,
  unitPrice: number,
  amount: number,
  unit: "hours" | "parts",
) {
  return round2(quantity * unitPrice) === amount
    ? { quantity, unitPrice, unit }
    : { quantity: 1, unitPrice: amount, unit: "parts" as const };
}

/**
 * The lines an accounting system gets for an invoice. They come from the
 * invoice's own lines, which is what the PDF shows, so fixed lines, discounts
 * and edited hours or prices follow along and the sum is always the PDF's
 * subtotal. "Combined" merges the time lines; other lines stay separate.
 *
 * An invoice without lines is split into its time entries when they add up to
 * its amount, and is otherwise one line with the amount.
 */
export function providerInvoiceLines<E extends ProviderEntry>(
  invoice: ProviderInvoice<E>,
  options: ProviderLineOptions<E>,
): ProviderLine[] {
  const entries = new Map(invoice.timeEntries.map((e) => [e.id, e]));
  const oldestFirst = [...invoice.timeEntries].sort(
    (a, b) => a.date.getTime() - b.date.getTime(),
  );

  let source = [...invoice.lines].sort((a, b) => a.sortOrder - b.sortOrder);
  if (source.length === 0) {
    const amount = round2(Number(invoice.amount));
    source = entryInvoiceLines(oldestFirst);
    if (
      source.length === 0 ||
      sumMoney(source.map((line) => line.amount)) !== amount
    ) {
      return [
        {
          description:
            oldestFirst
              .map((e) => options.describeEntry(e, Number(e.hours)))
              .join("\n") ||
            invoice.notes ||
            "Konsulentarbejde",
          quantity: 1,
          unitPrice: amount,
          unit: "parts",
          prepaid: false,
        },
      ];
    }
  }

  const lines = source.map((line) => {
    const entry = line.timeEntryId ? entries.get(line.timeEntryId) : undefined;
    const quantity = Number(line.quantity);
    // A text the user has edited on the invoice is kept as it is.
    const description =
      entry && line.description === entryLineDescription(entry)
        ? options.describeEntry(entry, quantity)
        : line.description;
    return {
      isTime: !!line.timeEntryId,
      quantity,
      amount: round2(Number(line.amount)),
      unitPrice: Number(line.unitPrice),
      description,
      prepaid: !!entry?.prepaidPackageId,
    };
  });

  const result: ProviderLine[] = [];
  const time = lines.filter((line) => line.isTime);
  let combinedAdded = false;
  for (const line of lines) {
    if (options.lineType === "combined" && line.isTime) {
      if (combinedAdded) continue;
      combinedAdded = true;
      const hours = round2(time.reduce((sum, l) => sum + l.quantity, 0));
      const amount = sumMoney(time.map((l) => l.amount));
      result.push({
        description:
          options.describeCombined?.(hours) ??
          time.map((l) => l.description).join("\n"),
        ...priced(hours, hours ? round2(amount / hours) : 0, amount, "hours"),
        prepaid: false,
      });
      continue;
    }
    result.push({
      description: line.description,
      ...priced(
        line.quantity,
        line.unitPrice,
        line.amount,
        line.isTime ? "hours" : "parts",
      ),
      prepaid: line.prepaid,
    });
  }
  return result;
}

type LineText = Pick<ProviderLine, "description" | "quantity" | "unitPrice">;

/** A line of a booked invoice, with the product or account it was booked on. */
export interface BookedLine<T> extends LineText {
  place: T | null | undefined;
}

/**
 * The place each line of a credit note had on the booked invoice. An invoice
 * with one place decides for every line. With several, a line gets the place of
 * the booked lines with the same text, or among those with the same size. Null
 * when that does not leave exactly one place.
 */
export function creditedPlaces<T>(
  lines: LineText[],
  booked: BookedLine<T>[],
): (T | null)[] {
  const onlyPlace = (among: BookedLine<T>[]) => {
    const places = new Set(among.flatMap((line) => line.place ?? []));
    return places.size === 1 ? ([...places][0] as T) : null;
  };
  const text = (line: LineText) =>
    (line.description ?? "").replace(/\s+/g, " ").trim();
  // A credit note has the opposite sign on the price or the quantity.
  const size = (line: LineText) =>
    round2(Math.abs(line.quantity * line.unitPrice));

  const place = onlyPlace(booked);
  if (place !== null) return lines.map(() => place);
  return lines.map((line) => {
    const same = booked.filter((b) => text(b) === text(line));
    return (
      onlyPlace(same) ?? onlyPlace(same.filter((b) => size(b) === size(line)))
    );
  });
}

/**
 * Format decimal hours as readable Danish string: "1 t, 24 min, 30 sek"
 * Omits zero-value parts (e.g. "2 t" instead of "2 t, 0 min, 0 sek")
 */
function formatHoursReadable(hours: number): string {
  const totalSeconds = Math.round(hours * 3600);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;

  const parts: string[] = [];
  if (h > 0) parts.push(`${h} t`);
  if (m > 0) parts.push(`${m} min`);
  if (s > 0) parts.push(`${s} sek`);

  return parts.length > 0 ? parts.join(", ") : "0 min";
}

/** Fills the user's line template (Billy and Dinero). */
export function fillLineTemplate(
  template: string,
  entry: Pick<ProviderEntry, "date" | "description" | "notes" | "project">,
  hours: number,
  clientName: string,
): string {
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const values: Record<string, string> = {
    beskrivelse: entry.description || "",
    dato: entry.date.toLocaleDateString("da-DK", {
      timeZone: "Europe/Copenhagen",
    }),
    tidsforbrug: formatHoursReadable(hours),
    tid: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    projekt: entry.project?.name || "",
    klient: clientName,
    detaljer: entry.notes || "",
  };
  return template
    .replace(
      /\{\{(beskrivelse|dato|tidsforbrug|tid|projekt|klient|detaljer)\}\}/g,
      (_, key: string) => values[key],
    )
    .trim();
}
