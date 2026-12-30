/**
 * Sager (håndværk): materialer, kørsel, timeseddel med kundekvittering og
 * fakturakladde "tid og materialer" / fast pris mod en rigtig Postgres.
 * Dækker rettigheder (medlem ser egne, admin ser alle), multi-tenant,
 * fakturalinjer og frigivelse ved sletning af kladden.
 */

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoiceLines,
  invoices,
  mileageEntries,
  projectExpenses,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import { addDaysToDateStr, copenhagenToday } from "@/lib/time/copenhagen";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedCompanyProfile,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedJob(owner: Account, fixedPrice?: string) {
  // Første faktura kræver afsenderoplysninger (som invoices.create)
  const profile = await db.query.companyProfiles.findFirst({
    where: eq(companyProfiles.organizationId, owner.orgId),
  });
  if (!profile) await seedCompanyProfile(owner);
  const [client] = await db
    .insert(clients)
    .values({
      userId: owner.userId,
      organizationId: owner.orgId,
      name: "Familien Hansen",
    } as never)
    .returning();
  const project = await webCaller(owner).projects.create({
    name: "Badeværelse Hansen",
    clientId: client.id,
    hourlyRate: "520",
    fixedPrice,
    siteAddress: "Vestergade 12, 8000 Aarhus C",
  });
  return { clientId: client.id, projectId: project.id };
}

async function seedEntry(
  acc: Account,
  projectId: string,
  date: string,
  hours: string,
) {
  const [row] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      projectId,
      description: "Opsætning af gips",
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

describe.skipIf(!enabled)("sager: materialer og kørsel", () => {
  it("medlemmet ser og retter kun egne poster; admin ser alle", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const mem = webCaller(member);

    expect((await own.projects.getById({ id: projectId })).siteAddress).toBe(
      "Vestergade 12, 8000 Aarhus C",
    );

    const ownerExpense = await own.jobs.expenses.create({
      projectId,
      date: "2026-12-01",
      description: "Gips 13 mm",
      quantity: "6",
      unit: "stk",
      unitCost: "79,95",
      markupPercent: 15,
    });
    // Kostpris + 15 % avance: 79,95 × 1,15 = 91,94
    expect(ownerExpense.unitPrice).toBe("91.94");
    expect(ownerExpense.markupPercent).toBe("15.00");

    const memberExpense = await mem.jobs.expenses.create({
      projectId,
      date: "2026-12-02",
      description: "Skruer",
      quantity: 1,
      unitCost: 125,
      costIncludesVat: true,
    });
    // Kvitteringen var inkl. moms: 125 / 1,25 = 100 ekskl. moms
    expect(memberExpense.unitCost).toBe("100.00");
    expect(memberExpense.unitPrice).toBe("100.00");

    const memberList = await mem.jobs.expenses.list({ projectId });
    expect(memberList.map((e) => e.id)).toEqual([memberExpense.id]);
    const ownerList = await own.jobs.expenses.list({ projectId });
    expect(ownerList.map((e) => e.id).sort()).toEqual(
      [ownerExpense.id, memberExpense.id].sort(),
    );

    // Medlemmet kan ikke rette eller arkivere ejerens materiale
    expect(
      await codeOf(mem.jobs.expenses.archive({ id: ownerExpense.id })),
    ).toBe("NOT_FOUND");
    // Ejeren (admin) kan rette medlemmets
    await own.jobs.expenses.update({
      id: memberExpense.id,
      date: "2026-12-02",
      description: "Skruer 5x50",
      quantity: 2,
      unitCost: 100,
      unitPrice: 130,
    });
    const [updated] = await db
      .select()
      .from(projectExpenses)
      .where(eq(projectExpenses.id, memberExpense.id));
    expect(updated.unitPrice).toBe("130.00");
    expect(updated.quantity).toBe("2.00");
  });

  it("medlem uden skriveadgang til tid kan hverken registrere materialer eller kørsel", async () => {
    const owner = await seedAccount();
    const reader = await seedMember(owner, { readOnlyModules: ["time"] });
    const { projectId } = await seedJob(owner);
    const caller = webCaller(reader);
    expect(
      await codeOf(
        caller.jobs.expenses.create({
          projectId,
          date: "2026-12-01",
          description: "Gips",
          unitCost: 80,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await codeOf(
        caller.jobs.mileage.create({
          projectId,
          date: "2026-12-01",
          km: 12,
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("en anden organisation kan hverken se eller skrive på sagen", async () => {
    const owner = await seedAccount();
    const stranger = await seedAccount();
    const { projectId } = await seedJob(owner);
    const other = webCaller(stranger);
    expect(await codeOf(other.jobs.expenses.list({ projectId }))).toBe(
      "NOT_FOUND",
    );
    expect(
      await codeOf(
        other.jobs.expenses.create({
          projectId,
          date: "2026-12-01",
          description: "Snyd",
          unitCost: 1,
        }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("kørselssatsen gemmes på turen og ændrer ikke gamle ture", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);

    expect(
      await codeOf(
        webCaller(member).organization.setMileageRate({ ratePerKm: "9" }),
      ),
    ).toBe("FORBIDDEN");
    await own.organization.setMileageRate({ ratePerKm: "3,94" });
    const first = await webCaller(member).jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      fromAddress: "Værkstedet",
      toAddress: "Vestergade 12",
      km: "42",
    });
    expect(first.ratePerKm).toBe("3.94");
    await own.organization.setMileageRate({ ratePerKm: "4.10" });
    const list = await own.jobs.mileage.list({ projectId });
    expect(list[0].amount).toBe(165.48);

    const report = await own.jobs.mileage.report({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(report.totalKm).toBe(42);
    expect(report.employees).toHaveLength(1);
    const csv = await own.jobs.mileage.exportCsv({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(csv.csv).toContain(";42,0;3,94;165,48");
  });

  it("en sag med materialer eller kørsel kan ikke slettes permanent, kun arkiveres", async () => {
    const owner = await seedAccount();
    const own = webCaller(owner);
    // Hver type på sin egen sag, så hver kontrol testes for sig
    const withMaterial = await seedJob(owner);
    await own.jobs.expenses.create({
      projectId: withMaterial.projectId,
      date: "2026-12-01",
      description: "Gips",
      unitCost: 80,
    });
    const withTrip = await seedJob(owner);
    await own.jobs.mileage.create({
      projectId: withTrip.projectId,
      date: "2026-12-01",
      km: 5,
    });
    for (const { projectId } of [withMaterial, withTrip]) {
      expect(
        await codeOf(
          own.projects.permanentDelete({
            id: projectId,
            confirmName: "Badeværelse Hansen",
          }),
        ),
      ).toBe("FORBIDDEN");
    }
  });
});

describe.skipIf(!enabled)("sager: fakturakladde og timeseddel", () => {
  it("bruger sagens betalingsfrist og fakturatekst; en skrevet note går forud", async () => {
    const owner = await seedAccount();
    const { clientId, projectId } = await seedJob(owner);
    const own = webCaller(owner);
    await db
      .update(projects)
      .set({ paymentTermsDays: 45, invoiceNote: "Rekvisition 1234" })
      .where(eq(projects.id, projectId));
    const draft = async (notes?: string) => {
      await seedEntry(owner, projectId, "2026-12-01", "1");
      const { invoice } = await own.jobs.invoicing.createDraft({
        projectId,
        mode: "time_and_materials",
        notes,
      });
      return invoice;
    };

    const first = await draft();
    expect(first.dueDate?.toISOString().slice(0, 10)).toBe(
      addDaysToDateStr(copenhagenToday(), 45),
    );
    expect(first.notes).toContain("Rekvisition 1234");

    const second = await draft("Aftalt på mødet");
    expect(second.notes).toContain("Aftalt på mødet");
    expect(second.notes).not.toContain("Rekvisition 1234");

    const entry = await seedEntry(owner, projectId, "2026-12-01", "1");
    const created = await own.invoices.create({
      clientId,
      amount: "520.00",
      issueDate: "2026-12-01",
      timeEntryIds: [entry.id],
    });
    expect(created.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-15");
    expect(created.notes).toBe("Rekvisition 1234");
  });

  it("tid og materialer: én kladde med tid, materialer og kørsel; kladden låser og frigiver posterne", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    await own.organization.setMileageRate({ ratePerKm: "2.00" });
    const e1 = await seedEntry(owner, projectId, "2026-12-01", "4");
    const e2 = await seedEntry(owner, projectId, "2026-12-03", "2.5");
    const material = await own.jobs.expenses.create({
      projectId,
      date: "2026-12-02",
      description: "Gips",
      quantity: 6,
      unitCost: 80,
      markupPercent: 25,
    });
    // Ikke fakturerbart materiale kommer ikke med
    await own.jobs.expenses.create({
      projectId,
      date: "2026-12-02",
      description: "Eget værktøj",
      unitCost: 500,
      billable: false,
    });
    const trip = await own.jobs.mileage.create({
      projectId,
      date: "2026-12-01",
      km: 42,
    });

    const preview = await own.jobs.invoicing.preview({
      projectId,
      mode: "time_and_materials",
    });
    // 4 × 520 + 2,5 × 520 + 6 × 100 + 42 × 2 = 2080 + 1300 + 600 + 84
    expect(preview.total).toBe(4064);

    const { invoice } = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "time_and_materials",
    });
    const lines = await db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id));
    expect(lines.map((l) => l.lineKind).sort()).toEqual([
      "material",
      "mileage",
      "time",
      "time",
    ]);
    expect(lines.find((l) => l.lineKind === "material")?.expenseId).toBe(
      material.id,
    );
    expect(invoice.amount).toBe("4064.00");
    expect(invoice.notes).toContain("Vestergade 12, 8000 Aarhus C");

    const billed = await db
      .select({ id: timeEntries.id, isBilled: timeEntries.isBilled })
      .from(timeEntries)
      .where(eq(timeEntries.invoiceId, invoice.id));
    expect(billed.map((b) => b.id).sort()).toEqual([e1.id, e2.id].sort());

    // Intet tilbage at fakturere, og det fakturerede materiale er låst
    expect(
      await codeOf(
        own.jobs.invoicing.createDraft({
          projectId,
          mode: "time_and_materials",
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(await codeOf(own.jobs.expenses.archive({ id: material.id }))).toBe(
      "BAD_REQUEST",
    );

    // Kladden slettes: materialer og kørsel kan faktureres igen
    await own.invoices.delete({ id: invoice.id });
    const [releasedExpense] = await db
      .select()
      .from(projectExpenses)
      .where(eq(projectExpenses.id, material.id));
    const [releasedTrip] = await db
      .select()
      .from(mileageEntries)
      .where(eq(mileageEntries.id, trip.id));
    expect(releasedExpense.invoiceId).toBeNull();
    expect(releasedTrip.invoiceId).toBeNull();
    const again = await own.jobs.invoicing.preview({
      projectId,
      mode: "time_and_materials",
    });
    expect(again.total).toBe(4064);
  });

  it("intern kunde: tiden kommer ikke med, og kladden kan stadig oprettes", async () => {
    const owner = await seedAccount();
    const { clientId, projectId } = await seedJob(owner);
    const own = webCaller(owner);
    const entry = await seedEntry(owner, projectId, "2026-12-01", "2");
    await own.jobs.expenses.create({
      projectId,
      date: "2026-12-02",
      description: "Gips",
      unitCost: 100,
    });
    await db
      .update(clients)
      .set({ defaultBillable: false })
      .where(eq(clients.id, clientId));

    const input = { projectId, mode: "time_and_materials" } as const;
    expect((await own.jobs.invoicing.preview(input)).total).toBe(100);
    const { invoice } = await own.jobs.invoicing.createDraft(input);
    expect(invoice.amount).toBe("100.00");
    const [row] = await db
      .select()
      .from(timeEntries)
      .where(eq(timeEntries.id, entry.id));
    expect(row.invoiceId).toBeNull();
  });

  it("fast pris og a conto rører ikke tidsposterne", async () => {
    const owner = await seedAccount();
    const { projectId } = await seedJob(owner, "45000");
    const own = webCaller(owner);
    const entry = await seedEntry(owner, projectId, "2026-12-01", "8");
    const { invoice } = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "fixed_price",
      onAccountAmount: "15000",
    });
    expect(invoice.amount).toBe("15000.00");
    const [row] = await db
      .select()
      .from(timeEntries)
      .where(eq(timeEntries.id, entry.id));
    expect(row.invoiceId).toBeNull();
    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoice.id));
    expect(inv.status).toBe("draft");
  });

  it("timeseddel: kunden skriver under via link, og godkendelsen står på fakturaen", async () => {
    const owner = await seedAccount();
    const member = await seedMember(owner);
    const { projectId } = await seedJob(owner);
    const own = webCaller(owner);
    await seedEntry(member, projectId, "2026-12-01", "7.5");
    await seedEntry(owner, projectId, "2026-12-01", "3");
    // Ikke-fakturerbar tur med adresser og en intern bemærkning som formål
    await own.jobs.mileage.create({
      projectId,
      date: "2026-12-02",
      fromAddress: "Værkstedet",
      toAddress: "Vestergade 12",
      km: "12",
      purpose: "Intern note om kunden",
      billable: false,
    });

    // Medlemmets timeseddel viser kun egne timer; ejerens alle
    const memberSheet = await webCaller(member).jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });
    expect(memberSheet.snapshot.totals.hours).toBe(7.5);
    const sheet = await own.jobs.timesheets.create({
      projectId,
      from: "2026-12-01",
      to: "2026-12-07",
    });
    expect(sheet.snapshot.totals.hours).toBe(10.5);
    expect(sheet.snapshot.siteAddress).toBe("Vestergade 12, 8000 Aarhus C");

    const { url } = await own.jobs.timesheets.createLink({ id: sheet.id });
    const token = url.split("/portal/timeseddel/")[1];
    const pub = deviceCaller(
      "web",
      `10.9.${Math.floor(Math.random() * 250)}.1`,
    );
    const shown = await pub.publicPortal.getJobTimesheet({ token });
    expect(shown.status).toBe("pending");
    expect(shown.snapshot.totals.hours).toBe(10.5);
    // Linket viser ruten, men aldrig formålet (det gemte snapshot har det)
    expect(sheet.snapshot.mileage[0].purpose).toBe("Intern note om kunden");
    expect(shown.snapshot.mileage[0].route).toBe("Værkstedet → Vestergade 12");
    expect(JSON.stringify(shown)).not.toContain("Intern note");

    // Ugyldig underskrift (markup) afvises
    expect(
      await codeOf(
        pub.publicPortal.signJobTimesheet({
          token,
          signerName: "Lone Hansen",
          signature: '<svg onload="x">',
        }),
      ),
    ).toBe("BAD_REQUEST");
    await pub.publicPortal.signJobTimesheet({
      token,
      signerName: "Lone Hansen",
      signature: "M 10 10 L 20 20 L 30 15",
    });
    expect(
      await codeOf(
        pub.publicPortal.signJobTimesheet({
          token,
          signerName: "Lone Hansen",
          signature: "M 10 10 L 60 40 L 90 10",
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(
      await codeOf(pub.publicPortal.getJobTimesheet({ token: "x".repeat(43) })),
    ).toBe("NOT_FOUND");

    // Underskrift på telefonen: medlemmets egen seddel
    const signed = await webCaller(member).jobs.timesheets.signOnDevice({
      id: memberSheet.id,
      signerName: "Lone Hansen",
      signature: "M 10 10 L 60 40",
    });
    expect(signed.signedVia).toBe("device");

    const { invoice } = await own.jobs.invoicing.createDraft({
      projectId,
      mode: "time_and_materials",
    });
    expect(invoice.notes).toContain("godkendt af Lone Hansen");
  });
});
