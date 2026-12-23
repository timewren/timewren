import { describe, expect, it } from "vitest";
import {
  type JobTimesheetSnapshot,
  publicTimesheetSnapshot,
} from "./timesheet-snapshot";

const SNAPSHOT: JobTimesheetSnapshot = {
  version: 1,
  projectName: "Sag",
  clientId: "client-a",
  clientName: null,
  siteAddress: null,
  companyName: null,
  time: [],
  materials: [],
  mileage: [
    {
      id: "k1",
      date: "2026-12-01",
      km: 12,
      route: "Værkstedet → Vestergade 12",
      purpose: "Intern note: kunden betaler ikke kørsel",
    },
  ],
  totals: { hours: 0, materialLines: 0, km: 12 },
};

describe("publicTimesheetSnapshot", () => {
  it("udelader turens formål, men beholder ruten kunden ser", () => {
    const shown = publicTimesheetSnapshot(SNAPSHOT);
    expect(shown.mileage[0]).toEqual({
      id: "k1",
      date: "2026-12-01",
      km: 12,
      route: "Værkstedet → Vestergade 12",
    });
    expect(JSON.stringify(shown)).not.toContain("Intern note");
    // Det gemte snapshot (til kladdens sammenligning) er uændret
    expect(SNAPSHOT.mileage[0].purpose).toContain("Intern note");
  });
});
