/** Dates, amounts and statuses in an imported file are read, or the row is reported. */
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  invoices,
  prepaidPackages,
  projects,
  tasks,
} from "@/lib/db/schema";
import { seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const day = (date: Date | null | undefined) =>
  date?.toISOString().slice(0, 10) ?? null;

async function setup() {
  const acc = await seedAccount();
  await db.insert(clients).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Acme",
  } as never);
  return { acc, api: webCaller(acc) };
}

describe.skipIf(!enabled)("import of dates, amounts and statuses", () => {
  it("reads Danish invoices", async () => {
    const { acc, api } = await setup();
    const result = await api.dataExport.bulkImportInvoices({
      entries: [
        {
          invoiceNumber: "2001",
          clientName: "Acme",
          amount: "1.000,00",
          status: "Betalt",
          issueDate: "05-11-2026",
          dueDate: "19-11-2026",
          paidDate: "06.11.2026",
        },
      ],
    });
    expect(result).toEqual({ imported: 1, skipped: 0, errors: [] });
    const [row] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.organizationId, acc.orgId));
    expect(row).toMatchObject({ amount: "1000.00", status: "paid" });
    expect([row.issueDate, row.dueDate, row.paidDate].map(day)).toEqual([
      "2026-11-05",
      "2026-11-19",
      "2026-11-06",
    ]);
  });

  it("reports what cannot be read, and saves none of it", async () => {
    const { acc, api } = await setup();
    const ok = {
      clientName: "Acme",
      amount: "1000.00",
      status: "paid",
      issueDate: "2026-11-05",
    };
    const result = await api.dataExport.bulkImportInvoices({
      entries: [
        { ...ok, invoiceNumber: "3001", issueDate: "05/11/2026" },
        { ...ok, invoiceNumber: "3002", dueDate: "05/11/2026" },
        { ...ok, invoiceNumber: "3003", paidDate: "31-02-2026" },
        { ...ok, invoiceNumber: "3004", amount: "1.000" },
        { ...ok, invoiceNumber: "3005", status: "Bezahlt" },
        { ...ok, invoiceNumber: "3006" },
      ],
    });
    expect(result.imported).toBe(1);
    expect(result.errors).toHaveLength(5);
    for (const [i, value] of [
      "05/11/2026",
      "05/11/2026",
      "31-02-2026",
      "1.000",
      "Bezahlt",
    ].entries()) {
      expect(result.errors[i]).toContain(`300${i + 1}`);
      expect(result.errors[i]).toContain(value);
    }
    const saved = await db
      .select({ number: invoices.invoiceNumber })
      .from(invoices)
      .where(eq(invoices.organizationId, acc.orgId));
    expect(saved).toEqual([{ number: "3006" }]);
  });

  it("does not take the day first for a user in English", async () => {
    const { acc } = await setup();
    const api = webCaller(acc, new Headers({ cookie: "locale=en" }));
    const entry = { clientName: "Acme", amount: "1000.00", status: "paid" };
    const result = await api.dataExport.bulkImportInvoices({
      entries: [
        { ...entry, invoiceNumber: "4001", issueDate: "05-11-2026" },
        { ...entry, invoiceNumber: "4002", issueDate: "15-11-2026" },
      ],
    });
    expect(result.imported).toBe(1);
    expect(result.errors).toEqual([
      expect.stringMatching(/^Invoice 4001: .*05-11-2026/),
    ]);
  });

  it("reads the prices of projects", async () => {
    const { acc, api } = await setup();
    const result = await api.dataExport.bulkImportProjects({
      entries: [
        {
          name: "Ny side",
          clientName: "Acme",
          hourlyRate: "750,00 kr",
          fixedPrice: "1.000,00",
        },
        { name: "Uklar", clientName: "Acme", hourlyRate: "1.000" },
      ],
    });
    expect(result.imported).toBe(1);
    expect(result.errors).toEqual([expect.stringContaining("1.000")]);
    const saved = await db
      .select()
      .from(projects)
      .where(eq(projects.organizationId, acc.orgId));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      hourlyRate: "750.00",
      fixedPrice: "1000.00",
    });
  });

  it("reads the hourly rate of clients, also in the preview", async () => {
    const { acc, api } = await setup();
    const file = {
      entries: [
        { name: "Eksport", defaultHourlyRate: "750,00 kr" },
        { name: "Uklar", defaultHourlyRate: "1.000" },
        { name: "Uden", defaultHourlyRate: "" },
      ],
    };
    const unclear = [expect.stringMatching(/^Uklar: .*1\.000/)];
    const preview = await api.dataExport.previewBulkClients(file);
    expect(preview.newClients.map((c) => c.name)).toEqual(["Eksport", "Uden"]);
    expect(preview.errors).toEqual(unclear);

    const result = await api.dataExport.bulkImportClients({
      ...file,
      newClients: preview.newClients.map((c) => c.key),
    });
    expect(result).toMatchObject({ imported: 2, skipped: 0, errors: unclear });
    const saved = await db
      .select({ name: clients.name, rate: clients.defaultHourlyRate })
      .from(clients)
      .where(eq(clients.organizationId, acc.orgId));
    expect(saved).toHaveLength(3);
    expect(saved).toEqual(
      expect.arrayContaining([
        { name: "Eksport", rate: "750.00" },
        { name: "Uden", rate: null },
      ]),
    );
  });

  it("only reports an unclear rate when the client is to be created", async () => {
    const { api } = await setup();
    const file = {
      entries: [
        // Already there, so the row is skipped whatever its rate
        { name: "Acme", defaultHourlyRate: "1.000" },
        { name: "Birk", defaultHourlyRate: "2.000" },
        { name: "Birk", defaultHourlyRate: "750" },
        { name: "Uklar", defaultHourlyRate: "3.000" },
      ],
    };
    const birk = expect.stringMatching(/^Birk: .*2\.000/);
    const uklar = expect.stringMatching(/^Uklar: .*3\.000/);
    const preview = await api.dataExport.previewBulkClients(file);
    expect(preview.newClients.map((c) => c.name)).toEqual(["Birk"]);
    expect(preview.existingClients).toBe(1);
    expect(preview.errors).toEqual([uklar, birk]);

    const run = (newClients: string[]) =>
      api.dataExport.bulkImportClients({ ...file, newClients });
    // Uklar could not be chosen, so its row is reported all the same
    expect(await run([])).toMatchObject({
      imported: 0,
      omittedClients: [{ name: "Birk" }],
      errors: [uklar],
    });
    expect(await run(preview.newClients.map((c) => c.key))).toMatchObject({
      imported: 1,
      skipped: 1,
      omittedClients: [],
      errors: [uklar, birk],
    });
  });

  it("skips saved packages when a corrected file is imported again", async () => {
    const { acc, api } = await setup();
    const pack = {
      name: "Klip",
      clientName: "Acme",
      totalHours: "10",
      hourlyRate: "1000",
      purchaseDate: "05-11-2026",
    };
    const run = (last: string, skipDuplicates = true) =>
      api.dataExport.bulkImportPrepaidPackages({
        // Two equal rows are two packages, and the last one is corrected
        entries: [pack, pack, { ...pack, purchaseDate: last }],
        skipDuplicates,
      });
    const first = await run("06/11/2026");
    expect(first).toMatchObject({ imported: 2, skipped: 0 });
    expect(first.errors).toHaveLength(1);
    // Hours used since then do not make it another package
    await db
      .update(prepaidPackages)
      .set({ usedHours: "4.00", remainingHours: "6.00" })
      .where(eq(prepaidPackages.organizationId, acc.orgId));

    expect(await run("06-11-2026")).toEqual({
      imported: 1,
      skipped: 2,
      errors: [],
    });
    expect(await run("06-11-2026")).toMatchObject({ imported: 0, skipped: 3 });
    // The same day with other hours is another package
    const other = await api.dataExport.bulkImportPrepaidPackages({
      entries: [{ ...pack, totalHours: "20" }],
    });
    expect(other).toMatchObject({ imported: 1, skipped: 0 });
    expect(await run("06-11-2026", false)).toMatchObject({ imported: 3 });
  });

  it("skips saved tasks when a corrected file is imported again", async () => {
    const { acc, api } = await setup();
    const task = { title: "Møde", clientName: "Acme", deadline: "05-11-2026" };
    const run = (last: string, skipDuplicates = true) =>
      api.dataExport.bulkImportTasks({
        entries: [task, task, { ...task, deadline: last }],
        skipDuplicates,
      });
    const first = await run("06/11/2026");
    expect(first).toMatchObject({ imported: 2, skipped: 0 });
    expect(first.errors).toHaveLength(1);
    await db
      .update(tasks)
      .set({ status: "done" })
      .where(eq(tasks.organizationId, acc.orgId));

    expect(await run("06-11-2026")).toEqual({
      imported: 1,
      skipped: 2,
      errors: [],
    });
    // Another description is another task
    const other = await api.dataExport.bulkImportTasks({
      entries: [{ ...task, description: "Med noter" }],
    });
    expect(other).toMatchObject({ imported: 1, skipped: 0 });
    expect(await run("06-11-2026", false)).toMatchObject({ imported: 3 });
  });

  it("skips a saved task that only has a project", async () => {
    const { acc, api } = await setup();
    const [client] = await db
      .select()
      .from(clients)
      .where(eq(clients.organizationId, acc.orgId));
    const [project] = await db
      .insert(projects)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId: client.id,
        name: "Web",
      })
      .returning();
    // As the browser extension saves it: a project, no client and empty notes
    await db.insert(tasks).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      title: "Ring ",
      description: "",
      projectId: project.id,
    });
    const run = (clientName: string) =>
      api.dataExport.bulkImportTasks({
        entries: [{ title: "Ring", projectName: "Web", clientName }],
      });
    expect(await run("")).toEqual({ imported: 0, skipped: 1, errors: [] });
    expect(await run("Acme")).toEqual({ imported: 0, skipped: 1, errors: [] });
  });

  it("finds the project of a task by its name and client", async () => {
    const { acc, api } = await setup();
    const own = { userId: acc.userId, organizationId: acc.orgId };
    await db.insert(clients).values({ ...own, name: "Birk" });
    const saved = await db
      .select()
      .from(clients)
      .where(eq(clients.organizationId, acc.orgId));
    const id = Object.fromEntries(saved.map((c) => [c.name, c.id]));
    const made = await db
      .insert(projects)
      .values([
        { ...own, name: "Website", clientId: id.Acme },
        { ...own, name: "Website", clientId: id.Birk },
        { ...own, name: "App", clientId: id.Birk },
      ])
      .returning();
    const task = { title: "Ring", projectName: "Website" };
    const run = () =>
      api.dataExport.bulkImportTasks({
        entries: [
          { ...task, clientName: "Acme" },
          { ...task, clientName: "Birk" },
          { ...task, title: "Uden" },
          { ...task, title: "Fremmed", projectName: "App", clientName: "Acme" },
        ],
      });
    const errors = [
      expect.stringMatching(/^Uden: .*Website/),
      expect.stringMatching(/^Fremmed: .*App.*Acme/),
    ];
    expect(await run()).toEqual({ imported: 2, skipped: 0, errors });
    expect(await run()).toEqual({ imported: 0, skipped: 2, errors });
    const rows = await db
      .select({ projectId: tasks.projectId, clientId: tasks.clientId })
      .from(tasks)
      .where(eq(tasks.organizationId, acc.orgId));
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining(
        made
          .slice(0, 2)
          .map((p) => ({ projectId: p.id, clientId: p.clientId })),
      ),
    );
  });

  it("follows the language of the page, and reads minutes as other numbers", async () => {
    const { acc, api } = await setup();
    const entry = { deadline: "05-11-2026" };
    const result = await api.dataExport.bulkImportTasks({
      entries: [
        { ...entry, title: "Side" },
        { title: "Minutter", estimatedMinutes: "90,00" },
        { title: "Uklar", estimatedMinutes: "1.200" },
      ],
      locale: "en",
    });
    expect(result.errors).toEqual([
      expect.stringMatching(/^Side: .*05-11-2026/),
      expect.stringMatching(/^Uklar: .*1\.200/),
    ]);
    const saved = await db
      .select({ title: tasks.title, minutes: tasks.estimatedMinutes })
      .from(tasks)
      .where(eq(tasks.organizationId, acc.orgId));
    expect(saved).toEqual([{ title: "Minutter", minutes: 90 }]);
  });

  it("reads prepaid packages and task deadlines the same way", async () => {
    const { acc, api } = await setup();
    const pack = {
      name: "Klip",
      clientName: "Acme",
      totalHours: "10,5",
      usedHours: "0,5",
      hourlyRate: "1.000,00",
      purchaseDate: "05-11-2026",
      expiryDate: "05.11.2027",
    };
    const packs = await api.dataExport.bulkImportPrepaidPackages({
      entries: [
        pack,
        { ...pack, name: "Pris", hourlyRate: "1.000" },
        { ...pack, name: "Dato", purchaseDate: "05/11/2026" },
      ],
    });
    expect(packs.imported).toBe(1);
    expect(packs.errors).toHaveLength(2);
    const saved = await db
      .select()
      .from(prepaidPackages)
      .where(eq(prepaidPackages.organizationId, acc.orgId));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      totalHours: "10.50",
      usedHours: "0.50",
      remainingHours: "10.00",
      hourlyRate: "1000.00",
      totalValue: "10500.00",
    });
    expect([saved[0].purchaseDate, saved[0].expiryDate].map(day)).toEqual([
      "2026-11-05",
      "2027-11-05",
    ]);

    const result = await api.dataExport.bulkImportTasks({
      entries: [
        { title: "Læst", deadline: "05-11-2026" },
        { title: "Uklar", deadline: "05/11/2026" },
      ],
    });
    expect(result.imported).toBe(1);
    expect(result.errors).toHaveLength(1);
    const [task] = await db
      .select()
      .from(tasks)
      .where(eq(tasks.organizationId, acc.orgId));
    expect(task.title).toBe("Læst");
    expect(day(task.deadline)).toBe("2026-11-05");
  });
});
