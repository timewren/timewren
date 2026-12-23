/**
 * `time.getRecent({ realOnly: true })` styrer, hvor dag 2-linket
 * (`/dashboard?start=timer`) starter timeren. Eksempeldata må aldrig vinde,
 * heller ikke når en demopost er gemt efter den sidste rigtige post. Er den
 * eneste rigtige post faktureret, er der ingen brugbar post, og timeren
 * starter uden kunde.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, projects, timeEntries } from "@/lib/db/schema";
import { seedDemoData } from "@/lib/demo/seed-demo-data";
import { seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedMixed() {
  const acc = await seedAccount("solo");
  expect(await seedDemoData(db, { userId: acc.userId, orgId: acc.orgId })).toBe(
    true,
  );

  const [real] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Rigtig Kunde",
    } as never)
    .returning({ id: clients.id });
  const [realProject] = await db
    .insert(projects)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: real.id,
      name: "Rigtigt projekt",
    } as never)
    .returning({ id: projects.id });
  const yesterday = new Date(Date.now() - 24 * 3_600_000);
  const [realEntry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId: real.id,
      projectId: realProject.id,
      description: "Rigtigt arbejde",
      hours: "1",
      date: yesterday,
      createdAt: yesterday,
    } as never)
    .returning({ id: timeEntries.id });

  // Gemt efter den rigtige post på et demoprojekt, med source "timer" som
  // ældre klienter gjorde: kun koblingen til demokunden afslører den.
  const demo = await db
    .select({ id: projects.id, clientId: projects.clientId })
    .from(projects)
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .where(and(eq(projects.userId, acc.userId), eq(clients.isDemoData, true)))
    .limit(1);
  expect(demo).toHaveLength(1);
  await db.insert(timeEntries).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    clientId: demo[0].clientId,
    projectId: demo[0].id,
    description: "Demotimer",
    hours: "0.5",
    source: "timer",
    date: new Date(),
    createdAt: new Date(),
  } as never);

  return { acc, real, realProject, realEntry };
}

describe.skipIf(!enabled)("time.getRecent: realOnly til dag 2-linket", () => {
  it("vælger den rigtige post frem for en nyere demopost", async () => {
    const { acc, real, realProject } = await seedMixed();
    const api = webCaller(acc).time;

    // Uden filteret vinder demoposten (det var fejlen i linket).
    const [plain] = await api.getRecent({ limit: 1 });
    expect(plain.description).toBe("Demotimer");

    const [first] = await api.getRecent({ limit: 1, realOnly: true });
    expect(first).toMatchObject({
      clientId: real.id,
      projectId: realProject.id,
    });
  });

  it("giver ingen post, når den eneste rigtige post er faktureret", async () => {
    const { acc, realEntry } = await seedMixed();
    await db
      .update(timeEntries)
      .set({ isBilled: true })
      .where(eq(timeEntries.id, realEntry.id));

    const recent = await webCaller(acc).time.getRecent({
      limit: 1,
      realOnly: true,
    });
    expect(recent).toEqual([]);
  });
});
