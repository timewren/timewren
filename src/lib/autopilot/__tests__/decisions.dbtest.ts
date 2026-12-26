/**
 * Beslutninger pr. organisation (#1406) mod rigtig Postgres: afvis, hent
 * forslag i begge organisationer, og gendan.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { members, timeSuggestionDecisions } from "@/lib/db/schema";
import { autopilotRouter } from "@/lib/trpc/routers/autopilot";
import { seedAccount } from "../../trpc/routers/ext/__tests__/fixture";
import { activityKey, mergeActivity } from "../score";
import { suggestDay } from "../suggest-day";

const enabled = process.env.TT_DB_TESTS === "1";

const DATE = "2026-11-26";
const NOW = new Date("2026-11-26T20:00:00Z");

function block(label: string) {
  return {
    source: "browser" as const,
    label,
    start: new Date("2026-11-26T08:00:00Z"),
    end: new Date("2026-11-26T09:00:00Z"),
  };
}

const keyOf = (label: string) => activityKey(mergeActivity([block(label)])[0]);

function caller(userId: string, orgId: string) {
  return autopilotRouter.createCaller({
    session: {
      user: { id: userId },
      activeOrganizationId: orgId,
    } as Session & { activeOrganizationId: string },
    db,
    headers: null,
    orgOverride: orgId,
  });
}

async function visible(userId: string, orgId: string, label: string) {
  const { suggestions } = await suggestDay(db, {
    userId,
    orgId,
    date: DATE,
    now: NOW,
    activity: [block(label)],
  });
  return suggestions.some((s) => s.key === keyOf(label));
}

/** Én bruger og to organisationer */
async function twoOrgs() {
  const a = await seedAccount();
  const b = await seedAccount();
  await db.insert(members).values({
    id: `dev-two-${b.orgId}`,
    organizationId: b.orgId,
    userId: a.userId,
    role: "owner",
  } as never);
  return { userId: a.userId, orgA: a.orgId, orgB: b.orgId };
}

describe.skipIf(!enabled)("autopilot-beslutninger pr. organisation", () => {
  it("en afvisning skjuler kun forslaget i sin egen organisation", async () => {
    const { userId, orgA, orgB } = await twoOrgs();
    const dismiss = (org: string) =>
      caller(userId, org).recordDecision({
        sourceKey: keyOf("github.com"),
        decision: "dismissed",
      });

    await dismiss(orgA);
    expect(await visible(userId, orgA, "github.com")).toBe(false);
    expect(await visible(userId, orgB, "github.com")).toBe(true);

    await dismiss(orgB);
    expect(await visible(userId, orgA, "github.com")).toBe(false);
    expect(await visible(userId, orgB, "github.com")).toBe(false);

    // Gendan i A: kun A's afvisning slettes
    await caller(userId, orgA).restoreDismissed({
      sourceKey: keyOf("github.com"),
    });
    expect(await visible(userId, orgA, "github.com")).toBe(true);
    expect(await visible(userId, orgB, "github.com")).toBe(false);
  });

  it("gendan sletter gamle rå rækker i egen eller ingen organisation, ikke i andres", async () => {
    const { userId, orgA, orgB } = await twoOrgs();
    const rows = [
      { label: "own.example", organizationId: orgA },
      { label: "none.example", organizationId: null },
      { label: "other.example", organizationId: orgB },
    ];
    await db.insert(timeSuggestionDecisions).values(
      rows.map((r) => ({
        userId,
        organizationId: r.organizationId,
        sourceKey: keyOf(r.label),
        decision: "dismissed",
      })),
    );

    for (const r of rows) {
      await caller(userId, orgA).restoreDismissed({
        sourceKey: keyOf(r.label),
      });
    }

    const left = await db.query.timeSuggestionDecisions.findMany({
      where: and(eq(timeSuggestionDecisions.userId, userId)),
      columns: { sourceKey: true },
    });
    expect(left.map((r) => r.sourceKey)).toEqual([keyOf("other.example")]);
  });
});
