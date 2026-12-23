/**
 * Tjeklisten på Hjem: fakta fra databasen og målingen af gjorte trin.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  desktopDevices,
  onboardingProgress,
  productEvents,
  users,
} from "@/lib/db/schema";
import { seedDemoData } from "@/lib/demo/seed-demo-data";
import {
  loadChecklistFacts,
  recordChecklistSteps,
} from "@/lib/onboarding/checklist-facts";
import {
  deviceCaller,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function addClient(
  userId: string,
  orgId: string,
  values: Partial<typeof clients.$inferInsert> = {},
) {
  const [row] = await db
    .insert(clients)
    .values({ userId, organizationId: orgId, name: "Kunde", ...values })
    .returning({ id: clients.id });
  return row.id;
}

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
  for (let i = 0; i < 50; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  return read();
}

describe.skipIf(!enabled)("tjeklistens fakta", () => {
  it("kræver en rigtig kunde med timepris og linker til kunden uden", async () => {
    const acc = await seedAccount();
    expect(await loadChecklistFacts(db, acc.userId, acc.orgId)).toEqual({
      hasClientWithRate: false,
      clientWithoutRateId: null,
      hasDevice: false,
    });

    // Eksempelkunden og arkiverede kunder tæller ikke
    await addClient(acc.userId, acc.orgId, {
      isDemoData: true,
      defaultHourlyRate: "900",
    });
    await addClient(acc.userId, acc.orgId, {
      isArchived: true,
      defaultHourlyRate: "900",
    });
    const plain = await addClient(acc.userId, acc.orgId);
    expect(await loadChecklistFacts(db, acc.userId, acc.orgId)).toMatchObject({
      hasClientWithRate: false,
      clientWithoutRateId: plain,
    });

    await db
      .update(clients)
      .set({ defaultHourlyRate: "850" })
      .where(eq(clients.id, plain));
    expect(await loadChecklistFacts(db, acc.userId, acc.orgId)).toMatchObject({
      hasClientWithRate: true,
      clientWithoutRateId: null,
    });
  });

  it("lader en global timepris gælde for kunder uden egen pris", async () => {
    const acc = await seedAccount();
    await db
      .update(users)
      .set({ defaultHourlyRate: "700" })
      .where(eq(users.id, acc.userId));
    expect(
      (await loadChecklistFacts(db, acc.userId, acc.orgId)).hasClientWithRate,
    ).toBe(false);
    await addClient(acc.userId, acc.orgId);
    expect(await loadChecklistFacts(db, acc.userId, acc.orgId)).toMatchObject({
      hasClientWithRate: true,
      clientWithoutRateId: null,
    });
  });

  it("ser en desktop-app eller tid fra browserudvidelsen som en enhed", async () => {
    const desktop = await seedAccount();
    await db
      .insert(desktopDevices)
      .values({ userId: desktop.userId, machineId: `m-${desktop.userId}` });
    expect(
      (await loadChecklistFacts(db, desktop.userId, desktop.orgId)).hasDevice,
    ).toBe(true);

    const extension = await seedAccount();
    await db.insert(productEvents).values({
      userId: extension.userId,
      event: "time_entry.created",
      source: "web",
    });
    expect(
      (await loadChecklistFacts(db, extension.userId, extension.orgId))
        .hasDevice,
    ).toBe(false);
    await db.insert(productEvents).values({
      userId: extension.userId,
      event: "time_entry.created",
      source: "extension",
    });
    expect(
      (await loadChecklistFacts(db, extension.userId, extension.orgId))
        .hasDevice,
    ).toBe(true);
  });

  it("måler hvert trin én gang, også ved samtidige kald", async () => {
    const acc = await seedAccount();
    const count = async () =>
      (
        await db
          .select({ n: sql<number>`count(*)::int` })
          .from(productEvents)
          .where(
            and(
              eq(productEvents.userId, acc.userId),
              eq(productEvents.event, "checklist.step_done"),
            ),
          )
      )[0].n;

    recordChecklistSteps(db, acc.userId, acc.orgId, ["time", "device"], null);
    recordChecklistSteps(db, acc.userId, acc.orgId, ["time", "device"], null);
    await waitFor(count, (n) => n >= 2);
    await new Promise((r) => setTimeout(r, 300));
    expect(await count()).toBe(2);

    const progress = await db.query.onboardingProgress.findFirst({
      where: eq(onboardingProgress.userId, acc.userId),
      columns: { completedSteps: true },
    });
    expect([...(progress?.completedSteps ?? [])].sort()).toEqual([
      "checklist:device",
      "checklist:time",
    ]);

    const events = await db
      .select({ metadata: productEvents.metadata })
      .from(productEvents)
      .where(
        and(
          eq(productEvents.userId, acc.userId),
          eq(productEvents.event, "checklist.step_done"),
        ),
      );
    // Kun trinnets navn, ingen persondata
    for (const e of events) {
      expect(Object.keys(e.metadata as object)).toEqual(["step"]);
    }

    recordChecklistSteps(
      db,
      acc.userId,
      acc.orgId,
      ["time", "device", "billing"],
      progress?.completedSteps,
    );
    await waitFor(count, (n) => n >= 3);
    expect(await count()).toBe(3);

    // "Genstart onboarding" nulstiller completed_steps: trinnene tælles ikke igen
    await db
      .update(onboardingProgress)
      .set({ completedSteps: [] })
      .where(eq(onboardingProgress.userId, acc.userId));
    recordChecklistSteps(
      db,
      acc.userId,
      acc.orgId,
      ["time", "device", "billing"],
      [],
    );
    recordChecklistSteps(
      db,
      acc.userId,
      acc.orgId,
      ["time", "device", "billing"],
      [],
    );
    await waitFor(
      async () =>
        (
          await db.query.onboardingProgress.findFirst({
            where: eq(onboardingProgress.userId, acc.userId),
            columns: { completedSteps: true },
          })
        )?.completedSteps?.length ?? 0,
      (n) => n >= 3,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(await count()).toBe(3);
  });
});

describe.skipIf(!enabled)("tjeklisten i activationStatus", () => {
  it("viser kun kunder, medlemmet har adgang til", async () => {
    const owner = await seedAccount();
    // Ældste kunde uden timepris er den, medlemmet IKKE må se
    const hidden = await addClient(owner.userId, owner.orgId, {
      name: "Skjult",
    });
    const visible = await addClient(owner.userId, owner.orgId, {
      name: "Synlig",
    });
    const member = await seedMember(owner, { clientIds: [visible] });

    const status = await webCaller(member).onboarding.activationStatus();
    expect(status.checklist.clientWithoutRateId).toBe(visible);

    // Prisen på den skjulte kunde gør ikke trinnet færdigt for medlemmet
    await db
      .update(clients)
      .set({ defaultHourlyRate: "900" })
      .where(eq(clients.id, hidden));
    const again = await webCaller(member).onboarding.activationStatus();
    expect(again.checklist.hasClientWithRate).toBe(false);
    expect(again.checklist.clientWithoutRateId).toBe(visible);

    const none = await seedMember(owner, { clientIds: [] });
    const empty = await webCaller(none).onboarding.activationStatus();
    expect(empty.checklist.clientWithoutRateId).toBeNull();
    expect(empty.checklist.hasClientWithRate).toBe(false);
  });

  it("tæller hverken en kollegas tid eller eksempeldata som trin", async () => {
    const owner = await seedAccount();
    expect(
      await seedDemoData(db, { userId: owner.userId, orgId: owner.orgId }),
    ).toBe(true);
    const member = await seedMember(owner);

    // Eksempelposter og eksempelklippekortet tæller ikke for ejeren
    const ownerStatus = await webCaller(owner).onboarding.activationStatus();
    expect(ownerStatus.hasTimeEntry).toBe(true);
    expect(ownerStatus.hasKlippekort).toBe(true);
    expect(ownerStatus.checklist.hasTimeEntry).toBe(false);
    expect(ownerStatus.checklist.hasKlippekort).toBe(false);

    await deviceCaller().extension.entries.create({
      token: owner.token,
      data: { description: "Rigtig tid", hours: 1, date: "2026-12-01" },
    });
    expect(
      (await webCaller(owner).onboarding.activationStatus()).checklist
        .hasTimeEntry,
    ).toBe(true);

    // Kollegaens tid gør ikke medlemmets "første tid" færdig
    const memberStatus = await webCaller(member).onboarding.activationStatus();
    expect(memberStatus.hasTimeEntry).toBe(true);
    expect(memberStatus.checklist.hasTimeEntry).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    const memberSteps = await db
      .select({ metadata: productEvents.metadata })
      .from(productEvents)
      .where(
        and(
          eq(productEvents.userId, member.userId),
          eq(productEvents.event, "checklist.step_done"),
        ),
      );
    expect(
      memberSteps.map((e) => (e.metadata as { step: string }).step),
    ).not.toContain("time");
  });
});
