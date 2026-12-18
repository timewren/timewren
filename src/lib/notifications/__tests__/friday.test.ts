import { expect, it } from "vitest";
import { fridayWeek, needsHours } from "../friday";
import { fridayPreference } from "../friday-preferences";

it("uses local Friday 14:00, including DST and fractional offsets", () => {
  expect(fridayWeek(new Date("2026-12-18T13:14Z"), null)).toBe("2026-12-14");
  expect(fridayWeek(new Date("2026-12-18T13:15Z"), null)).toBeNull();
  expect(fridayWeek(new Date("2026-07-03T12:00Z"), "Europe/Copenhagen")).toBe(
    "2026-06-29",
  );
  expect(
    fridayWeek(new Date("2026-12-18T13:00Z"), "America/New_York"),
  ).toBeNull();
  expect(fridayWeek(new Date("2026-12-18T19:00Z"), "America/New_York")).toBe(
    "2026-12-14",
  );
  expect(fridayWeek(new Date("2026-12-18T08:15Z"), "Asia/Kathmandu")).toBe(
    "2026-12-14",
  );
  expect(fridayWeek(new Date("2026-12-17T13:00Z"), null)).toBeNull();
});
it.each([true, false])(
  "honours explicit %s over the opposite inherited preference",
  async (setting) => {
    const db = {
      query: {
        orgNotificationSettings: { findFirst: async () => undefined },
        userNotificationPreferences: {
          findFirst: async () => ({
            preferences: { reminder: { push: !setting } },
          }),
        },
      },
    } as unknown as Parameters<typeof fridayPreference>[0];
    expect(await fridayPreference(db, "u", "org", null)).toBe(!setting);
    expect(await fridayPreference(db, "u", "org", setting)).toBe(setting);
  },
);
it("uses the schedule before weekly goals and otherwise checks missing workdays", () => {
  const user = {
    workSchedule: { "1": 4, "2": 3.5 },
    workingDays: ["1", "2"],
    weeklyHourGoal: "37",
  };
  const entries = [{ day: 1, hours: 7.5 }];
  expect(needsHours(user, entries)).toBe(false);
  expect(needsHours(user, [{ day: 1, hours: 7.49 }])).toBe(true);
  expect(needsHours({ ...user, workSchedule: null }, entries)).toBe(true);
  const fallback = { ...user, workSchedule: null, weeklyHourGoal: null };
  expect(needsHours(fallback, entries)).toBe(true);
  expect(needsHours(fallback, [...entries, { day: 2, hours: 0.1 }])).toBe(
    false,
  );
  expect(needsHours({ ...user, workSchedule: {} }, [])).toBe(false);
});
