import { describe, expect, it } from "vitest";
import { weekOverview } from "../weekly-overview";

const WEEK = [
  "2026-12-14",
  "2026-12-15",
  "2026-12-16",
  "2026-12-17",
  "2026-12-18",
  "2026-12-19",
  "2026-12-20",
];
// 37 t man-fre, onsdag fridag
const schedule = (date: string) => {
  const i = WEEK.indexOf(date);
  if (i >= 5) return 0;
  if (date === "2026-12-16") return 0;
  return 7.4;
};

describe("weekOverview", () => {
  it("fakturerbart, belægning mod normtiden og huller som ugevisningen", () => {
    const res = weekOverview(
      [
        { date: "2026-12-14", hours: 6, isBillable: true },
        { date: "2026-12-14", hours: 1.4, isBillable: false },
        { date: "2026-12-15", hours: 3, isBillable: null },
        // Fridag med tid: tæller som fakturerbart, men er intet hul
        { date: "2026-12-16", hours: 2, isBillable: true },
        // 7,2 t: inden for tolerancen på 15 min
        { date: "2026-12-17", hours: 7.2, isBillable: true },
        // Fredag tom
      ],
      WEEK,
      schedule,
    );
    expect(res).toEqual({
      billableHours: 18.2,
      expectedHours: 29.6,
      // 18,2 / 29,6 = 61,5 % → 61 (ikke 18,2 / 37 eller alle timer / normtid)
      utilizationPct: 61,
      // tirsdag 4,4 + fredag 7,4 (torsdag inden for tolerancen)
      missingHours: 11.8,
    });
  });

  it("uden normtid: ingen belægningsgrad og intet hul", () => {
    expect(
      weekOverview(
        [{ date: "2026-12-14", hours: 5, isBillable: true }],
        WEEK,
        () => 0,
      ),
    ).toEqual({
      billableHours: 5,
      expectedHours: 0,
      utilizationPct: null,
      missingHours: 0,
    });
  });
});
