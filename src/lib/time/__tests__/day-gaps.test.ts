import { describe, expect, it } from "vitest";
import { dayGaps, totalMissingHours } from "../day-gaps";

const week = [
  { date: "2026-12-14", expectedHours: 7.4, loggedHours: 7.4 },
  { date: "2026-12-15", expectedHours: 7.4, loggedHours: 0 },
  { date: "2026-12-16", expectedHours: 7.4, loggedHours: 3.5 },
  { date: "2026-12-17", expectedHours: 7.4, loggedHours: 7.2 },
  { date: "2026-12-18", expectedHours: 7.4, loggedHours: 0 },
  { date: "2026-12-19", expectedHours: 0, loggedHours: 0 },
  { date: "2026-12-20", expectedHours: 0, loggedHours: 1 },
];

describe("dayGaps", () => {
  it("finder tomme og korte arbejdsdage, men ikke fremtiden eller weekenden", () => {
    const gaps = dayGaps(week, "2026-12-17");
    expect(gaps.map((g) => g.state)).toEqual([
      "done",
      "empty",
      "short",
      "done", // 7,2 af 7,4 er inden for tolerancen
      "future",
      "off",
      "off",
    ]);
    expect(gaps[1].missingHours).toBe(7.4);
    expect(gaps[2].missingHours).toBe(3.9);
    expect(gaps[4].missingHours).toBe(0);
    expect(totalMissingHours(gaps)).toBe(11.3);
  });

  it("i dag tæller med, så man kan se hvad der mangler inden fyraften", () => {
    const gaps = dayGaps(week, "2026-12-18");
    expect(gaps[4].state).toBe("empty");
    expect(totalMissingHours(gaps)).toBe(18.7);
  });

  it("mere end normtiden er ikke et hul", () => {
    const [g] = dayGaps(
      [{ date: "2026-12-14", expectedHours: 7.4, loggedHours: 9 }],
      "2026-12-20",
    );
    expect(g).toMatchObject({ state: "done", missingHours: 0 });
  });
});
