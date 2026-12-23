/**
 * "Generér nu" på en fast skabelon skal følge samme regler som den natlige
 * kørsel og time.create, og en brugt skabelon skal kunne slettes.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  projects,
  recurringTimeTemplates,
  timeEntries,
} from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedTemplate(remainingHours: string) {
  const account = await seedAccount();
  const scope = { userId: account.userId, organizationId: account.orgId };
  const [client] = await db
    .insert(clients)
    .values({ ...scope, name: "Kunde", approvalWorkflow: "per_entry" } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({ ...scope, clientId: client.id, name: "Projekt" } as never)
    .returning();
  const [pkg] = await db
    .insert(prepaidPackages)
    .values({
      ...scope,
      clientId: client.id,
      name: "10 klip",
      totalHours: "10.00",
      usedHours: "0.00",
      remainingHours,
      hourlyRate: "800.00",
      totalValue: "8000.00",
      purchaseDate: new Date("2026-01-01T00:00:00Z"),
    } as never)
    .returning();
  const [template] = await db
    .insert(recurringTimeTemplates)
    .values({
      ...scope,
      name: "Fast",
      clientId: client.id,
      projectId: project.id,
      prepaidPackageId: pkg.id,
      isPrepaid: true,
      description: "Fast møde",
      hours: "2.00",
    } as never)
    .returning();
  return { account, project, pkg, template };
}

describe.skipIf(!enabled)("faste skabeloner", () => {
  it("trækker klippekortet og sætter godkendelsesstatus", async () => {
    const { account, pkg, template } = await seedTemplate("10.00");
    const entry = await webCaller(account).recurring.generate({
      templateId: template.id,
      date: "2026-03-10",
    });
    const card = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, pkg.id),
    });
    expect(card?.remainingHours).toBe("8.00");
    expect(entry).toMatchObject({
      isPrepaid: true,
      prepaidPackageId: pkg.id,
      approvalStatus: "pending",
      prepaidDeductionFailed: false,
    });
  });

  it("siger til, når klippekortet ikke kunne trækkes", async () => {
    const { account, template } = await seedTemplate("1.00");
    const entry = await webCaller(account).recurring.generate({
      templateId: template.id,
    });
    expect(entry).toMatchObject({
      isPrepaid: false,
      prepaidDeductionFailed: true,
    });
  });

  it("en kunde kan slettes, når skabelonen har poster på en anden kunde", async () => {
    const { account, project, template } = await seedTemplate("10.00");
    const caller = webCaller(account);
    const entry = await caller.recurring.generate({ templateId: template.id });
    const [other] = await db
      .insert(clients)
      .values({
        userId: account.userId,
        organizationId: account.orgId,
        name: "Anden kunde",
      } as never)
      .returning();
    await db
      .update(timeEntries)
      .set({
        clientId: other.id,
        projectId: null,
        isPrepaid: false,
        prepaidPackageId: null,
      })
      .where(eq(timeEntries.id, entry.id));
    await caller.clients.bulkDelete({ ids: [project.clientId as string] });
    const kept = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.id, entry.id),
    });
    expect(kept).toMatchObject({
      clientId: other.id,
      hours: "2.00",
      recurringTemplateId: null,
    });
  });

  it("en brugt skabelon kan slettes, og posten bevares", async () => {
    const { account, template } = await seedTemplate("10.00");
    const caller = webCaller(account);
    const entry = await caller.recurring.generate({ templateId: template.id });
    await caller.recurring.delete({ id: template.id });
    const kept = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.id, entry.id),
    });
    expect(kept?.recurringTemplateId).toBeNull();
  });

  it("et projekt med en brugt skabelon kan slettes permanent", async () => {
    const { account, project, template } = await seedTemplate("10.00");
    const caller = webCaller(account);
    await caller.recurring.generate({ templateId: template.id });
    await caller.projects.bulkPermanentDelete({ ids: [project.id] });
    expect(
      await db.query.projects.findFirst({ where: eq(projects.id, project.id) }),
    ).toBeUndefined();
  });
});
