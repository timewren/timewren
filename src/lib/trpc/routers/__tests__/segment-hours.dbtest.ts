/**
 * Changing or deleting segments never leaves an entry with 0 hours. Some
 * databases refuse that (check_positive_hours in docs/legacy-migrations), and
 * a new test database does not, so the stored hours are checked here.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { timeEntries, timeEntrySegments } from "@/lib/db/schema";
import { seedAccount, webCaller } from "../ext/__tests__/fixture";
import { seedEntry } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const at = (time: string) => new Date(`2026-03-10T${time}Z`);

async function seedSegment(
  timeEntryId: string,
  startTime: Date,
  endTime: Date,
  durationMinutes: number,
) {
  const [row] = await db
    .insert(timeEntrySegments)
    .values({ timeEntryId, startTime, endTime, durationMinutes })
    .returning();
  return row;
}

const storedHours = async (id: string) =>
  (await db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) }))
    ?.hours;

describe.skipIf(!enabled)("hours after a segment change", () => {
  it("a segment shortened to a few seconds gives 0.01 hours", async () => {
    const account = await seedAccount();
    const entry = await seedEntry(account);
    const segment = await seedSegment(
      entry.id,
      at("08:00:00"),
      at("09:00:00"),
      60,
    );
    await webCaller(account).time.updateSegment({
      id: segment.id,
      endTime: at("08:00:10").toISOString(),
    });
    expect(await storedHours(entry.id)).toBe("0.01");
  });

  it("deleting all but a segment of a few seconds gives 0.01 hours", async () => {
    const account = await seedAccount();
    const entry = await seedEntry(account);
    const long = await seedSegment(
      entry.id,
      at("08:00:00"),
      at("09:00:00"),
      60,
    );
    await seedSegment(entry.id, at("10:00:00"), at("10:00:10"), 0);
    await webCaller(account).time.deleteSegment({ id: long.id });
    expect(await storedHours(entry.id)).toBe("0.01");
  });
});
