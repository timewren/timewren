/**
 * Sager (håndværk): adgang, modulvagter, kvitteringer, timesedlers kunde og
 * godkendelser, fast pris med a conto og kørselssatsen mod en rigtig
 * Postgres. Supplerer jobs.dbtest.ts med de scenarier, reviewet fandt.
 */

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  memberClientAccess,
  members,
  organizationModules,
  projectFiles,
  projects,
  rolePermissions,
  timeEntries,
} from "@/lib/db/schema";
import { MODULE_KEYS } from "@/lib/modules/constants";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const SIGNATURE = "M 10 10 L 60 40 L 90 10";

async function seedClient(owner: Account, name: string) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: owner.userId,
      organizationId: owner.orgId,
      name,
    } as never)
    .returning();
  return client.id;
}

async function seedJob(
  owner: Account,
  opts: { fixedPrice?: string; profile?: boolean } = {},
) {
  if (opts.profile !== false) await seedCompanyProfile(owner);
  const clientId = await seedClient(owner, "Familien Hansen");
  const project = await webCaller(owner).projects.create({
    name: "Badeværelse Hansen",
    clientId,
    hourlyRate: "520",
    fixedPrice: opts.fixedPrice,
  });
  return { clientId, projectId: project.id };
}

async function seedEntry(
  acc: Account,
  projectId: string,
  date: string,
  hours: string,
  clientId: string | null = null,
  description = "Opsætning af gips",
) {
  const [row] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      projectId,
      clientId,
      description,
      hours,
      date: new Date(`${date}T00:00:00Z`),
      billableRate: "520",
      isBillable: true,
    } as never)
    .returning();
  return row;
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (error) {
    return (error as { code?: string }).code ?? "UNKNOWN";
  }
}

async function appCodeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return "OK";
  } catch (error) {
    const e = error as { cause?: { appCode?: string }; appCode?: string };
    return e.cause?.appCode ?? e.appCode;
  }
}

describe.skipIf(!enabled)("sager: modulvagter", () => {
  it("fakturakladden kræver faktureringsmodulet; sagen kræver projekter", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    // Alle moduler slået til undtagen fakturering
    await db.insert(organizationModules).values(
      MODULE_KEYS.map((moduleKey) => ({
        organizationId: owner.orgId,
        moduleKey,
        isAvailable: true,
        isEnabled: moduleKey !== "invoicing",
      })) as never,
    );
    const own = webCaller(owner);
    await own.jobs.mileage.create({ projectId, date: "2026-12-01", km: 10 });
    expect(await codeOf(own.jobs.summary({ projectId }))).toBe("OK");
    expect(
      await codeOf(
        own.jobs.invoicing.createDraft({
          projectId,
          mode: "time_and_materials",
        }),
      ),
    ).toBe("FORBIDDEN");

    await db
      .update(organizationModules)
      .set({ isEnabled: false })
      .where(
        and(
          eq(organizationModules.organizationId, owner.orgId),
          eq(organizationModules.moduleKey, "projects"),
        ),
      );
    expect(await codeOf(own.jobs.summary({ projectId }))).toBe("FORBIDDEN");
    // Kørselsoversigten hører til tidsregistreringen
    expect(
      await codeOf(
        own.jobs.mileage.report({ from: "2026-12-01", to: "2026-12-31" }),
      ),
    ).toBe("OK");
  });
});

describe.skipIf(!enabled)("sager: kvitteringer og kundeadgang", () => {
  it("et medlem ser ikke en kollegas kvittering, men gerne sagens billeder", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const { projectId } = await seedJob(owner);
    const expense = await webCaller(owner).jobs.expenses.create({
      projectId,
      date: "2026-12-01",
      description: "Fliser",
      unitCost: 1000,
    });
    const file = (kind: "photo" | "receipt", expenseId: string | null) => ({
      organizationId: owner.orgId,
      projectId,
      userId: owner.userId,
      expenseId,
      kind,
      filename: `${kind}.pdf`,
      contentType: "application/pdf",
      sizeBytes: 5,
      content: Buffer.from("%PDF-"),
    });
    await db
      .insert(projectFiles)
      .values([file("receipt", expense.id), file("photo", null)] as never);

    const memberFiles = await webCaller(member).jobs.files.list({ projectId });
    expect(memberFiles.map((f) => f.kind)).toEqual(["photo"]);
    const ownerFiles = await webCaller(owner).jobs.files.list({ projectId });
    expect(ownerFiles.map((f) => f.kind).sort()).toEqual(["photo", "receipt"]);
  });

  it("efter tab af kundeadgang kan medlemmet hverken åbne sin timeseddel, udstede link eller rette sine poster", async () => {
    const owner = await seedAccount();
    const { clientId, projectId } = await seedJob(owner);
    const member = await seedMember(owner, { clientIds: [clientId] });
    const mem = webCaller(member);
    await seedEntry(member, projectId, "2026-12-01", "4");
    const expense = await mem.jobs.expenses.create({
      projectId,
      date: "2026-12-01",
      description: "Skruer",
      unitCost: 50,
    });
    const trip = await mem.jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      km: 20,
    });
    const sheet = await mem.jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });

    // Adgangen til kunden fjernes
    const membership = await db.query.members.findFirst({
      where: eq(members.userId, member.userId),
    });
    await db
      .delete(memberClientAccess)
      .where(eq(memberClientAccess.memberId, membership?.id ?? ""));

    expect(await codeOf(mem.jobs.timesheets.get({ id: sheet.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(mem.jobs.timesheets.createLink({ id: sheet.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(mem.jobs.expenses.archive({ id: expense.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(mem.jobs.mileage.archive({ id: trip.id }))).toBe(
      "FORBIDDEN",
    );
    const report = await mem.jobs.mileage.report({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(report.trips).toEqual([]);
    const materials = await mem.jobs.expenses.report({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(materials.lines).toEqual([]);
  });
});

describe.skipIf(!enabled)(
  "sager: timeseddel og godkendelser følger kunden",
  () => {
    it("efter kundeskift tager timesedlen ikke den gamle kundes tid med", async () => {
      const owner = await seedAccount();
      const { clientId: clientA, projectId } = await seedJob(owner);
      const own = webCaller(owner);
      await seedEntry(owner, projectId, "2026-12-01", "3", clientA, "Hos A");
      await seedEntry(owner, projectId, "2026-12-02", "2", null, "Uden kunde");
      const clientB = await seedClient(owner, "Firma B");
      await db
        .update(projects)
        .set({ clientId: clientB })
        .where(eq(projects.id, projectId));
      const sheet = await own.jobs.timesheets.create({
        projectId,
        from: "2026-12-01",
        to: "2026-12-07",
      });
      expect(sheet.snapshot.time.map((t) => t.description)).toEqual([
        "Uden kunde",
      ]);
    });

    it("en godkendelse følger kun en kladde til samme kunde med sedlens poster, og sletning frigiver den", async () => {
      const owner = await seedAccount();
      const { clientId: clientA, projectId } = await seedJob(owner, {
        fixedPrice: "10000",
      });
      const own = webCaller(owner);
      await seedEntry(owner, projectId, "2026-12-01", "4");
      const sheet = await own.jobs.timesheets.create({
        projectId,
        from: "2026-12-01",
        to: "2026-12-07",
      });
      await own.jobs.timesheets.signOnDevice({
        id: sheet.id,
        signerName: "Lone Hansen",
        signature: SIGNATURE,
      });

      // Fast pris har ingen af sedlens poster: kvitteringen forbruges ikke
      const fixed = await own.jobs.invoicing.createDraft({
        projectId,
        mode: "fixed_price",
      });
      expect(fixed.invoice.notes ?? "").not.toContain("Lone Hansen");

      // Tid og materialer med sedlens tidspost: godkendelsen følger med
      const tm = await own.jobs.invoicing.createDraft({
        projectId,
        mode: "time_and_materials",
      });
      expect(tm.invoice.notes).toContain("godkendt af Lone Hansen");

      // Kladden slettes og laves igen: godkendelsen er der stadig
      await own.invoices.delete({ id: tm.invoice.id });
      const again = await own.jobs.invoicing.createDraft({
        projectId,
        mode: "time_and_materials",
      });
      expect(again.invoice.notes).toContain("godkendt af Lone Hansen");
      await own.invoices.delete({ id: again.invoice.id });

      // Sagen skifter kunde: A's godkendelse kommer ikke på B's faktura
      const clientB = await seedClient(owner, "Firma B");
      await db
        .update(projects)
        .set({ clientId: clientB })
        .where(eq(projects.id, projectId));
      await seedEntry(owner, projectId, "2026-12-03", "1", clientB);
      const forB = await own.jobs.invoicing.createDraft({
        projectId,
        mode: "time_and_materials",
      });
      expect(forB.invoice.notes ?? "").not.toContain("Lone Hansen");
      expect(clientA).not.toBe(clientB);
    });

    it("en tom underskrift godkendes ikke", async () => {
      const owner = await seedAccount();
      const { projectId } = await seedJob(owner);
      const own = webCaller(owner);
      const sheet = await own.jobs.timesheets.create({
        projectId,
        from: "2026-12-01",
        to: "2026-12-07",
      });
      for (const signature of ["          ", "M 10 10 M 200 100 M 400 150"]) {
        expect(
          await codeOf(
            own.jobs.timesheets.signOnDevice({
              id: sheet.id,
              signerName: "Lone Hansen",
              signature,
            }),
          ),
        ).toBe("BAD_REQUEST");
      }
    });
  },
);

describe.skipIf(!enabled)("sager: fakturering", () => {
  it("fast pris: a conto og slutafregning fakturerer aldrig mere end prisen", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner, { fixedPrice: "45000" });
    const own = webCaller(owner);

    const first = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "fixed_price",
      onAccountAmount: "15.000,00",
    });
    expect(first.invoice.amount).toBe("15000.00");

    const preview = await own.jobs.invoicing.preview({
      projectId,
      mode: "fixed_price",
    });
    expect(preview.fixedPriceInvoiced).toBe(15000);
    expect(preview.total).toBe(30000);

    expect(
      await codeOf(
        own.jobs.invoicing.createDraft({
          projectId,
          mode: "fixed_price",
          onAccountAmount: 40000,
        }),
      ),
    ).toBe("BAD_REQUEST");

    const final = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "fixed_price",
    });
    expect(final.invoice.amount).toBe("30000.00");
    // Et klik mere fakturerer ikke prisen igen
    expect(
      await codeOf(
        own.jobs.invoicing.createDraft({ projectId, mode: "fixed_price" }),
      ),
    ).toBe("BAD_REQUEST");

    // En slettet a conto-kladde tæller ikke med
    await own.invoices.delete({ id: final.invoice.id });
    const after = await own.jobs.invoicing.preview({
      projectId,
      mode: "fixed_price",
    });
    expect(after.total).toBe(30000);
  });

  it("den første kladde kræver virksomhedsoplysninger", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner, { profile: false });
    await seedEntry(owner, projectId, "2026-12-01", "2");
    expect(
      await appCodeOf(
        webCaller(owner).jobs.invoicing.createDraft({
          projectId,
          mode: "time_and_materials",
        }),
      ),
    ).toBe("COMPANY_PROFILE_REQUIRED");
  });
});

describe.skipIf(!enabled)("sager: tal og kørselssats", () => {
  it("dansk tusindtal læses helt, og et halvt tal afvises", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const row = await own.jobs.expenses.create({
      projectId,
      date: "2026-12-01",
      description: "Vindue",
      unitCost: "1.234,56",
    });
    expect(row.unitCost).toBe("1234.56");
    expect(
      await codeOf(
        own.jobs.expenses.create({
          projectId,
          date: "2026-12-01",
          description: "Vindue",
          unitCost: "12abc",
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("uden egen sats får turen statens takst for sit år og beholder den", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const trip = await own.jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      km: 42,
    });
    expect(trip.ratePerKm).toBe("3.94");
    const preview = await own.jobs.invoicing.preview({
      projectId,
      mode: "time_and_materials",
    });
    expect(preview.total).toBe(165.48);
    expect(preview.skippedMileageCount).toBe(0);

    await own.organization.setMileageRate({ ratePerKm: "4,50" });
    const list = await own.jobs.mileage.list({ projectId });
    expect(list[0].amount).toBe(165.48);
  });
});

async function disableModule(owner: Account, moduleKey: string) {
  await db.insert(organizationModules).values(
    MODULE_KEYS.map((key) => ({
      organizationId: owner.orgId,
      moduleKey: key,
      isAvailable: true,
      isEnabled: key !== moduleKey,
    })) as never,
  );
}

describe.skipIf(!enabled)("sager: retterunde 2", () => {
  it("med projekter slået fra kan kørsel ikke oprettes, flyttes til eller arkiveres på en sag", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const onJob = await own.jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      km: 10,
    });
    const loose = await own.jobs.mileage.create({ date: "2026-12-01", km: 5 });
    await disableModule(owner, "projects");

    expect(
      await codeOf(
        own.jobs.mileage.create({ projectId, date: "2026-12-02", km: 10 }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        own.jobs.mileage.update({
          id: loose.id,
          projectId,
          date: "2026-12-01",
          km: 5,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(await codeOf(own.jobs.mileage.archive({ id: onJob.id }))).toBe(
      "FORBIDDEN",
    );
    // Kørsel uden sag virker stadig
    expect(
      await codeOf(own.jobs.mileage.create({ date: "2026-12-02", km: 7 })),
    ).toBe("OK");
    expect(await codeOf(own.jobs.mileage.archive({ id: loose.id }))).toBe("OK");
  });

  it("en timeseddel til kunde A kan ikke hentes eller ses, når medlemmet mister A og sagen flyttes til B", async () => {
    const owner = await seedAccount();
    const { clientId: clientA, projectId } = await seedJob(owner);
    const clientB = await seedClient(owner, "Firma B");
    const member = await seedMember(owner, { clientIds: [clientA, clientB] });
    const mem = webCaller(member);
    await seedEntry(member, projectId, "2026-12-01", "2");
    const sheet = await mem.jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });
    await mem.jobs.timesheets.signOnDevice({
      id: sheet.id,
      signerName: "Lone Hansen",
      signature: SIGNATURE,
    });

    const membership = await db.query.members.findFirst({
      where: eq(members.userId, member.userId),
    });
    await db
      .delete(memberClientAccess)
      .where(
        and(
          eq(memberClientAccess.memberId, membership?.id ?? ""),
          eq(memberClientAccess.clientId, clientA),
        ),
      );
    await db
      .update(projects)
      .set({ clientId: clientB })
      .where(eq(projects.id, projectId));

    expect(await codeOf(mem.jobs.timesheets.get({ id: sheet.id }))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(mem.jobs.timesheets.createLink({ id: sheet.id }))).toBe(
      "FORBIDDEN",
    );
    const list = await mem.jobs.timesheets.list({ projectId });
    expect(list.map((s) => s.id)).not.toContain(sheet.id);
    // Ejeren ser stadig sedlen
    const ownerList = await webCaller(owner).jobs.timesheets.list({
      projectId,
    });
    expect(ownerList.map((s) => s.id)).toContain(sheet.id);
  });

  it("billeder viser kun tidspostens tekst for poster, kalderen må se", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const { projectId } = await seedJob(owner);
    const entry = await seedEntry(
      owner,
      projectId,
      "2026-12-01",
      "2",
      null,
      "Ejerens private note",
    );
    await db.insert(projectFiles).values({
      organizationId: owner.orgId,
      projectId,
      userId: owner.userId,
      timeEntryId: entry.id,
      kind: "photo",
      filename: "foer.jpg",
      contentType: "image/jpeg",
      sizeBytes: 5,
      content: Buffer.from("jpeg!"),
    } as never);

    const [memberPhoto] = await webCaller(member).jobs.files.list({
      projectId,
    });
    expect(memberPhoto.timeEntryId).toBe(entry.id);
    expect(memberPhoto.timeEntryDescription).toBeNull();
    expect(memberPhoto.timeEntryDate).toBeNull();
    const [ownerPhoto] = await webCaller(owner).jobs.files.list({ projectId });
    expect(ownerPhoto.timeEntryDescription).toBe("Ejerens private note");

    // Posten flyttes til en anden sag: teksten følger ikke med
    const other = await webCaller(owner).projects.create({ name: "Anden sag" });
    await db
      .update(timeEntries)
      .set({ projectId: other.id })
      .where(eq(timeEntries.id, entry.id));
    const [moved] = await webCaller(owner).jobs.files.list({ projectId });
    expect(moved.timeEntryDescription).toBeNull();
  });

  it("et materiale rettet efter kundens underskrift får ikke godkendelsen med på kladden", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const expense = await own.jobs.expenses.create({
      projectId,
      date: "2026-12-01",
      description: "Gipsplader",
      quantity: 2,
      unitCost: 100,
    });
    const sheet = await own.jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });
    await own.jobs.timesheets.signOnDevice({
      id: sheet.id,
      signerName: "Lone Hansen",
      signature: SIGNATURE,
    });
    await own.jobs.expenses.update({
      id: expense.id,
      date: "2026-12-01",
      description: "Gipsplader",
      quantity: 20,
      unitCost: 100,
    });
    const draft = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "time_and_materials",
    });
    expect(draft.invoice.notes ?? "").not.toContain("Lone Hansen");
    const after = await own.jobs.timesheets.get({ id: sheet.id });
    expect(after.invoiceId).toBeNull();
  });

  it("en turs formål rettet efter kundens underskrift (samme dato og km) får ikke godkendelsen med", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const trip = await own.jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      km: 12,
      purpose: "Levering",
    });
    const sheet = await own.jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });
    await own.jobs.timesheets.signOnDevice({
      id: sheet.id,
      signerName: "Lone Hansen",
      signature: SIGNATURE,
    });
    await own.jobs.mileage.update({
      id: trip.id,
      projectId,
      date: "2026-12-01",
      km: 12,
      purpose: "Anden opgave",
    });
    const draft = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "time_and_materials",
    });
    expect(draft.invoice.notes ?? "").not.toContain("Lone Hansen");
    const after = await own.jobs.timesheets.get({ id: sheet.id });
    expect(after.invoiceId).toBeNull();
  });

  it("to samtidige slutafregninger til fast pris fakturerer kun prisen én gang", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner, { fixedPrice: "30000" });
    const own = webCaller(owner);
    // Første kladde findes, så firmaprofilkontrollen ikke er en del af kapløbet
    await own.jobs.invoicing.createDraft({
      projectId,
      mode: "fixed_price",
      onAccountAmount: 1000,
    });
    const results = await Promise.allSettled([
      own.jobs.invoicing.createDraft({ projectId, mode: "fixed_price" }),
      own.jobs.invoicing.createDraft({ projectId, mode: "fixed_price" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const after = await own.jobs.invoicing.preview({
      projectId,
      mode: "fixed_price",
    });
    expect(after.fixedPriceInvoiced).toBe(30000);
  });

  it("materialerapporten kræver rapportmodulet og læseret til rapporter", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    await seedJob(owner);
    const period = { from: "2026-12-01", to: "2026-12-31" };
    await db.insert(rolePermissions).values({
      organizationId: owner.orgId,
      roleName: "member",
      moduleKey: "reports",
      accessLevel: "none",
    } as never);
    expect(await codeOf(webCaller(member).jobs.expenses.report(period))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(webCaller(owner).jobs.expenses.report(period))).toBe(
      "OK",
    );

    await disableModule(owner, "reports");
    expect(await codeOf(webCaller(owner).jobs.expenses.report(period))).toBe(
      "FORBIDDEN",
    );
    expect(await codeOf(webCaller(owner).jobs.expenses.exportCsv(period))).toBe(
      "FORBIDDEN",
    );
  });

  it("materialerapporten kræver også læseret til projekter (projects=none, reports=read)", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    await seedJob(owner);
    const period = { from: "2026-12-01", to: "2026-12-31" };
    const mem = webCaller(member);
    // Begge moduler er slået til; kun rollens læseret til projekter mangler
    expect(await codeOf(mem.jobs.expenses.report(period))).toBe("OK");
    await db.insert(rolePermissions).values([
      {
        organizationId: owner.orgId,
        roleName: "member",
        moduleKey: "reports",
        accessLevel: "read",
      },
      {
        organizationId: owner.orgId,
        roleName: "member",
        moduleKey: "projects",
        accessLevel: "none",
      },
    ] as never);
    const denied = webCaller(member);
    expect(await codeOf(denied.jobs.expenses.report(period))).toBe("FORBIDDEN");
    expect(await codeOf(denied.jobs.expenses.exportCsv(period))).toBe(
      "FORBIDDEN",
    );
  });
});
