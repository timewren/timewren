import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { collectZip } from "@/lib/export/org-export/__tests__/collect-zip";
import {
  generateOrgExportZip,
  generateUserExportZip,
} from "@/lib/export/org-export/zip";
import { renewPackageInTx } from "@/lib/prepaid/renew-package";
import { hashToken } from "@/lib/security/token-hash";
import { streamUserDataExport } from "@/lib/utils/data-export";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";
import { dataExportRouter } from "../dataExport";
import { extensionRouter } from "../extension";
import { markEntriesBilled } from "../invoices";
import { onboardingRouter } from "../onboarding";
import { timerSyncRouter } from "../timerSync";

const fixture = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return fixture.db;
  },
}));
vi.mock("@/lib/telemetry/track", () => ({ trackEvent: vi.fn() }));

describe.skipIf(!process.env.TEST_DATABASE_URL)("example time", () => {
  const database = isolatedTestDatabase();
  const pg = testPostgres({ database: database.name });
  const db = drizzle(pg, { schema });
  fixture.db = db;
  const userId = randomUUID(),
    orgId = randomUUID(),
    demo = randomUUID(),
    real = randomUUID(),
    projectId = randomUUID();
  const owner = { userId, organizationId: orgId };
  const context = {
    db,
    headers: new Headers(),
    session: { user: { id: userId }, activeOrganizationId: orgId },
  } as never;
  const token = "test-example-stop";
  beforeAll(async () => {
    await database.create();
    await db.insert(schema.users).values({
      id: userId,
      name: "Owner",
      email: "owner@example.test",
      role: "admin",
    });
    await db
      .insert(schema.organizations)
      .values({ id: orgId, name: "Org", slug: orgId });
    await db
      .insert(schema.members)
      .values({ ...owner, id: randomUUID(), role: "owner" });
    await db.insert(schema.clients).values([
      { ...owner, id: demo, name: "Demo", isDemoData: true },
      { ...owner, id: real, name: "Real" },
    ]);
    await db
      .insert(schema.projects)
      .values({ ...owner, id: projectId, clientId: demo, name: "Example" });
    await db
      .insert(schema.extensionTokens)
      .values({ userId, name: "Test", tokenHash: hashToken(token) });
  });
  afterAll(async () => {
    await pg.end();
    await database.drop();
  });
  it("excludes direct and project demo links even with the same timer source", async () => {
    const entry = { ...owner, date: new Date(), hours: "1", source: "timer" };
    const [, example] = await db
      .insert(schema.timeEntries)
      .values([
        { ...entry, clientId: demo },
        { ...entry, projectId, clientId: real },
      ])
      .returning();
    const onboarding = onboardingRouter.createCaller(context);
    const exporter = dataExportRouter.createCaller(context);
    expect(await onboarding.hasPersonalTime()).toBe(false);
    const [personal] = await db
      .insert(schema.timeEntries)
      .values({ ...entry, clientId: real })
      .returning();
    expect(await onboarding.hasPersonalTime()).toBe(true);
    expect(
      await exporter.exportData({ dataType: "timeEntries" }),
    ).toMatchObject([{ clientName: "Real", projectName: "" }]);
    await db.transaction(async (tx) => {
      const [invoice] = await tx
        .insert(schema.invoices)
        .values({
          ...owner,
          clientId: real,
          invoiceNumber: "TEST",
          amount: "100",
          issueDate: new Date(),
        })
        .returning();
      expect(
        await markEntriesBilled(
          tx,
          [example.id, personal.id],
          invoice.id,
          orgId,
          userId,
          real,
        ),
      ).toBe(1);
      expect(
        (await tx.query.timeEntries.findMany())
          .filter((e) => e.isBilled)
          .map((e) => e.id),
      ).toEqual([personal.id]);
    });
  });
  it.each([
    [demo, null],
    [null, projectId],
    [real, null],
  ])("quick stop %s / %s", async (clientId, project) => {
    const sessionId = randomUUID();
    await db.delete(schema.timerStates);
    await db.insert(schema.timerStates).values({
      ...owner,
      clientId,
      projectId: project,
      currentSessionId: sessionId,
      isRunning: true,
      elapsedSeconds: 120,
    });
    const result = await extensionRouter
      .createCaller(context)
      .quickStop({ token, sessionId, saveEntry: true });
    if (clientId === real) expect(result.savedEntryId).toBeTruthy();
    else expect(result.savedEntryId).toBeNull();
    expect((await db.query.timerStates.findFirst())?.elapsedSeconds).toBe(0);
  });
  it("does not clear another session for an unacknowledged start", async () => {
    const sessionId = randomUUID();
    await db.delete(schema.timerStates);
    await db.insert(schema.timerStates).values({
      ...owner,
      clientId: real,
      currentSessionId: sessionId,
      isRunning: true,
    });
    const startOpId = randomUUID();
    await db
      .insert(schema.timerSessions)
      .values({ ...owner, id: sessionId, startOpId, startedAt: new Date() });
    const timer = timerSyncRouter.createCaller(context);
    await timer.clear({ source: "web", sessionOpId: randomUUID() });
    expect(await db.query.timerStates.findFirst()).toMatchObject({
      currentSessionId: sessionId,
      isRunning: true,
    });
    await timer.clear({ source: "web", sessionOpId: startOpId });
    expect(await db.query.timerStates.findFirst()).toMatchObject({
      currentSessionId: null,
      isRunning: false,
    });
  });
  it("blocks renewal before creating a package or draft", async () => {
    const [pkg] = await db
      .insert(schema.prepaidPackages)
      .values({
        ...owner,
        clientId: demo,
        name: "Example",
        totalHours: "10",
        remainingHours: "10",
        hourlyRate: "100",
        totalValue: "1000",
        purchaseDate: new Date(),
      })
      .returning();
    await expect(
      db.transaction((tx) => renewPackageInTx(tx, pkg, new Date())),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.query.prepaidPackages.findMany()).toHaveLength(1);
    expect(
      (await db.query.invoices.findMany()).filter((i) => i.clientId === demo),
    ).toHaveLength(0);
  });

  it("keeps the owner's cancellation comment private during member onboarding", async () => {
    const member = randomUUID();
    await db
      .insert(schema.users)
      .values({ id: member, name: "Member", email: "member@example.test" });
    await db.insert(schema.members).values({
      userId: member,
      organizationId: orgId,
      id: randomUUID(),
      role: "member",
    });
    await db.insert(schema.subscriptions).values({
      ...owner,
      billingCycle: "yearly",
      trialEndsAt: new Date(),
      cancellationFeedback: "Private comment",
    });
    const caller = onboardingRouter.createCaller({
      db,
      headers: new Headers(),
      session: { user: { id: member }, activeOrganizationId: orgId },
    } as never);
    const result = await caller.createSubscription({ billingCycle: "monthly" });
    expect(result.billingCycle).toBe("yearly");
    expect(result).not.toHaveProperty("cancellationFeedback");
    expect(await db.query.subscriptions.findMany()).toHaveLength(1);
  });

  it("exports only real projects, time and prepaid usage in ZIP, JSON, CSV and direct downloads", async () => {
    const [ownProject] = await db
      .insert(schema.projects)
      .values({ ...owner, clientId: real, name: "Real project" })
      .returning();
    const entry = { ...owner, date: new Date(), hours: "1", source: "timer" };
    await db.insert(schema.timeEntries).values([
      { ...entry, projectId: ownProject.id, description: "Own time" },
      { ...entry, projectId, description: "Example time" },
      { ...entry, source: "demo", description: "Example source" },
    ]);
    for (const [clientId, name] of [
      [demo, "Seeded"],
      [real, "Personal"],
    ] as const) {
      const [pkg] = await db
        .insert(schema.prepaidPackages)
        .values({
          ...owner,
          clientId,
          name,
          totalHours: "10",
          remainingHours: "9",
          hourlyRate: "100",
          totalValue: "1000",
          purchaseDate: new Date(),
        })
        .returning();
      await db.insert(schema.prepaidUsage).values({
        prepaidPackageId: pkg.id,
        hoursUsed: "1",
        valueUsed: "100",
        description: `${name} usage`,
      });
    }
    const exporter = dataExportRouter.createCaller(context);
    expect
      .soft(await exporter.exportData({ dataType: "prepaidPackages" }))
      .toMatchObject([{ name: "Personal", clientName: "Real" }]);
    expect
      .soft(await exporter.exportData({ dataType: "prepaidUsage" }))
      .toMatchObject([{ packageName: "Personal" }]);
    for (const format of ["json", "csv"] as const) {
      const data = await new Response(
        streamUserDataExport(db, userId, orgId, format, "owner@example.test"),
      ).text();
      expect.soft(data.includes("Personal usage"), format).toBe(true);
      expect.soft(data.includes("Seeded"), format).toBe(false);
    }
    for (const generate of [generateOrgExportZip, generateUserExportZip]) {
      const { zip } = await collectZip((out) =>
        generate(db, { orgId, userId }, out),
      );
      const tables = JSON.parse(
        new TextDecoder().decode(unzipSync(zip)["data.json"]),
      ).tables;
      expect
        .soft(tables.tidsregistreringer)
        .toContainEqual(expect.objectContaining({ description: "Own time" }));
      expect
        .soft(
          tables.tidsregistreringer.some((row: { description: string }) =>
            row.description?.startsWith("Example"),
          ),
        )
        .toBe(false);
      if (generate === generateOrgExportZip) {
        expect.soft(tables.kunder).toMatchObject([{ name: "Real" }]);
        expect.soft(tables.projekter).toMatchObject([{ name: "Real project" }]);
        expect.soft(tables.klippekort).toMatchObject([{ name: "Personal" }]);
        expect
          .soft(tables["klippekort-forbrug"])
          .toMatchObject([{ description: "Personal usage" }]);
      }
    }
  });
});
