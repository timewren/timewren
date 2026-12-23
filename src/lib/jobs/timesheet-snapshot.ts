/**
 * Det fastfrosne indhold af en timeseddel (job_timesheets.snapshot). Kunden
 * skriver under på præcis disse linjer; senere ændringer af tidsposter,
 * materialer eller kørsel ændrer ikke en udstedt timeseddel.
 *
 * Kun tal, datoer og håndværkerens egne beskrivelser: ingen kundedata ud over
 * sagens navn og adresse, som kunden selv ser på stedet.
 */
export interface JobTimesheetSnapshot {
  version: 1;
  projectName: string;
  /**
   * Sagens kunde, da sedlen blev udstedt. Godkendelsen følger kun med på en
   * faktura til samme kunde (jobs.invoicing.createDraft).
   */
  clientId?: string | null;
  clientName: string | null;
  siteAddress: string | null;
  companyName: string | null;
  time: Array<{
    id: string;
    date: string;
    description: string;
    hours: number;
    employee: string | null;
  }>;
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
    /** Turens formål (fakturalinjens tekst); mangler på ældre sedler. */
    purpose?: string | null;
  }>;
  totals: {
    hours: number;
    materialLines: number;
    km: number;
  };
}

/**
 * Snapshottet, som det vises via underskriftslinket: uden turenes formål.
 * Kunden ser kørselsteksten (rute, ellers formål); formålet kan være en intern
 * bemærkning og bruges kun til kladdens sammenligning (sheetsCoveredBy).
 */
export function publicTimesheetSnapshot(
  snapshot: JobTimesheetSnapshot,
): JobTimesheetSnapshot {
  return {
    ...snapshot,
    mileage: snapshot.mileage.map(({ purpose: _purpose, ...trip }) => trip),
  };
}
