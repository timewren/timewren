import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  calculate48hWeeklyAverage,
  evaluateEntryCompliance,
  findDailyRestViolations,
  findWeeklyRestViolations,
  getComplianceStatus,
  placeUntimedEntries,
} from "../compliance";

const HOUR = 3_600_000;
const work = (start: string, hours: number) => ({
  startTime: new Date(start),
  endTime: new Date(Date.parse(start) + hours * HOUR),
});

// The rules follow the Danish day on every server (#1759).
describe.each(["UTC", "Europe/Copenhagen", "Asia/Tokyo"])(
  "rest and 48-hour rules on a server in %s",
  (zone) => {
    const before = process.env.TZ;
    beforeEach(() => {
      process.env.TZ = zone;
    });
    afterEach(() => {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    });

    it.each([
      // Work until 18:00 and again from 00:30, both Danish time
      {
        season: "summer",
        offset: "+02:00",
        day: "2026-07-01",
        next: "2026-07-02",
      },
      {
        season: "winter",
        offset: "+01:00",
        day: "2026-12-01",
        next: "2026-12-02",
      },
    ])(
      "warns about short rest before work at 00:30 in $season",
      ({ offset, day, next }) => {
        const evening = work(`${day}T10:00:00${offset}`, 8);
        const night = work(`${next}T00:30:00${offset}`, 6);

        expect(findDailyRestViolations([evening, night])).toMatchObject([
          { date: next, restHours: 6.5 },
        ]);
        const { findings } = evaluateEntryCompliance({
          settings: { rule48h: "off", dailyRest: "warn", weeklyRest: "off" },
          candidate: { date: next, hours: 6, ...night },
          entries: [{ date: day, hours: 8, ...evening }],
        });
        expect(findings).toMatchObject([{ rule: "daily_rest", date: next }]);
      },
    );

    it("counts hours without a time of day on their own date", () => {
      // Tuesday, and Monday in the week after
      const entries = [
        { date: "2026-07-07", hours: 40 },
        { date: "2026-07-13", hours: 40 },
      ];
      expect(
        getComplianceStatus({}, placeUntimedEntries(entries)).weeklyAverage,
      ).toMatchObject({ weeksInPeriod: 2, averageHoursPerWeek: 40 });
    });

    it("counts work from 00:30 on a Monday in the new week", () => {
      const sunday = work("2026-07-05T10:00:00+02:00", 5);
      const monday = work("2026-07-06T00:30:00+02:00", 5);
      expect(calculate48hWeeklyAverage([monday]).weeksInPeriod).toBe(1);
      expect(calculate48hWeeklyAverage([sunday, monday])).toMatchObject({
        weeksInPeriod: 2,
        averageHoursPerWeek: 5,
      });
    });

    it.each([
      // The clock changes on the Sunday, and the week ends at Danish midnight.
      {
        change: "forward",
        saturday: "2026-03-28T01:00:00+01:00",
        monday: "2026-03-23",
      },
      {
        change: "back",
        saturday: "2026-10-24T01:00:00+02:00",
        monday: "2026-10-19",
      },
    ])(
      "measures weekly rest when the clock goes $change",
      ({ change, saturday, monday }) => {
        // No break of 24 hours from Monday to Saturday, then rest until midnight
        const end = Date.parse(saturday);
        const days = [5, 4, 3, 2, 1, 0].map((n) => ({
          startTime: new Date(end - n * 24 * HOUR - 4 * HOUR),
          endTime: new Date(end - n * 24 * HOUR),
        }));
        // Rest from Saturday 01:00 to Sunday 00:00 is 23 hours. After work until
        // 00:30, Sunday has 22.5 or 24.5 hours left.
        const sunday = {
          startTime: new Date(end + 23 * HOUR),
          endTime: new Date(end + 23.5 * HOUR),
        };
        const violations = findWeeklyRestViolations([...days, sunday]);
        expect(violations).toEqual(
          change === "forward"
            ? [{ weekStart: monday, maxConsecutiveRestHours: 23 }]
            : [],
        );
      },
    );
  },
);
