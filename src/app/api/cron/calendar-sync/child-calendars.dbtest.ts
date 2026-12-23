/**
 * Underkalendere deler login med forælderen og synkes sammen med den, så
 * hver bruger får én synk og én push-kanal, og kun kanaler tæt på udløb
 * fornyes.
 */

import { eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

const google = vi.hoisted(() => ({
  syncCalendarEvents: vi.fn(async (_userId: string) => ({
    success: true,
    synced: 0,
    updated: 0,
  })),
  registerWebhookChannel: vi.fn(async (_userId: string) => ({
    success: true,
  })),
}));
vi.mock("@/lib/integrations/google-calendar", () => google);
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging:
    (_name: string, handler: (request: Request) => Promise<unknown>) =>
    (request: Request) =>
      handler(request),
}));

import { GET as renew } from "@/app/api/cron/calendar-webhook-renew/route";
import { db } from "@/lib/db";
import { calendarConnections } from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { GET as sync } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";
const request = () => new Request("http://localhost/api/cron") as never;
const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function seedCalendars(children: number, webhookExpiry: Date | null) {
  const acc = await seedAccount();
  const values = {
    userId: acc.userId,
    provider: "google",
    accessToken: "x",
    syncEnabled: true,
  };
  const [parent] = await db
    .insert(calendarConnections)
    .values({ ...values, calendarId: "primary", webhookExpiry } as never)
    .returning();
  for (let i = 0; i < children; i++) {
    await db.insert(calendarConnections).values({
      ...values,
      calendarId: `child-${i}`,
      parentConnectionId: parent.id,
    } as never);
  }
  return acc.userId;
}

describe.skipIf(!enabled)("Google-kalendere med underkalendere", () => {
  const seeded: string[] = [];
  afterEach(async () => {
    await db
      .update(calendarConnections)
      .set({ syncEnabled: false })
      .where(inArray(calendarConnections.userId, seeded));
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("en bruger med tre kalendere får én synk", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = await seedCalendars(2, days(6));
    seeded.push(user);
    await sync(request());
    expect(
      google.syncCalendarEvents.mock.calls.filter(([id]) => id === user),
    ).toHaveLength(1);
  });

  it("kun kanaler tæt på udløb fornyes, og kun én gang pr. bruger", async () => {
    const fresh = await seedCalendars(2, days(6));
    const soon = await seedCalendars(2, days(1));
    const never = await seedCalendars(0, null);
    seeded.push(fresh, soon, never);
    await renew(request());
    const renewed = google.registerWebhookChannel.mock.calls
      .map(([id]) => id)
      .filter((id) => seeded.includes(id));
    expect(renewed.sort()).toEqual([soon, never].sort());
    expect(
      await db.$count(
        calendarConnections,
        eq(calendarConnections.userId, soon),
      ),
    ).toBe(3);
  });
});
