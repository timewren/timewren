import { describe, expect, it } from "vitest";
import { type InvoiceSourceItems, sheetsCoveredBy } from "./timesheet-coverage";
import type { JobTimesheetSnapshot } from "./timesheet-snapshot";

const CLIENT = "client-a";

/** En tur uden adresser: kunden underskriver formålet som kørselstekst. */
const TRIP: InvoiceSourceItems["mileage"][number] = {
  id: "k1",
  date: "2026-12-01",
  km: 12.5,
  route: "Levering",
  purpose: "Levering",
};

function sheet(
  id: string,
  over: Partial<JobTimesheetSnapshot> = {},
): { id: string; snapshot: JobTimesheetSnapshot } {
  return {
    id,
    snapshot: {
      version: 1,
      projectName: "Sag",
      clientId: CLIENT,
      clientName: null,
      siteAddress: null,
      companyName: null,
      time: [
        {
          id: "t1",
          date: "2026-12-01",
          description: "Opsætning",
          hours: 2.5,
          employee: null,
        },
      ],
      materials: [
        {
          id: "m1",
          date: "2026-12-01",
          description: "Gips",
          quantity: 2,
          unit: "stk",
        },
      ],
      mileage: [
        {
          id: "k1",
          date: "2026-12-01",
          km: 12.5,
          route: "Levering",
          purpose: "Levering",
        },
      ],
      totals: { hours: 2.5, materialLines: 1, km: 12.5 },
      ...over,
    },
  };
}

function source(over: Partial<InvoiceSourceItems> = {}): InvoiceSourceItems {
  return {
    time: [
      { id: "t1", date: "2026-12-01", description: "Opsætning", hours: 2.5 },
    ],
    materials: [
      {
        id: "m1",
        date: "2026-12-01",
        description: "Gips",
        quantity: 2,
        unit: "stk",
      },
    ],
    mileage: [TRIP],
    ...over,
  };
}

describe("kundens godkendelse følger kun det godkendte indhold", () => {
  it("uændret indhold: sedlen følger med", () => {
    expect(sheetsCoveredBy([sheet("s1")], CLIENT, source())).toHaveLength(1);
  });

  it("materialet rettet fra 2 til 20 med samme id: sedlen følger ikke med", () => {
    const changed = source({
      materials: [
        {
          id: "m1",
          date: "2026-12-01",
          description: "Gips",
          quantity: 20,
          unit: "stk",
        },
      ],
    });
    expect(sheetsCoveredBy([sheet("s1")], CLIENT, changed)).toHaveLength(0);
  });

  it("turens formål rettet fra Levering til Anden opgave (samme id, dato og km): sedlen følger ikke med", () => {
    const changed = source({
      mileage: [{ ...TRIP, route: "Anden opgave", purpose: "Anden opgave" }],
    });
    expect(sheetsCoveredBy([sheet("s1")], CLIENT, changed)).toHaveLength(0);
  });

  it("rute tilføjet eller ændret efter underskriften: sedlen følger ikke med", () => {
    const withRoute = source({
      mileage: [{ ...TRIP, route: "Værksted → Kunde" }],
    });
    expect(sheetsCoveredBy([sheet("s1")], CLIENT, withRoute)).toHaveLength(0);
    // Formålet ændret, mens adresserne er uændrede: fakturateksten ændres
    const signedWithRoute = sheet("s1", {
      mileage: [{ ...TRIP, route: "Værksted → Kunde" }],
    });
    const purposeOnly = source({
      mileage: [{ ...TRIP, route: "Værksted → Kunde", purpose: "Andet" }],
    });
    expect(
      sheetsCoveredBy([signedWithRoute], CLIENT, purposeOnly),
    ).toHaveLength(0);
  });

  it("ældre seddel uden gemt formål: ruten afgør stadig", () => {
    const old = sheet("s1", {
      mileage: [{ id: "k1", date: "2026-12-01", km: 12.5, route: "Levering" }],
    });
    expect(sheetsCoveredBy([old], CLIENT, source())).toHaveLength(1);
    const changed = source({
      mileage: [{ ...TRIP, route: "Anden opgave", purpose: "Anden opgave" }],
    });
    expect(sheetsCoveredBy([old], CLIENT, changed)).toHaveLength(0);
  });

  it("ændrede timer, km, dato, beskrivelse eller enhed afviser også", () => {
    const variants: Partial<InvoiceSourceItems>[] = [
      {
        time: [
          { id: "t1", date: "2026-12-01", description: "Opsætning", hours: 3 },
        ],
      },
      { mileage: [{ ...TRIP, km: 125 }] },
      {
        time: [
          {
            id: "t1",
            date: "2026-12-02",
            description: "Opsætning",
            hours: 2.5,
          },
        ],
      },
      {
        time: [
          { id: "t1", date: "2026-12-01", description: "Andet", hours: 2.5 },
        ],
      },
      {
        materials: [
          {
            id: "m1",
            date: "2026-12-01",
            description: "Gips",
            quantity: 2,
            unit: "m2",
          },
        ],
      },
    ];
    for (const v of variants) {
      expect(sheetsCoveredBy([sheet("s1")], CLIENT, source(v))).toHaveLength(0);
    }
  });

  it("poster, der ikke er på kladden, afgør ikke noget; ingen fælles poster = ingen godkendelse", () => {
    const onlyTime = source({ materials: [], mileage: [] });
    expect(sheetsCoveredBy([sheet("s1")], CLIENT, onlyTime)).toHaveLength(1);
    expect(
      sheetsCoveredBy([sheet("s1")], CLIENT, {
        time: [],
        materials: [],
        mileage: [],
      }),
    ).toHaveLength(0);
  });

  it("en seddel udstedt til en anden kunde følger ikke med", () => {
    expect(
      sheetsCoveredBy(
        [sheet("s1", { clientId: "client-b" })],
        CLIENT,
        source(),
      ),
    ).toHaveLength(0);
  });
});
