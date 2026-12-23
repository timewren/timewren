/**
 * trackEventOnce: højst én række pr. bruger og event, også ved genforsøg.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { productEvents } from "@/lib/db/schema";
import { trackEventOnce } from "@/lib/telemetry/track";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("trackEventOnce", () => {
  it("skriver eventen én gang med metadata og ingen persondata", async () => {
    const acc = await seedAccount();
    const rows = () =>
      db
        .select({ metadata: productEvents.metadata })
        .from(productEvents)
        .where(
          and(
            eq(productEvents.userId, acc.userId),
            eq(productEvents.event, "signup.email_verified"),
          ),
        );
    trackEventOnce({
      userId: acc.userId,
      event: "signup.email_verified",
      metadata: { minutesSinceSignup: 7 },
    });
    for (let i = 0; i < 50 && (await rows()).length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    trackEventOnce({
      userId: acc.userId,
      event: "signup.email_verified",
      metadata: { minutesSinceSignup: 99 },
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(await rows()).toEqual([{ metadata: { minutesSinceSignup: 7 } }]);
  });

  it("skriver kun én række ved samtidige kald (to faner)", async () => {
    const acc = await seedAccount();
    const count = async () =>
      (
        await db
          .select({ id: productEvents.id })
          .from(productEvents)
          .where(
            and(
              eq(productEvents.userId, acc.userId),
              eq(productEvents.event, "onboarding.skipped"),
            ),
          )
      ).length;
    // Ingen ventetid mellem kaldene: de kører samtidigt mod databasen
    for (let i = 0; i < 8; i++) {
      trackEventOnce({
        userId: acc.userId,
        event: "onboarding.skipped",
        metadata: { surface: "welcome" },
      });
    }
    for (let i = 0; i < 50 && (await count()) === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 600));
    expect(await count()).toBe(1);
  });

  it("gemmer SQL NULL uden metadata", async () => {
    const acc = await seedAccount();
    trackEventOnce({ userId: acc.userId, event: "checklist.dismissed" });
    await new Promise((r) => setTimeout(r, 400));
    const [row] = await db
      .select({ metadata: productEvents.metadata })
      .from(productEvents)
      .where(eq(productEvents.userId, acc.userId));
    expect(row.metadata).toBeNull();
  });
});
