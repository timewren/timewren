import { describe, expect, it } from "vitest";
import { copenhagenWallTime } from "@/lib/time/copenhagen";
import {
  type ComplianceRuleSettings,
  calculate48hWeeklyAverage,
  type DatedTimeEntry,
  evaluateEntryCompliance,
  findDailyRestViolations,
  getComplianceStatus,
  sumHoursByDay,
} from "../compliance";

// Mandag 7/12-2026 til søndag 13/12-2026
const day = (n: number) => `2026-12-${String(6 + n).padStart(2, "0")}`;
const WEEK = [1, 2, 3, 4, 5, 6, 7].map(day);

/** `at(1, 15, 23)`: dag 1 kl. 15-23; timer over 24 er næste døgn. */
function at(n: number, from: number, to: number): DatedTimeEntry {
  const time = (h: number) =>
    copenhagenWallTime(
      2026,
      12,
      6 + n,
      Math.floor(h),
      Math.round((h % 1) * 60),
    );
  return {
    date: day(n),
    hours: to - from,
    startTime: time(from),
    endTime: time(to),
  };
}

const block: ComplianceRuleSettings = {
  rule48h: "block",
  dailyRest: "block",
  weeklyRest: "block",
};

/** Som routeren giver oversigten poster uden klokkeslæt. */
function overview(entries: DatedTimeEntry[], absenceDates: string[] = []) {
  return getComplianceStatus(
    {},
    entries.map((e) =>
      e.startTime
        ? e
        : { ...e, startTime: new Date(`${e.date}T00:00:00`), endTime: null },
    ),
    { absenceDates, dayTotals: sumHoursByDay(entries) },
  );
}

const submit = (entries: DatedTimeEntry[], absenceDates: string[] = []) =>
  evaluateEntryCompliance({
    settings: block,
    weekStart: WEEK[0],
    entries,
    absenceDates,
  });

const rests = (entries: DatedTimeEntry[]) =>
  findDailyRestViolations(entries).map((v) => [v.restHours, v.date]);

describe("11 timers hvile i døgnet", () => {
  it("en almindelig dag med pause er ikke et brud på gem, indsend eller i oversigten", () => {
    const week = [1, 2, 3, 4, 5].flatMap((n) => [
      at(n, 8, 12),
      at(n, 12.5, 16),
    ]);
    expect(submit(week).findings).toEqual([]);
    expect(overview(week).overallStatus).toBe("ok");

    const [morning, afternoon] = week;
    const saved = evaluateEntryCompliance({
      settings: block,
      entries: [morning],
      candidate: { ...afternoon, hours: 3.5 },
    });
    expect(saved).toMatchObject({ allowed: true, findings: [] });
  });

  it("sen vagt fulgt af tidlig vagt er et brud med den faktiske hvile", () => {
    expect(rests([at(1, 15, 23), at(2, 7, 15)])).toEqual([[8, day(2)]]);
  });

  it("korte poster omkring natten skjuler ikke bruddet", () => {
    expect(
      rests([at(1, 15, 18), at(1, 18.5, 23), at(2, 7, 7.5), at(2, 8, 15)]),
    ).toEqual([[8, day(2)]]);
    expect(rests([at(1, 15, 23), at(2, 7, 8), at(3, 8, 16)])).toEqual([
      [8, day(2)],
    ]);
  });

  it("præcis 11 timers hvile er ikke et brud, 10,5 er", () => {
    expect(rests([at(1, 8, 12), at(1, 13, 20), at(2, 7, 15)])).toEqual([]);
    expect(rests([at(1, 8, 12), at(1, 13, 20.5), at(2, 7, 15)])).toEqual([
      [10.5, day(2)],
    ]);
  });

  it("nattevagter med pause følger vagten, ikke kalenderdagen", () => {
    const nights = [1, 2, 3, 4].flatMap((n) => [
      at(n, 23, 27),
      at(n, 27.5, 31),
    ]);
    expect(rests(nights)).toEqual([]);
  });

  it("et tilkald om natten giver ét fund med den længste hvile", () => {
    expect(rests([at(1, 8, 16), at(2, 2, 3), at(2, 8, 16)])).toEqual([
      [10, day(2)],
    ]);
  });

  it("en delt dag, hvor hvilen begynder for sent, måles til døgnets slutning", () => {
    const split = [at(1, 8, 16), at(1, 20, 22), at(4, 9, 15)];
    expect(findDailyRestViolations(split)).toMatchObject([
      { date: day(1), restHours: 10, lateRest: true },
    ]);
    expect(submit(split).blocked).toEqual([
      "11 timers hvile: kun 10,0 t sammenhængende hvile i arbejdsdøgnet 7/12 (krav 11 t)",
    ]);
  });

  it("sammenstødende poster hen over midnat er ét langt arbejde uden plads til hvile", () => {
    const late = at(1, 16, 24);
    const early = at(2, 0, 6);
    expect(findDailyRestViolations([late, early])).toMatchObject([
      { date: day(1), restHours: 10, lateRest: true },
    ]);
    expect(overview([late, early]).overallStatus).toBe("violation");
    expect(submit([late, early]).allowed).toBe(false);
    // Også når den sidste del gemmes for sig, dagen efter arbejdets start
    for (const [saved, candidate] of [
      [late, early],
      [early, late],
    ]) {
      expect(
        evaluateEntryCompliance({
          settings: block,
          entries: [saved],
          candidate: { ...candidate, hours: candidate.hours ?? 0 },
        }).findings,
      ).toMatchObject([{ rule: "daily_rest", date: day(1), value: 10 }]);
    }
  });

  it("en vagt hen over midnat med plads til 11 timers hvile er ikke et brud", () => {
    expect(rests([at(1, 17, 24), at(2, 0, 6)])).toEqual([]);
  });

  it("en ny post efter det lange arbejde får ikke bruddet på sig", () => {
    const saved = evaluateEntryCompliance({
      settings: block,
      entries: [at(1, 16, 24), at(2, 0, 6)],
      candidate: { ...at(2, 18, 20), hours: 2 },
    });
    expect(saved.findings).toEqual([]);
  });

  it("overlappende poster er ikke hvile", () => {
    expect(rests([at(1, 8, 16), at(1, 9, 10), at(2, 8, 16)])).toEqual([]);
  });

  it("hver kort nat i en række melder sit eget brud", () => {
    expect(
      rests([at(1, 15, 23), at(2, 7, 15), at(2, 23, 31), at(4, 8, 16)]),
    ).toEqual([
      [8, day(2)],
      // Kun ét fund pr. dato: pausen 15-23 på dag 2 er også 8 t
    ]);
    expect(
      rests([at(1, 14, 22), at(2, 6, 14), at(3, 0, 8), at(5, 8, 16)]),
    ).toEqual([
      [8, day(2)],
      [10, day(3)],
    ]);
  });
});

describe("ugentligt fridøgn uden klokkeslæt", () => {
  const sevenDays = WEEK.map((date) => ({ date, hours: 5 }));

  it("7 dage med timer er et brud i oversigten som ved indsend", () => {
    expect(submit(sevenDays).findings).toMatchObject([
      { rule: "weekly_rest", severity: "violation", date: WEEK[0] },
    ]);
    expect(overview(sevenDays)).toMatchObject({
      overallStatus: "violation",
      weeklyRestViolations: [{ weekStart: WEEK[0] }],
    });
  });

  it("også når nogle af dagene har klokkeslæt", () => {
    const mixed = [at(1, 8, 12), ...sevenDays.slice(1)];
    expect(submit(mixed).findings).toHaveLength(1);
    expect(overview(mixed).weeklyRestViolations).toHaveLength(1);
  });

  it("ingen brud med en godkendt fraværsdag eller kun 6 dage", () => {
    expect(submit(sevenDays, [WEEK[3]]).findings).toEqual([]);
    expect(overview(sevenDays, [WEEK[3]]).weeklyRestViolations).toEqual([]);
    expect(overview(sevenDays.slice(1)).weeklyRestViolations).toEqual([]);
  });
});

it("48 timer i gennemsnit er tilladt, mere er et brud", () => {
  const sixDays = (hours: number) =>
    WEEK.slice(0, 6).map((date) => ({
      hours,
      startTime: new Date(`${date}T08:00:00`),
    }));
  expect(calculate48hWeeklyAverage(sixDays(8)).status).toBe("warning");
  expect(calculate48hWeeklyAverage(sixDays(8.1)).status).toBe("violation");
});
