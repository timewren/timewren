/**
 * import.run, desktop 0.2.23: opgaver, regler, fakturalinjer og arkiverede
 * klippekort. Idempotent ved gentagelse; dry-run opretter intet.
 */

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  companyProfiles,
  deviceMatchRules,
  invoiceLines,
  invoices,
  prepaidPackages,
  tasks,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  deviceCaller,
  seedAccount,
  whileChanging,
} from "./fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedCompanyProfile(acc: Account) {
  await db.insert(companyProfiles).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Testfirma ApS",
    email: "faktura@testfirma.test",
  } as never);
}

function bundle() {
  return {
    clients: [
      {
        localId: "c-1",
        data: { name: "Importkunde", defaultHourlyRate: "600" },
      },
    ],
    projects: [
      {
        localId: "p-1",
        clientLocalId: "c-1",
        data: { name: "Importprojekt", hourlyRate: "800" },
      },
    ],
    prepaidPackages: [
      {
        localId: "k-1",
        clientLocalId: "c-1",
        isArchived: true,
        data: {
          name: "Gammelt kort",
          totalHours: 10,
          hourlyRate: 800,
          purchaseDate: "2026-01-01",
        },
      },
    ],
    tasks: [
      {
        localId: "t-1",
        projectLocalId: "p-1",
        data: { title: "Importeret opgave", status: "todo" as const },
      },
      { localId: "t-2", clientLocalId: "c-1", data: { title: "Kundeopgave" } },
    ],
    entries: [
      {
        localId: "e-1",
        projectLocalId: "p-1",
        clientLocalId: "c-1",
        taskLocalId: "t-1",
        data: { description: "Fakturapost 1", hours: 2, date: "2026-09-01" },
      },
      {
        localId: "e-2",
        projectLocalId: "p-1",
        clientLocalId: "c-1",
        data: { description: "Fakturapost 2", hours: 1, date: "2026-09-02" },
      },
      {
        localId: "e-3",
        projectLocalId: "p-1",
        clientLocalId: "c-1",
        prepaidLocalId: "k-1",
        data: { description: "Klippekortpost", hours: 1, date: "2026-09-03" },
      },
    ],
    rules: [
      {
        localId: "r-1",
        kind: "domain" as const,
        pattern: "www.importkunde.dk",
        clientLocalId: "c-1",
        usageCount: 4,
      },
      {
        localId: "r-2",
        kind: "repo" as const,
        pattern: "github.com/importkunde/web",
        projectLocalId: "p-1",
      },
    ],
    invoices: [
      {
        localId: "i-1",
        clientLocalId: "c-1",
        entryLocalIds: ["e-1", "e-2"],
        invoiceNumber: "L-7",
        paidDate: "2026-09-20",
        lines: [
          {
            description: "Udvikling",
            quantity: "2.00",
            unitPrice: "800.00",
            amount: "1600.00",
            entryLocalId: "e-1",
          },
          {
            description: "Møde",
            quantity: "1.00",
            unitPrice: "800.00",
            amount: "800.00",
            entryLocalId: "e-2",
          },
          {
            description: "Kørsel",
            // Tre decimaler: 0,33 × 450,45 ville give 148,65.
            quantity: "0.333",
            unitPrice: "450.45",
            amount: "150.00",
          },
        ],
        data: {
          amount: "2550.00",
          status: "paid" as const,
          issueDate: "2026-09-05",
          dueDate: "2026-09-19",
        },
      },
    ],
  };
}

describe.skipIf(!enabled)("import.run: opgaver, regler, linjer, kort", () => {
  it("importerer alt, og et gentaget kald opretter intet nyt", async () => {
    const acc = await seedAccount("solo");
    await seedCompanyProfile(acc);
    const api = deviceCaller().extension;

    const dry = await api.import.run({
      token: acc.token,
      dryRun: true,
      ...bundle(),
    });
    expect(dry.errors).toEqual([]);
    expect(dry.report.tasks).toMatchObject({ total: 2, created: 2 });
    expect(dry.report.rules).toMatchObject({ total: 2, created: 2 });
    expect(await db.$count(tasks, eq(tasks.organizationId, acc.orgId))).toBe(0);

    const res = await api.import.run({
      token: acc.token,
      dryRun: false,
      ...bundle(),
    });
    expect(res.errors).toEqual([]);
    expect(res.report.tasks).toMatchObject({ created: 2, failed: 0 });
    expect(res.report.rules).toMatchObject({ created: 2, failed: 0 });
    expect(res.report.invoices).toMatchObject({ created: 1, failed: 0 });

    // Opgaver på projekt og kunde; posten bærer sin opgave.
    const t1 = await db.query.tasks.findFirst({
      where: eq(tasks.id, res.ids.tasks["t-1"]),
    });
    expect(t1).toMatchObject({
      title: "Importeret opgave",
      projectId: res.ids.projects["p-1"],
      status: "todo",
    });
    const t2 = await db.query.tasks.findFirst({
      where: eq(tasks.id, res.ids.tasks["t-2"]),
    });
    expect(t2?.clientId).toBe(res.ids.clients["c-1"]);
    const e1 = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.id, res.ids.entries["e-1"]),
    });
    expect(e1?.taskId).toBe(res.ids.tasks["t-1"]);

    // Regler: domænet normaliseret, kunde/projekt koblet.
    const rules = await db.query.deviceMatchRules.findMany({
      where: and(
        eq(deviceMatchRules.organizationId, acc.orgId),
        eq(deviceMatchRules.userId, acc.userId),
      ),
    });
    expect(rules.map((r) => [r.kind, r.pattern]).sort()).toEqual([
      ["domain", "importkunde.dk"],
      ["repo", "github.com/importkunde/web"],
    ]);
    expect(rules.find((r) => r.kind === "repo")?.clientId).toBe(
      res.ids.clients["c-1"],
    );

    // Fakturaen: linjerne, posterne knyttet, betalt med rigtigt nummer.
    const invoiceId = res.ids.invoices["i-1"];
    const inv = await db.query.invoices.findFirst({
      where: eq(invoices.id, invoiceId),
    });
    expect(inv?.status).toBe("paid");
    expect(inv?.amount).toBe("2550.00");
    expect(inv?.invoiceNumber).not.toMatch(/^UDKAST|KLADDE/i);
    const lines = await db.query.invoiceLines.findMany({
      where: eq(invoiceLines.invoiceId, invoiceId),
      orderBy: [invoiceLines.sortOrder],
    });
    expect(lines.map((l) => [l.description, l.amount, l.timeEntryId])).toEqual([
      ["Udvikling", "1600.00", res.ids.entries["e-1"]],
      ["Møde", "800.00", res.ids.entries["e-2"]],
      ["Kørsel (0.333 × 450.45)", "150.00", null],
    ]);
    const billed = await db.query.timeEntries.findMany({
      where: eq(timeEntries.invoiceId, invoiceId),
      columns: { id: true, isBilled: true },
    });
    expect(billed.map((b) => b.id).sort()).toEqual(
      [res.ids.entries["e-1"], res.ids.entries["e-2"]].sort(),
    );

    // Det arkiverede kort er arkiveret, og posten er trukket på det først.
    const card = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, res.ids.prepaidPackages["k-1"]),
    });
    expect(card?.isArchived).toBe(true);
    const e3 = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.id, res.ids.entries["e-3"]),
    });
    expect(e3?.prepaidPackageId).toBe(card?.id);

    // Gentaget kald: intet nyt, kortet forbliver arkiveret (ingen toggle).
    const again = await api.import.run({
      token: acc.token,
      dryRun: false,
      ...bundle(),
    });
    expect(again.errors).toEqual([]);
    expect(again.report.tasks).toMatchObject({ created: 0, existing: 2 });
    expect(again.report.rules).toMatchObject({ created: 0, existing: 2 });
    expect(again.report.invoices).toMatchObject({ created: 0, existing: 1 });
    expect(await db.$count(tasks, eq(tasks.organizationId, acc.orgId))).toBe(2);
    expect(
      await db.$count(invoiceLines, eq(invoiceLines.invoiceId, invoiceId)),
    ).toBe(3);
    const cardAgain = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.id, res.ids.prepaidPackages["k-1"]),
    });
    expect(cardAgain?.isArchived).toBe(true);
  }, 120_000);

  it("en sendt faktura uden forfaldsdato følger projektets frist", async () => {
    const acc = await seedAccount("solo");
    await seedCompanyProfile(acc);
    const entry = (id: string, projectLocalId: string) => ({
      localId: id,
      projectLocalId,
      clientLocalId: "c-1",
      data: { description: id, hours: 1, date: "2026-09-01" },
    });
    const invoice = (
      id: string,
      entryLocalIds: string[],
      over: { dueDate?: string } = {},
    ) => ({
      localId: id,
      clientLocalId: "c-1",
      entryLocalIds,
      data: {
        amount: `${entryLocalIds.length * 800}.00`,
        status: "sent" as const,
        issueDate: "2026-09-05",
        ...over,
      },
    });
    const res = await deviceCaller().extension.import.run({
      token: acc.token,
      dryRun: false,
      clients: [
        { localId: "c-1", data: { name: "Importkunde", paymentTermsDays: 8 } },
      ],
      projects: [
        {
          localId: "p-1",
          clientLocalId: "c-1",
          data: { name: "Et", hourlyRate: "800", paymentTermsDays: 45 },
        },
        {
          localId: "p-2",
          clientLocalId: "c-1",
          data: { name: "To", hourlyRate: "800", paymentTermsDays: 60 },
        },
      ],
      entries: [
        entry("e-1", "p-1"),
        entry("e-2", "p-1"),
        entry("e-3", "p-1"),
        entry("e-4", "p-2"),
        entry("e-5", "p-1"),
      ],
      invoices: [
        invoice("uden linjer", ["e-1"]),
        {
          ...invoice("med linjer", ["e-2"]),
          lines: [
            {
              description: "Udvikling",
              quantity: "1.00",
              unitPrice: "800.00",
              amount: "800.00",
              entryLocalId: "e-2",
            },
          ],
        },
        invoice("to projekter", ["e-3", "e-4"]),
        invoice("egen dato", ["e-5"], { dueDate: "2026-09-30" }),
      ],
    });
    expect(res.errors).toEqual([]);

    const stored = await db.query.invoices.findMany({
      where: eq(invoices.organizationId, acc.orgId),
      columns: { id: true, status: true, dueDate: true },
    });
    const due = Object.fromEntries(
      Object.entries(res.ids.invoices).map(([localId, id]) => {
        const row = stored.find((r) => r.id === id);
        return [
          localId,
          [row?.status, row?.dueDate?.toISOString().slice(0, 10)],
        ];
      }),
    );
    expect(due).toEqual({
      "uden linjer": ["sent", "2026-10-20"],
      "med linjer": ["sent", "2026-10-20"],
      // Kundens 8 dage
      "to projekter": ["sent", "2026-09-13"],
      "egen dato": ["sent", "2026-09-30"],
    });
  }, 120_000);

  it.each([
    { name: "uden linjer", withLine: false },
    { name: "med linjer", withLine: true },
  ])(
    "en post, der flyttes imens, giver det nye projekts frist: $name",
    async ({ withLine }) => {
      const acc = await seedAccount("solo");
      await seedCompanyProfile(acc);
      const api = deviceCaller().extension.import;
      const base = { token: acc.token, dryRun: false };
      const project = (id: string, paymentTermsDays: number) => ({
        localId: id,
        clientLocalId: "c-1",
        data: { name: id, hourlyRate: "800", paymentTermsDays },
      });
      const { ids } = await api.run({
        ...base,
        clients: [
          {
            localId: "c-1",
            data: { name: "Importkunde", paymentTermsDays: 8 },
          },
        ],
        projects: [project("p-1", 45), project("p-2", 60)],
        entries: [
          {
            localId: "e-1",
            projectLocalId: "p-1",
            clientLocalId: "c-1",
            data: { description: "Tid", hours: 1, date: "2026-09-01" },
          },
        ],
      });
      const line = {
        description: "Tid",
        quantity: "1.00",
        unitPrice: "800.00",
        amount: "800.00",
        entryLocalId: "e-1",
      };
      const result = await whileChanging(
        ids.entries["e-1"],
        { projectId: ids.projects["p-2"] },
        () =>
          api.run({
            ...base,
            invoices: [
              {
                localId: "i-1",
                clientLocalId: "c-1",
                entryLocalIds: ["e-1"],
                data: {
                  amount: "800.00",
                  status: "sent",
                  issueDate: "2026-09-05",
                },
                ...(withLine && { lines: [line] }),
              },
            ],
          }),
      );
      expect(result).toMatchObject({
        status: "fulfilled",
        value: { errors: [] },
      });
      const [row] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.organizationId, acc.orgId));
      expect(row.status).toBe("sent");
      expect(row.dueDate?.toISOString().slice(0, 10)).toBe("2026-11-04");
      const entry = await db.query.timeEntries.findFirst({
        where: eq(timeEntries.id, ids.entries["e-1"]),
      });
      expect(entry?.invoiceId).toBe(row.id);
    },
    120_000,
  );

  it("afviser linjer, der ikke summerer til beløbet, og regler uden mål", async () => {
    const acc = await seedAccount("solo");
    await seedCompanyProfile(acc);
    const api = deviceCaller().extension;
    const b = bundle();
    b.invoices[0].data.amount = "2000.00";
    const rules = [
      ...b.rules,
      { localId: "r-3", kind: "app" as const, pattern: "Spotify" },
    ];
    const res = await api.import.run({
      token: acc.token,
      dryRun: true,
      ...b,
      rules,
    });
    expect(res.errors).toEqual([
      {
        entity: "rule",
        localId: "r-3",
        message: "En regel skal pege på et projekt eller en kunde",
      },
      {
        entity: "invoice",
        localId: "i-1",
        message: "Linjernes sum (2550.00) er ikke fakturaens beløb (2000.00)",
      },
    ]);
  });
});
