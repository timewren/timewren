import type { JobTimesheetSnapshot } from "./timesheet-snapshot";

/**
 * Fakturagrundlaget for en kladde, som det står i databasen nu (låst i
 * kladdens transaktion). Kun poster, der kommer med på kladden.
 */
export interface InvoiceSourceItems {
  time: Array<{ id: string; date: string; description: string; hours: number }>;
  materials: Array<{
    id: string;
    date: string;
    description: string;
    quantity: number;
    unit: string | null;
  }>;
  mileage: Array<{
    id: string;
    date: string;
    km: number;
    route: string | null;
    purpose: string | null;
  }>;
}

/**
 * Kørselsteksten, kunden ser på timesedlen: fra/til-adresser, ellers turens
 * formål. Bruges både når sedlen udstedes, og når en kladde tjekker, om den
 * godkendte tekst stadig er den aktuelle.
 */
export function tripRoute(t: {
  fromAddress: string | null;
  toAddress: string | null;
  purpose: string | null;
}): string | null {
  return (
    [t.fromAddress, t.toAddress].filter(Boolean).join(" → ") ||
    t.purpose ||
    null
  );
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * Underskrevne timesedler, der hører til kladden: samme kunde som da sedlen
 * blev udstedt, mindst én af sedlens poster er på kladden, og hver af sedlens
 * poster, der er på kladden, har stadig præcis det indhold, kunden godkendte
 * (dato, beskrivelse, timer, antal og enhed, km, kørselstekst og formål). Er
 * et materiale rettet fra 2 til 20 stk., eller en turs formål eller rute
 * rettet efter underskriften, følger godkendelsen ikke med.
 */
export function sheetsCoveredBy<T extends { snapshot: unknown }>(
  sheets: T[],
  clientId: string,
  source: InvoiceSourceItems,
): T[] {
  const time = new Map(source.time.map((x) => [x.id, x]));
  const materials = new Map(source.materials.map((x) => [x.id, x]));
  const mileage = new Map(source.mileage.map((x) => [x.id, x]));

  return sheets.filter((sheet) => {
    const snapshot = sheet.snapshot as JobTimesheetSnapshot;
    if ((snapshot.clientId ?? null) !== clientId) return false;
    let covered = 0;
    for (const s of snapshot.time) {
      const cur = time.get(s.id);
      if (!cur) continue;
      if (
        cur.date !== s.date ||
        (cur.description ?? "") !== (s.description ?? "") ||
        !same(cur.hours, s.hours)
      ) {
        return false;
      }
      covered++;
    }
    for (const s of snapshot.materials) {
      const cur = materials.get(s.id);
      if (!cur) continue;
      if (
        cur.date !== s.date ||
        cur.description !== s.description ||
        (cur.unit ?? null) !== (s.unit ?? null) ||
        !same(cur.quantity, s.quantity)
      ) {
        return false;
      }
      covered++;
    }
    for (const s of snapshot.mileage) {
      const cur = mileage.get(s.id);
      if (!cur) continue;
      if (
        cur.date !== s.date ||
        !same(cur.km, s.km) ||
        (cur.route ?? null) !== (s.route ?? null) ||
        // Sedler fra før formålet blev gemt: ruten ovenfor dækker teksten
        (s.purpose !== undefined && (cur.purpose ?? null) !== s.purpose)
      ) {
        return false;
      }
      covered++;
    }
    return covered > 0;
  });
}
