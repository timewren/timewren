/**
 * import.run, fakturaer: importen afbrydes i hvert trin af en ægte fejl i
 * databasen og køres igen. Der må kun komme én faktura med al sin tid, sin
 * frist og det næste nummer, og en færdig import må ikke ændres igen.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  deviceImportMap,
  invoiceLines,
  invoices,
  timeEntries,
} from "@/lib/db/schema";
import { appRouter } from "@/lib/trpc/routers";
import {
  type Account,
  deviceCaller,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "./fixture";

const enabled = process.env.TT_DB_TESTS === "1";

const out = vi.hoisted(() => ({ webhook: vi.fn(), firstInvoice: vi.fn() }));
vi.mock("@/lib/webhooks/events", () => ({ emitWebhookEvent: out.webhook }));
vi.mock("@/lib/invoices/draft-steps", async (original) => ({
  ...(await original<typeof import("@/lib/invoices/draft-steps")>()),
  sendFirstInvoiceMilestone: out.firstInvoice,
}));

/** Trin → [tidspunkt og tabel, betingelse]. `$org` er organisationen. */
const STEPS = {
  "fakturaen gemmes": [
    "BEFORE INSERT ON invoices",
    "NEW.organization_id = $org",
  ],
  "tiden markeres": [
    "BEFORE UPDATE ON time_entries",
    "NEW.organization_id = $org",
  ],
  "linjerne gemmes": [
    "BEFORE INSERT ON invoice_lines",
    "EXISTS (SELECT 1 FROM invoices i WHERE i.id = NEW.invoice_id AND i.organization_id = $org)",
  ],
  "koblingen gemmes": [
    "BEFORE INSERT ON device_import_map",
    "NEW.organization_id = $org AND NEW.entity = 'invoice'",
  ],
  "manglende status noteres": [
    "BEFORE INSERT ON device_import_map",
    "NEW.organization_id = $org AND NEW.entity = 'invoice_pending'",
  ],
  "det hele gemmes": [
    "AFTER INSERT ON device_import_map DEFERRABLE INITIALLY DEFERRED",
    "NEW.organization_id = $org AND NEW.entity = 'invoice'",
  ],
  "fakturaen udstedes": [
    "BEFORE UPDATE ON invoices",
    "NEW.organization_id = $org AND OLD.status = 'draft' AND NEW.status = 'sent'",
  ],
  "fakturaen bliver forfalden": [
    "BEFORE UPDATE ON invoices",
    "NEW.organization_id = $org AND OLD.status = 'sent' AND NEW.status = 'overdue'",
  ],
  "fakturaen bliver betalt": [
    "BEFORE UPDATE ON invoices",
    "NEW.organization_id = $org AND OLD.status <> 'paid' AND NEW.status = 'paid'",
  ],
  "status noteres som sat": [
    "BEFORE DELETE ON device_import_map",
    "OLD.organization_id = $org AND OLD.entity = 'invoice_pending'",
  ],
} as const;
type Step = keyof typeof STEPS;
type Status = "draft" | "sent" | "paid" | "overdue";

/** Efter disse trin er fakturaen gemt; de øvrige ruller det hele tilbage. */
const AFTER_SAVE: Step[] = [
  "fakturaen udstedes",
  "fakturaen bliver forfalden",
  "fakturaen bliver betalt",
  "status noteres som sat",
];

function stepsOf(status: Status, withLines: boolean, dueDate?: string): Step[] {
  const steps: Step[] = [
    "fakturaen gemmes",
    "tiden markeres",
    "koblingen gemmes",
    "det hele gemmes",
  ];
  if (withLines) steps.push("linjerne gemmes");
  if (status === "draft") return steps;
  steps.push("manglende status noteres", "status noteres som sat");
  // Uden frist er den en kladde, til fristen er regnet ud fra dens tid.
  if (withLines || !dueDate) steps.push("fakturaen udstedes");
  if ((withLines || !dueDate) && status === "overdue")
    steps.push("fakturaen bliver forfalden");
  if (status === "paid") steps.push("fakturaen bliver betalt");
  return steps;
}

const cleanUp: Array<() => Promise<unknown>> = [];

/** Kører `action` i databasen i det valgte trin, kun for kontoens org. */
async function atStep(acc: Account, step: Step, action: string) {
  const name = `at_step_${randomUUID().replaceAll("-", "")}`;
  const [when, condition] = STEPS[step];
  const own = condition.replaceAll("$org", `'${acc.orgId}'`);
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF ${own} THEN ${action} END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$`),
  );
  const drop = () =>
    db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}() CASCADE`));
  cleanUp.push(drop);
  const kind = when.includes("DEFERRED") ? "CONSTRAINT TRIGGER" : "TRIGGER";
  await db.execute(
    sql.raw(
      `CREATE ${kind} ${name} ${when} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    ),
  );
  return drop;
}

/** Forbindelsen afbrydes i trinnet, som når databasen genstarter. */
const interrupt = (acc: Account, step: Step) =>
  atStep(acc, step, "RAISE EXCEPTION 'afbrudt' USING ERRCODE = '57P01';");

async function world(projectTerms?: number) {
  const acc = await seedAccount("solo");
  await seedCompanyProfile(acc);
  const api = deviceCaller().extension.import;
  const entry = (localId: string) => ({
    localId,
    projectLocalId: "p-1",
    clientLocalId: "c-1",
    data: { description: localId, hours: 1, date: "2026-09-01" },
  });
  const base = await api.run({
    token: acc.token,
    dryRun: false,
    clients: [
      { localId: "c-1", data: { name: "Testkunde", paymentTermsDays: 8 } },
      { localId: "c-2", data: { name: "En anden kunde" } },
    ],
    projects: [
      {
        localId: "p-1",
        clientLocalId: "c-1",
        data: {
          name: "Projekt",
          hourlyRate: "800",
          paymentTermsDays: projectTerms,
        },
      },
    ],
    entries: [entry("e-1"), entry("e-2")],
  });
  expect(base.errors).toEqual([]);
  out.webhook.mockClear();
  const run = (list: ReturnType<typeof invoice>[], dryRun = false) =>
    api.run({ token: acc.token, dryRun, invoices: list });
  return { acc, run, entries: base.ids.entries };
}

function invoice(
  opts: { status?: Status; withLines?: boolean; dueDate?: string } = {},
) {
  const { status = "sent", withLines, dueDate } = opts;
  const line = (entryLocalId: string) => ({
    description: entryLocalId,
    quantity: "1.00",
    unitPrice: "800.00",
    amount: "800.00",
    entryLocalId,
  });
  return {
    localId: "i-1",
    clientLocalId: "c-1",
    entryLocalIds: ["e-1", "e-2"],
    invoiceNumber: "L-1" as string | undefined,
    ...(status === "paid" && { paidDate: "2026-09-15" }),
    ...(withLines && { lines: [line("e-1"), line("e-2")] }),
    data: {
      amount: "1600.00",
      status,
      issueDate: "2026-09-05",
      ...(dueDate && { dueDate }),
    },
  };
}

const creditNote = {
  localId: "i-2",
  clientLocalId: "c-1",
  entryLocalIds: [],
  invoiceNumber: "L-2",
  creditNoteForLocalId: "i-1",
  data: {
    amount: "-1600.00",
    status: "paid" as const,
    issueDate: "2026-09-06",
  },
};

/** Alt, importen har gemt om organisationens fakturaer. */
async function stored(acc: Account) {
  const rows = await db
    .select()
    .from(invoices)
    .where(eq(invoices.organizationId, acc.orgId))
    .orderBy(asc(invoices.createdAt), asc(invoices.id));
  const ids = rows.map((row) => row.id);
  return {
    invoices: rows,
    lines: ids.length
      ? await db
          .select()
          .from(invoiceLines)
          .where(inArray(invoiceLines.invoiceId, ids))
          .orderBy(asc(invoiceLines.sortOrder), asc(invoiceLines.id))
      : [],
    time: await db
      .select({
        invoiceId: timeEntries.invoiceId,
        isBilled: timeEntries.isBilled,
      })
      .from(timeEntries)
      .where(eq(timeEntries.organizationId, acc.orgId))
      .orderBy(asc(timeEntries.id)),
    links: await db
      .select({
        entity: deviceImportMap.entity,
        serverId: deviceImportMap.serverId,
      })
      .from(deviceImportMap)
      .where(
        and(
          eq(deviceImportMap.organizationId, acc.orgId),
          inArray(deviceImportMap.entity, ["invoice", "invoice_pending"]),
        ),
      )
      .orderBy(asc(deviceImportMap.entity), asc(deviceImportMap.localId)),
  };
}

const events = (type: string) =>
  out.webhook.mock.calls.filter(([e]) => e.eventType === type);
const createdEvents = () => events("invoice.created");
const numberOf = (row: { invoiceNumber: string }) =>
  Number(/(\d+)$/.exec(row.invoiceNumber)?.[1]);
const billedOn = (invoiceId: string) => [
  { invoiceId, isBilled: true },
  { invoiceId, isBilled: true },
];
const unbilled = [
  { invoiceId: null, isBilled: false },
  { invoiceId: null, isBilled: false },
];

beforeEach(() => {
  out.webhook.mockReset();
  out.firstInvoice.mockReset();
});
afterEach(async () => {
  for (const drop of cleanUp.splice(0)) await drop();
});

const shapes: Array<{
  status: Status;
  dueDate?: string;
  projectTerms?: number;
}> = [
  { status: "sent" },
  { status: "sent", projectTerms: 45 },
  { status: "paid", projectTerms: 45 },
  { status: "overdue", projectTerms: 45 },
  { status: "draft", projectTerms: 45 },
  { status: "sent", dueDate: "2026-09-20" },
  { status: "paid", dueDate: "2026-09-20" },
  { status: "overdue", dueDate: "2026-09-20" },
  { status: "draft", dueDate: "2026-09-20" },
];
const cases = shapes.flatMap((shape) =>
  [false, true].flatMap((withLines) =>
    stepsOf(shape.status, withLines, shape.dueDate).map((step) => ({
      ...shape,
      withLines,
      step,
      name: `${step}: ${shape.status}, ${withLines ? "med" : "uden"} linjer, ${shape.projectTerms ? "projektets" : shape.dueDate ? "med" : "uden"} frist`,
    })),
  ),
);

describe.skipIf(!enabled)("import.run afbrudt", () => {
  it.each(cases)(
    "$name",
    async ({ status, withLines, dueDate, projectTerms, step }) => {
      const { acc, run } = await world(projectTerms);
      const local = [invoice({ status, withLines, dueDate })];
      const drop = await interrupt(acc, step);

      const first = await run(local);
      expect(first.report.invoices.failed).toBe(1);
      const between = await stored(acc);
      if (AFTER_SAVE.includes(step)) {
        expect(between.invoices).toHaveLength(1);
        expect(between.time).toEqual(billedOn(between.invoices[0].id));
        // Appen lader kun brugeren importere, når dry-run finder noget nyt.
        const missing = step !== "status noteres som sat";
        expect((await run(local, true)).report.invoices).toEqual({
          total: 1,
          created: missing ? 1 : 0,
          existing: missing ? 0 : 1,
          failed: 0,
        });
        expect(await stored(acc)).toEqual(between);
      } else {
        // Intet er gemt, og ingen har fået besked om det.
        expect(between).toEqual({
          invoices: [],
          lines: [],
          time: unbilled,
          links: [],
        });
        expect(out.webhook).not.toHaveBeenCalled();
        expect(out.firstInvoice).not.toHaveBeenCalled();
      }
      await drop();

      const second = await run(local);
      expect(second.errors).toEqual([]);
      const after = await stored(acc);
      expect(after.invoices).toHaveLength(1);
      const [saved] = after.invoices;
      expect(second.ids.invoices["i-1"]).toBe(saved.id);
      expect(saved).toMatchObject({ status, amount: "1600.00" });
      const due = dueDate ?? (projectTerms ? "2026-10-20" : "2026-09-13");
      expect(saved.dueDate?.toISOString().slice(0, 10)).toBe(due);
      expect(after.time).toEqual(billedOn(saved.id));
      expect(after.lines).toHaveLength(withLines ? 2 : 0);
      expect(after.links).toEqual([{ entity: "invoice", serverId: saved.id }]);
      expect(createdEvents()).toHaveLength(1);
      const [created] = createdEvents()[0];
      expect(created.eventId).toBe(saved.id);
      expect(created.data.invoice.dueDate?.toISOString().slice(0, 10)).toBe(
        due,
      );
      // En kladde udstedes bagefter; ellers oprettes den med sin status.
      const issued = status !== "draft" && (withLines || !dueDate);
      expect(events("invoice.sent")).toHaveLength(issued ? 1 : 0);
      expect(out.firstInvoice).toHaveBeenCalledTimes(1);

      for (const dryRun of [true, false]) {
        const third = await run(local, dryRun);
        expect(third.errors).toEqual([]);
        expect(third.report.invoices).toMatchObject({
          created: 0,
          existing: 1,
        });
      }
      expect(await stored(acc)).toEqual(after);

      // Nummerrækken: importens faktura fik 1, og den næste får det næste.
      const web = webCaller(acc).invoices;
      const next = await web.create({
        clientId: saved.clientId,
        amount: "100",
        status: "sent",
        issueDate: "2026-09-07",
      });
      expect(numberOf(next)).toBe(status === "draft" ? 1 : 2);
      expect(await web.numberSeriesAudit()).toMatchObject({
        min: 1,
        gapCount: 0,
      });
    },
    60_000,
  );

  it.each([
    "fakturaen gemmes",
    "koblingen gemmes",
    "det hele gemmes",
    "fakturaen bliver betalt",
  ] as const)(
    "kreditnota: %s",
    async (step) => {
      const { acc, run } = await world();
      const original = invoice({ dueDate: "2026-09-20" });
      expect((await run([original])).errors).toEqual([]);
      const before = await stored(acc);
      out.webhook.mockClear();
      const drop = await interrupt(acc, step);

      const first = await run([original, creditNote]);
      expect(first.report.invoices.failed).toBe(1);
      expect(await stored(acc)).toEqual(before);
      expect(out.webhook).not.toHaveBeenCalled();
      await drop();

      expect((await run([original, creditNote])).errors).toEqual([]);
      const after = await stored(acc);
      expect(after.invoices).toHaveLength(2);
      const saved = after.invoices.find((row) => row.kind === "invoice");
      const credit = after.invoices.find((row) => row.kind === "credit_note");
      expect(credit).toMatchObject({
        amount: "-1600.00",
        relatedInvoiceId: saved?.id,
      });
      expect(after.invoices.map(numberOf).sort()).toEqual([1, 2]);
      expect(after.time).toEqual(billedOn(saved?.id ?? ""));
      expect(createdEvents()).toHaveLength(1);

      expect((await run([original, creditNote])).errors).toEqual([]);
      expect(await stored(acc)).toEqual(after);
    },
    60_000,
  );

  it("en faktura, der er rullet tilbage, bliver ikke koblet", async () => {
    const { acc, run } = await world();
    const local = [{ ...invoice({ status: "draft" }), entryLocalIds: [] }];
    const transaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation(((
      ...[body, config]: Parameters<typeof transaction>
    ) =>
      transaction(async (tx) => {
        const insert = tx.insert.bind(tx);
        tx.insert = ((table: typeof deviceImportMap) => {
          if (table === deviceImportMap) {
            void tx
              .delete(invoices)
              .where(eq(invoices.organizationId, acc.orgId))
              .execute();
          }
          return insert(table);
        }) as typeof tx.insert;
        return body(tx);
      }, config)) as typeof db.transaction);
    cleanUp.push(async () => spy.mockRestore());

    const first = await run(local);
    expect(first.report.invoices).toMatchObject({ created: 0, failed: 1 });
    expect(await stored(acc)).toMatchObject({ invoices: [], links: [] });
    spy.mockRestore();

    expect((await run(local)).errors).toEqual([]);
    expect((await stored(acc)).invoices).toHaveLength(1);
  }, 60_000);

  it("går svaret tabt, efter at fakturaen er gemt, kommer der ikke en til", async () => {
    const { acc, run } = await world();
    const local = [invoice({ status: "paid", withLines: true })];
    const transaction = db.transaction.bind(db);
    let lost = false;
    const spy = vi.spyOn(db, "transaction").mockImplementation((async (
      ...args: Parameters<typeof transaction>
    ) => {
      const result = await transaction(...args);
      if (!lost && (await stored(acc)).invoices.length) {
        lost = true;
        throw new Error("svaret gik tabt");
      }
      return result;
    }) as typeof db.transaction);
    cleanUp.push(async () => spy.mockRestore());

    const first = await run(local);
    expect(lost).toBe(true);
    expect(first.report.invoices).toMatchObject({ created: 0, failed: 1 });
    const between = await stored(acc);
    expect(between.invoices).toMatchObject([{ status: "draft" }]);
    expect(between.links).toHaveLength(2);

    expect((await run(local, true)).report.invoices.created).toBe(1);
    expect((await run(local)).errors).toEqual([]);
    const after = await stored(acc);
    expect(after.invoices).toMatchObject([
      { id: between.invoices[0].id, status: "paid" },
    ]);
    expect(after.time).toEqual(billedOn(after.invoices[0].id));
    expect(after.lines).toHaveLength(2);
    // Webhooken kan gå tabt her, men den sendes aldrig to gange.
    expect(createdEvents().length).toBeLessThanOrEqual(1);
  }, 60_000);

  it("en kladde, hvor beløbet er rettet, bliver ikke udstedt", async () => {
    const { acc, run } = await world();
    const local = [invoice({ status: "paid", withLines: true })];
    const drop = await interrupt(acc, "fakturaen udstedes");
    await run(local);
    await drop();
    const [line] = (await stored(acc)).lines;
    await webCaller(acc).invoices.deleteLine({ id: line.id });
    const before = await stored(acc);
    expect(before.invoices).toMatchObject([
      { status: "draft", amount: "800.00" },
    ]);

    for (const dryRun of [true, false]) {
      const again = await run(local, dryRun);
      expect(again.report.invoices).toMatchObject({
        created: 0,
        existing: 1,
        failed: 0,
      });
      expect(again.errors).toMatchObject([
        {
          message: expect.stringContaining(before.invoices[0].invoiceNumber),
        },
      ]);
    }
    expect(await stored(acc)).toEqual(before);
  }, 60_000);

  it.each([
    { name: "uden linjer, uden frist", withLines: false, dueDate: undefined },
    { name: "med linjer, med frist", withLines: true, dueDate: "2026-09-20" },
  ])(
    "udstedes den først en senere dag, beholder den sine datoer: $name",
    async ({ withLines, dueDate }) => {
      const { acc, run } = await world(45);
      const local = [invoice({ withLines, dueDate })];
      const drop = await interrupt(acc, "fakturaen udstedes");
      await run(local);
      await drop();
      // Den blev importeret samme dag, som den er dateret.
      await db
        .update(invoices)
        .set({ createdAt: new Date("2026-09-05T10:00:00Z") })
        .where(eq(invoices.organizationId, acc.orgId));
      const [before] = (await stored(acc)).invoices;

      expect((await run(local)).errors).toEqual([]);
      const [after] = (await stored(acc)).invoices;
      expect(after).toMatchObject({
        id: before.id,
        status: "sent",
        issueDate: before.issueDate,
        dueDate: before.dueDate,
      });
      expect(after.issueDate.toISOString().slice(0, 10)).toBe("2026-09-05");
      expect(after.dueDate?.toISOString().slice(0, 10)).toBe(
        dueDate ?? "2026-10-20",
      );
    },
    60_000,
  );

  it.each([
    { name: "frist", over: { dueDate: "2026-09-30" } },
    { name: "fakturadato", over: { issueDate: "2026-09-10" } },
  ])(
    "er kladdens $name en anden i appen, udstedes den ikke",
    async ({ over }) => {
      const { acc, run } = await world(45);
      const other = invoice();
      Object.assign(other.data, over);
      const drop = await interrupt(acc, "fakturaen udstedes");
      await run([invoice()]);
      await drop();
      const before = await stored(acc);
      expect(before.invoices).toMatchObject([{ status: "draft" }]);

      for (const dryRun of [true, false]) {
        const again = await run([other], dryRun);
        expect(again.report.invoices).toMatchObject({
          created: 0,
          existing: 1,
          failed: 0,
        });
        expect(again.errors).toMatchObject([
          {
            message: expect.stringContaining(before.invoices[0].invoiceNumber),
          },
        ]);
      }
      expect(await stored(acc)).toEqual(before);

      // Med samme datoer som i kladden udstedes den.
      const same = await run([invoice({ dueDate: "2026-10-20" })]);
      expect(same.errors).toEqual([]);
      expect((await stored(acc)).invoices).toMatchObject([
        { status: "sent", dueDate: before.invoices[0].dueDate },
      ]);
    },
    60_000,
  );

  it("en frist, der er rettet efter afsendelsen, stopper ikke betalingen", async () => {
    const { acc, run } = await world(45);
    const drop = await interrupt(acc, "fakturaen bliver betalt");
    await run([invoice({ status: "paid" })]);
    await drop();
    expect((await stored(acc)).invoices).toMatchObject([{ status: "sent" }]);

    const again = await run([
      invoice({ status: "paid", dueDate: "2026-09-30" }),
    ]);
    expect(again.errors).toEqual([]);
    expect((await stored(acc)).invoices).toMatchObject([{ status: "paid" }]);
  }, 60_000);

  it("to samtidige importer giver én faktura", async () => {
    const { acc, run } = await world();
    const local = [invoice({ withLines: true })];
    const results = await Promise.allSettled([run(local), run(local)]);
    const rejected = results.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : [],
    );
    expect(rejected).toEqual([expect.objectContaining({ code: "CONFLICT" })]);
    const after = await stored(acc);
    expect(after.invoices).toHaveLength(1);
    expect(after.time).toEqual(billedOn(after.invoices[0].id));
  }, 60_000);

  it("har en anden import koblet fakturaen imens, rulles denne tilbage", async () => {
    const { acc, run } = await world();
    await atStep(
      acc,
      "fakturaen gemmes",
      `INSERT INTO device_import_map
         (user_id, organization_id, entity, local_id, server_id)
       VALUES ('${acc.userId}', '${acc.orgId}', 'invoice', 'i-1',
         gen_random_uuid());`,
    );
    const first = await run([invoice()]);
    expect(first.errors).toMatchObject([
      { localId: "i-1", message: expect.stringContaining("kører allerede") },
    ]);
    expect(await stored(acc)).toEqual({
      invoices: [],
      lines: [],
      time: unbilled,
      links: [],
    });
    expect(out.webhook).not.toHaveBeenCalled();
  }, 60_000);
});

describe.skipIf(!enabled)("import.run igen efter en færdig import", () => {
  it("fjernede linjer og deres tid kommer ikke tilbage", async () => {
    const { acc, run } = await world();
    const local = [invoice({ status: "draft", withLines: true })];
    await run(local);
    for (const line of (await stored(acc)).lines) {
      await webCaller(acc).invoices.deleteLine({ id: line.id });
    }
    const before = await stored(acc);
    expect(before.time).toEqual(unbilled);

    const again = await run(local);
    expect(await stored(acc)).toEqual(before);
    expect(again.errors).toMatchObject([
      {
        localId: "i-1",
        message: expect.stringContaining(before.invoices[0].invoiceNumber),
      },
    ]);
  }, 60_000);

  it("tid, der er fjernet fra en sendt faktura, kommer ikke tilbage", async () => {
    const { acc, run, entries } = await world();
    await run([invoice()]);
    await db
      .update(timeEntries)
      .set({ isBilled: false, invoiceId: null })
      .where(eq(timeEntries.id, entries["e-1"]));
    const before = await stored(acc);

    expect((await run([invoice()])).errors).toEqual([]);
    expect(await stored(acc)).toEqual(before);
  }, 60_000);

  it("en forfalden faktura, der er sat tilbage til sendt, forbliver sendt", async () => {
    const { acc, run } = await world();
    const local = [invoice({ status: "overdue", dueDate: "2026-09-20" })];
    const { ids } = await run(local);
    await webCaller(acc).invoices.update({
      id: ids.invoices["i-1"],
      status: "sent",
    });
    const before = await stored(acc);

    expect((await run(local)).errors).toEqual([]);
    expect(await stored(acc)).toEqual(before);
  }, 60_000);

  it.each([
    ["draft", "sent"],
    ["sent", "paid"],
  ] as const)(
    "er den %s her og %s i appen, siges det, og intet ændres",
    async (here, there) => {
      const { acc, run } = await world();
      await run([invoice({ status: here })]);
      const before = await stored(acc);
      const number = before.invoices[0].invoiceNumber;

      for (const dryRun of [true, false]) {
        const again = await run([invoice({ status: there })], dryRun);
        expect(again.errors).toEqual([
          {
            entity: "invoice",
            localId: "i-1",
            message: expect.stringContaining(number),
          },
        ]);
        expect(again.report.invoices).toMatchObject({ existing: 1, failed: 0 });
      }
      expect(await stored(acc)).toEqual(before);
    },
    60_000,
  );

  it("mange beskeder skubber ikke en fejl ud af listen", async () => {
    const { acc, run } = await world();
    const { ids } = await run([invoice({ status: "draft" })]);
    const localIds = Array.from({ length: 200 }, (_, i) => `n-${i}`);
    await db.insert(deviceImportMap).values(
      localIds.map((localId) => ({
        userId: acc.userId,
        organizationId: acc.orgId,
        entity: "invoice",
        localId,
        serverId: ids.invoices["i-1"],
      })),
    );
    const again = await run([
      ...localIds.map((localId) => ({ ...invoice(), localId })),
      { ...invoice(), localId: "i-9", clientLocalId: "c-9" },
    ]);
    expect(again.report.invoices).toMatchObject({ existing: 200, failed: 1 });
    expect(again.errorCount).toBe(201);
    expect(again.errors).toHaveLength(200);
    expect(again.errors[0].localId).toBe("i-9");
  }, 60_000);

  it("en kladde, der er slettet, før den blev udstedt, forbliver slettet", async () => {
    const { acc, run } = await world();
    const local = [invoice({ status: "paid", withLines: true })];
    const drop = await interrupt(acc, "fakturaen udstedes");
    const { ids } = await run(local);
    await drop();
    await webCaller(acc).invoices.delete({ id: ids.invoices["i-1"] });

    expect((await run(local)).errors).toEqual([]);
    const after = await stored(acc);
    expect(after.invoices).toMatchObject([{ status: "deleted" }]);
    expect(after.time).toEqual(unbilled);
  }, 60_000);
});

/** Som før #1732: fakturaen er gemt, men koblingen til den er det ikke. */
async function halfImported(status: Status = "sent", number = "L-1") {
  const w = await world();
  const local = { ...invoice({ status }), invoiceNumber: number };
  const { ids } = await w.run([local]);
  await db
    .delete(deviceImportMap)
    .where(
      and(
        eq(deviceImportMap.organizationId, w.acc.orgId),
        eq(deviceImportMap.entity, "invoice"),
      ),
    );
  const id = ids.invoices["i-1"];
  return { ...w, local, id, before: await stored(w.acc) };
}

/** Som før #1732: importen blev kørt igen, så kun den anden er koblet. */
async function importedTwice(number?: string) {
  const w = await halfImported("sent", number);
  const [{ notes }] = w.before.invoices;
  const setNotes = (value: string | null) =>
    db.update(invoices).set({ notes: value }).where(eq(invoices.id, w.id));
  await setNotes(null);
  const { ids } = await w.run([w.local]);
  await setNotes(notes);
  const before = await stored(w.acc);
  expect(before.invoices).toHaveLength(2);
  return { ...w, linkedId: ids.invoices["i-1"], before };
}

describe.skipIf(!enabled)("import.run finder en faktura uden kobling", () => {
  it("opretter ikke en til og ændrer den ikke, men siger det", async () => {
    const { acc, run, id, before } = await halfImported();
    // Ældre fakturaer har et klokkeslæt i datoen.
    await db
      .update(invoices)
      .set({ issueDate: new Date("2026-09-05T08:30:00Z") })
      .where(eq(invoices.id, id));
    before.invoices[0].issueDate = new Date("2026-09-05T08:30:00Z");
    const number = before.invoices[0].invoiceNumber;

    for (const dryRun of [true, false]) {
      const again = await run([invoice()], dryRun);
      expect(again.report.invoices).toEqual({
        total: 1,
        created: 0,
        existing: 1,
        failed: 0,
      });
      expect(again.errors).toEqual([
        {
          entity: "invoice",
          localId: "i-1",
          message: expect.stringMatching(
            new RegExp(`en ny faktura\\. ${number} .*blev afbrudt`),
          ),
        },
      ]);
      expect(again.errors[0].message).not.toMatch(/prøv igen/i);
    }
    expect(await stored(acc)).toEqual(before);

    const english = await appRouter
      .createCaller({
        session: null,
        db,
        headers: new Headers({ "accept-language": "en" }),
      } as never)
      .extension.import.run({
        token: acc.token,
        dryRun: false,
        invoices: [invoice()],
      });
    expect(english.errors[0].message).toMatch(
      new RegExp(`No new invoice was created\\. ${number} .*was interrupted`),
    );
  }, 60_000);

  it("uden lokalt nummer sammenlignes hele noten", async () => {
    const { acc, run, id } = await halfImported();
    await db.update(invoices).set({ notes: null }).where(eq(invoices.id, id));
    const local = { ...invoice(), invoiceNumber: undefined };
    expect((await run([local])).report.invoices.existing).toBe(1);
    await db
      .update(invoices)
      .set({ notes: "En helt anden" })
      .where(eq(invoices.id, id));
    expect((await run([local])).errors).toEqual([]);
    expect((await stored(acc)).invoices).toHaveLength(2);
  }, 60_000);

  it.each(["kunde", "beløb", "fakturadato", "lokalt nummer"] as const)(
    "importerer en faktura med et andet: %s",
    async (what) => {
      const { acc, run } = await halfImported();
      const other = invoice();
      other.entryLocalIds = [];
      if (what === "kunde") other.clientLocalId = "c-2";
      if (what === "beløb") other.data.amount = "1700.00";
      if (what === "fakturadato") other.data.issueDate = "2026-09-06";
      if (what === "lokalt nummer") other.invoiceNumber = "L-7";
      expect((await run([other])).errors).toEqual([]);
      expect((await stored(acc)).invoices).toHaveLength(2);
    },
    60_000,
  );

  it("en faktura med en kobling står ikke i vejen for en anden", async () => {
    const { acc, run } = await world();
    await run([invoice()]);
    const again = await run([invoice(), { ...invoice(), localId: "i-9" }]);
    expect(again.errors).toEqual([]);
    expect((await stored(acc)).invoices).toHaveLength(2);
  }, 60_000);

  it("står kun i vejen for én af to ens kladder", async () => {
    const { acc, run, local } = await halfImported("draft", "Kladde");
    const twins = [local, { ...local, localId: "i-9", entryLocalIds: [] }];
    const again = await run(twins);
    expect(again.report.invoices).toEqual({
      total: 2,
      created: 1,
      existing: 1,
      failed: 0,
    });
    expect(again.errors).toMatchObject([{ localId: "i-1" }]);
    const after = await stored(acc);
    expect(after.invoices).toHaveLength(2);

    expect((await run(twins)).report.invoices.existing).toBe(2);
    expect(await stored(acc)).toEqual(after);
  }, 60_000);

  it("importerer, når brugeren har slettet kladden", async () => {
    const { acc, run, id } = await halfImported("draft");
    expect((await run([invoice()])).report.invoices.existing).toBe(1);
    await webCaller(acc).invoices.delete({ id });
    const again = await run([invoice()]);
    expect(again.errors).toEqual([]);
    expect((await stored(acc)).time).toEqual(
      billedOn(again.ids.invoices["i-1"]),
    );
  }, 60_000);

  it("importerer, når brugeren har krediteret den", async () => {
    const { acc, run, id } = await halfImported();
    await webCaller(acc).invoices.createCreditNote({ invoiceId: id });
    const again = await run([invoice()]);
    expect(again.errors).toEqual([]);
    expect((await stored(acc)).time).toEqual(
      billedOn(again.ids.invoices["i-1"]),
    );
  }, 60_000);
});

describe.skipIf(!enabled)("import.run finder to af samme faktura", () => {
  it("nævner begge og ændrer ingen af dem", async () => {
    const { acc, run, local, id, linkedId, before } = await importedTwice();
    const numberOfId = (wanted: string) =>
      before.invoices.find((row) => row.id === wanted)?.invoiceNumber;

    for (const dryRun of [true, false]) {
      const again = await run([local], dryRun);
      expect(again.report.invoices).toEqual({
        total: 1,
        created: 0,
        existing: 1,
        failed: 0,
      });
      expect(again.errors).toEqual([
        {
          entity: "invoice",
          localId: "i-1",
          message: expect.stringMatching(
            new RegExp(
              `importeret som ${numberOfId(linkedId)}, men ${numberOfId(id)} `,
            ),
          ),
        },
      ]);
      expect(again.errors[0].message).not.toMatch(/prøv igen/i);
    }
    expect(await stored(acc)).toEqual(before);
  }, 60_000);

  it("siger intet, når den koblede er krediteret", async () => {
    const { acc, run, local, linkedId } = await importedTwice();
    await webCaller(acc).invoices.createCreditNote({ invoiceId: linkedId });
    expect((await run([local])).errors).toEqual([]);
  }, 60_000);

  it("siger intet om kladder, som appen kalder det samme", async () => {
    const { run, local } = await importedTwice("Kladde");
    expect((await run([local])).errors).toEqual([]);
  }, 60_000);

  it("siger intet om brugerens egen, senere kopi", async () => {
    const { acc, run } = await world();
    await run([invoice()]);
    const [saved] = (await stored(acc)).invoices;
    await webCaller(acc).invoices.create({
      clientId: saved.clientId,
      amount: saved.amount,
      status: "sent",
      issueDate: "2026-09-05",
      notes: saved.notes ?? undefined,
    });
    expect((await run([invoice()])).errors).toEqual([]);
    expect((await stored(acc)).invoices).toHaveLength(2);
  }, 60_000);

  it("siger intet om to ens fakturaer med hvert sit nummer", async () => {
    const { acc, run } = await world();
    const other = { ...invoice(), localId: "i-9", invoiceNumber: "L-2" };
    const twins = [invoice(), { ...other, entryLocalIds: [] }];
    for (let i = 0; i < 2; i++) expect((await run(twins)).errors).toEqual([]);
    expect((await stored(acc)).invoices).toHaveLength(2);
  }, 60_000);
});
