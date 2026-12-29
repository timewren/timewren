/**
 * A draft the user has deleted in Dinero. Dinero still answers it, as a draft
 * with `DeletedAt` (seen in a test company on 24 December 2026), so the link is
 * released by that and never by "not found". A link is only released while the
 * invoice is a draft in TimeTrack too, and only in the company it was exported to.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { integrationSyncLogs, invoices, users } from "@/lib/db/schema";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type Row } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const enabled = process.env.TT_DB_TESTS === "1";
let fakes: AccountingFakes;

type Status = "draft" | "sent" | "overdue" | "paid";

/** An invoice exported as a draft, and then in `status` in TimeTrack. */
async function seedExported(status: Status = "draft") {
  const seeded = await seedInvoice(fakes);
  await db
    .update(users)
    .set({ autoSyncInvoices: true })
    .where(eq(users.id, seeded.acc.userId));
  await setStatus(seeded, "draft");
  await exportDraft(seeded);
  await setStatus(seeded, status);
  const guid = await linkOf(seeded);
  expect(guid).toBe(fakes.dinero.invoices.at(-1)?.Guid);
  return { ...seeded, guid: guid as string };
}

const linkLogOf = ({ acc }: Pick<Seeded, "acc">) =>
  and(
    eq(integrationSyncLogs.userId, acc.userId),
    eq(integrationSyncLogs.operation, "link_invoice_draft"),
  );

/** As an export before 0.43.0: without the mark that lets it follow Dinero. */
const removeMark = (seeded: Seeded) =>
  db
    .update(integrationSyncLogs)
    .set({ metadata: sql`${integrationSyncLogs.metadata} - 'followsStatus'` })
    .where(linkLogOf(seeded));

const setStatus = ({ invoice }: Seeded, status: Status) =>
  db.update(invoices).set({ status }).where(eq(invoices.id, invoice.id));

const linkOf = async ({ invoice }: Pick<Seeded, "invoice">) =>
  (
    await db.query.invoices.findFirst({
      where: eq(invoices.id, invoice.id),
      columns: { dineroInvoiceGuid: true },
    })
  )?.dineroInvoiceGuid;

const exportDraft = ({ acc, invoice }: Seeded) =>
  webCaller(acc).integrations.exportInvoiceToDinero({
    invoiceId: invoice.id,
    action: "draft",
  });

const exportUnlinked = ({ acc, invoice }: Seeded) =>
  webCaller(acc).integrations.exportInvoiceToDinero({
    invoiceId: invoice.id,
    action: "draft",
    allowUnlinkedCreditNote: true,
  });

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("the export should have been refused");
    },
    (error) => (error as Error).message,
  );

/** The user deletes the draft in Dinero itself. */
function deleteThere(over: Row = {}) {
  const [draft] = fakes.dinero.invoices.splice(-1, 1);
  fakes.dinero.deletedInvoices.push({
    ...draft,
    DeletedAt: "2026-12-24T10:00:00Z",
    ...over,
  });
}

const created = () =>
  fakes.writes("dinero").filter((r) => r.path.endsWith("/invoices"));

const syncs = {
  cron: async () => {
    const { GET } = await import("@/app/api/cron/invoice-sync/route");
    await (GET as unknown as (r: Request) => Promise<unknown>)(
      new Request("http://localhost/api/cron/invoice-sync"),
    );
  },
  "sync now": ({ acc }: Seeded) =>
    webCaller(acc).integrations.batchSyncInvoiceStatus(),
  "status check": ({ acc, invoice }: Seeded) =>
    webCaller(acc).integrations.syncDineroInvoiceStatus({
      invoiceId: invoice.id,
    }),
};
/** Some answers are errors, which the status check passes on. */
const syncAll = async (seeded: Seeded) => {
  await syncs.cron();
  await syncs["sync now"](seeded);
  await syncs["status check"](seeded).catch(() => undefined);
};

describe.skipIf(!enabled)("a draft deleted in Dinero", () => {
  beforeEach(async () => {
    fakes = new AccountingFakes();
    await db.update(users).set({ autoSyncInvoices: false });
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(Object.entries(syncs))(
    "is released and can be exported again: %s",
    async (_, sync) => {
      const seeded = await seedExported();
      deleteThere();
      await sync(seeded);
      expect(await linkOf(seeded)).toBeNull();

      await exportDraft(seeded);
      expect(created()).toHaveLength(2);
      expect(fakes.dinero.invoices).toHaveLength(1);
      expect(await linkOf(seeded)).toBe(fakes.dinero.invoices[0].Guid);
      expect(await linkOf(seeded)).not.toBe(seeded.guid);
    },
  );

  it("is found by the export itself, which makes one new draft", async () => {
    const seeded = await seedExported();
    deleteThere();
    const results = await Promise.allSettled([
      exportDraft(seeded),
      exportDraft(seeded),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(await failure(exportDraft(seeded))).toContain(
      "ligger allerede som kladde i Dinero",
    );
    expect(created()).toHaveLength(2);
    expect(await linkOf(seeded)).toBe(fakes.dinero.invoices[0].Guid);
  });

  it("is counted by 'Sync now' as a change, not as an ordinary draft", async () => {
    const seeded = await seedExported();
    deleteThere();
    expect(await syncs["sync now"](seeded)).toEqual({
      checked: 1,
      updated: 1,
      errors: [],
    });
  });

  it("is released by 'Sync now' when it was exported before 0.43.0", async () => {
    const seeded = await seedExported();
    await removeMark(seeded);
    deleteThere();
    expect(await syncs["sync now"](seeded)).toEqual({
      checked: 1,
      updated: 1,
      errors: [],
    });
    expect(await linkOf(seeded)).toBeNull();
    await exportDraft(seeded);
    expect(created()).toHaveLength(2);
  });

  it.each<Row>([
    { Status: "Draft" },
    { Status: "Booked" },
    { Status: "Booked", PaymentStatus: "Paid" },
  ])("does not make an export from before 0.43.0 follow %o", async (over) => {
    const seeded = await seedExported();
    await removeMark(seeded);
    Object.assign(fakes.dinero.invoices[0], over);
    expect(await syncs["sync now"](seeded)).toEqual({
      checked: 0,
      updated: 0,
      errors: [],
    });
    const row = await db.query.invoices.findFirst({
      where: eq(invoices.id, seeded.invoice.id),
    });
    expect(row).toMatchObject({
      status: "draft",
      dineroInvoiceGuid: seeded.guid,
    });
  });

  it("asks for the company once, however many deleted drafts there are", async () => {
    const seeded = await seedExported();
    const [first] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, seeded.invoice.id));
    const [log] = await db
      .select()
      .from(integrationSyncLogs)
      .where(linkLogOf(seeded));
    const second = {
      ...first,
      id: crypto.randomUUID(),
      invoiceNumber: `${first.invoiceNumber}-2`,
      dineroInvoiceGuid: crypto.randomUUID(),
    };
    await db.insert(invoices).values(second);
    await db.insert(integrationSyncLogs).values({
      ...log,
      id: crypto.randomUUID(),
      metadata: {
        ...(log.metadata as object),
        invoiceId: second.id,
        externalId: second.dineroInvoiceGuid,
      },
    });
    deleteThere();
    fakes.dinero.deletedInvoices.push({
      ...fakes.dinero.deletedInvoices[0],
      Guid: second.dineroInvoiceGuid,
    });
    // Out of reach, so both links are kept and asked about again.
    fakes.dinero.organizations = [456];
    for (const sync of [syncs.cron, syncs["sync now"]]) {
      fakes.requests.length = 0;
      await sync(seeded);
      const paths = fakes.requests.map((r) => r.path);
      expect(paths.filter((p) => p === "/organizations")).toHaveLength(1);
      expect(paths.filter((p) => /\/invoices\/[^/]+$/.test(p))).toHaveLength(2);
    }
  });

  it("is called deleted by the status check", async () => {
    const seeded = await seedExported();
    expect(await syncs["status check"](seeded)).toMatchObject({
      dineroStatus: "Draft",
    });
    deleteThere();
    expect(await syncs["status check"](seeded)).toMatchObject({
      dineroStatus: "Deleted",
      isPaid: false,
    });
  });

  it("is not taken for the draft of an attempt whose answer was lost", async () => {
    const seeded = await seedInvoice(fakes);
    await setStatus(seeded, "draft");
    fakes.intercept = (r, answer) => {
      if (r.method !== "POST" || !r.path.endsWith("/invoices")) return;
      answer();
      throw new TypeError("fetch failed");
    };
    await failure(exportDraft(seeded));
    fakes.intercept = undefined;
    deleteThere();

    // Not found is not certain, so the user is asked first.
    expect(await failure(exportDraft(seeded))).toContain("Se efter i Dinero");
    expect(created()).toHaveLength(1);
    const { acc, invoice } = seeded;
    const [question] = await webCaller(acc).accountingVat.questions({
      provider: "dinero",
      invoiceIds: [invoice.id],
    });
    await webCaller(acc).integrations.exportInvoiceToDinero({
      invoiceId: invoice.id,
      action: "draft",
      checkedAttemptId: question.earlierAttemptId ?? undefined,
    });
    expect(created()).toHaveLength(2);
    expect(await linkOf(seeded)).toBe(fakes.dinero.invoices[0].Guid);
  });

  it.each<[string, Row]>([
    ["no DeletedAt", {}],
    ["DeletedAt null", { DeletedAt: null }],
    ["an empty DeletedAt", { DeletedAt: "" }],
    [".NET's empty date", { DeletedAt: "0001-01-01T00:00:00" }],
    ["a DeletedAt that is no date", { DeletedAt: true }],
    ["no status", { DeletedAt: "2026-12-24T10:00:00Z", Status: undefined }],
  ])("keeps the link on %s", async (_, over) => {
    const seeded = await seedExported();
    Object.assign(fakes.dinero.invoices[0], over);
    await syncAll(seeded);
    await failure(exportDraft(seeded));
    expect(await linkOf(seeded)).toBe(seeded.guid);
    expect(created()).toHaveLength(1);
  });

  it.each<Row>([
    { Status: "Booked" },
    { Status: "Booked", PaymentStatus: "Paid" },
    { Status: "Draft", PaymentStatus: "Paid" },
  ])("keeps the link of an invoice that is %o there", async (over) => {
    const seeded = await seedExported();
    deleteThere(over);
    await syncAll(seeded);
    await failure(exportDraft(seeded));
    expect(await linkOf(seeded)).toBe(seeded.guid);
    expect(created()).toHaveLength(1);
  });

  it("is not called deleted by the status check when the link is kept", async () => {
    const seeded = await seedExported("sent");
    deleteThere();
    expect(await failure(syncs["status check"](seeded))).toContain(
      "ikke længere er en kladde i",
    );
  });

  it.each(["sent", "overdue", "paid"] as const)(
    "keeps the link of an invoice that is %s in TimeTrack, and says why",
    async (status) => {
      const seeded = await seedExported(status);
      deleteThere();
      await syncs.cron();
      const { updated, errors } = await syncs["sync now"](seeded);
      expect(updated).toBe(0);
      // A paid invoice is not checked.
      expect(errors).toHaveLength(status === "paid" ? 0 : 1);
      const messages = [...errors, await failure(exportDraft(seeded))];
      for (const message of messages) {
        expect(message).toContain("Kladden er slettet i Dinero");
        expect(message).toContain("ikke længere er en kladde i");
      }
      expect(await linkOf(seeded)).toBe(seeded.guid);
      expect(created()).toHaveLength(1);
    },
  );

  it.each<[string, number, Row]>([
    ["404 with code 40", 404, { code: 40, message: "Not found" }],
    ["400 with code 63", 400, { code: 63, message: "Not found" }],
  ])("keeps the link on a %s", async (_, status, body) => {
    for (const here of ["draft", "sent"] as const) {
      const seeded = await seedExported(here);
      const before = created().length;
      fakes.intercept = (r) =>
        r.path.endsWith(`/invoices/${seeded.guid}`)
          ? Response.json(body, { status })
          : undefined;
      await syncAll(seeded);
      await failure(exportDraft(seeded));
      expect(await linkOf(seeded)).toBe(seeded.guid);
      expect(created()).toHaveLength(before);
      fakes.intercept = undefined;
    }
  });

  it.each<[string, () => void, string]>([
    [
      "another company is connected",
      () => {
        fakes.dinero.organizations = [456];
      },
      "456",
    ],
    [
      "the login does not reach the company",
      () => {
        fakes.dinero.organizations = [];
      },
      "123",
    ],
    [
      "the company cannot be looked up",
      () => {
        fakes.intercept = (r) =>
          r.path === "/organizations"
            ? Response.json({}, { status: 400 })
            : undefined;
      },
      "123",
    ],
  ])("keeps the link when %s", async (_, change, dineroOrganizationId) => {
    const seeded = await seedExported();
    deleteThere();
    await db
      .update(users)
      .set({ dineroOrganizationId })
      .where(eq(users.id, seeded.acc.userId));
    change();
    await syncAll(seeded);
    const message = await failure(exportDraft(seeded));
    expect(message).toContain("Kladden er slettet i Dinero");
    expect(message).toContain("samme firma");
    expect(await linkOf(seeded)).toBe(seeded.guid);
    expect(created()).toHaveLength(1);
  });

  it("is not a draft to book first when its invoice is credited", async () => {
    const seeded = await seedExported("sent");
    const note = await webCaller(seeded.acc).invoices.createCreditNote({
      invoiceId: seeded.invoice.id,
    });
    const creditNote = { ...seeded, invoice: note } as typeof seeded;
    expect(await failure(exportDraft(creditNote))).toContain(
      "stadig en kladde",
    );
    deleteThere();
    const message = await failure(exportDraft(creditNote));
    expect(message).toContain("er slettet i Dinero");
    expect(message).toContain("intet at kreditere");
    // The invoice says that it cannot be exported again.
    expect(message).not.toContain("bogfør fakturaen først");
    expect(await failure(exportDraft(seeded))).toContain(
      "ikke eksporteres igen herfra",
    );
    expect(await linkOf(creditNote)).toBeNull();

    await exportUnlinked(creditNote);
    expect(fakes.dinero.creditNotes).toHaveLength(1);
  });

  describe("that is a credit note's", () => {
    async function seedDeletedNote() {
      const seeded = await seedInvoice(fakes);
      const note = await webCaller(seeded.acc).invoices.createCreditNote({
        invoiceId: seeded.invoice.id,
      });
      const creditNote = { ...seeded, invoice: note } as Seeded;
      await exportUnlinked(creditNote);
      const [draft] = fakes.dinero.creditNotes;
      draft.DeletedAt = "2026-12-24T10:00:00Z";
      return { ...creditNote, guid: draft.Guid };
    }

    it("is not called an invoice, and keeps its link", async () => {
      const seeded = await seedDeletedNote();
      for (const attempt of [exportDraft, syncs["status check"]]) {
        const message = await failure(attempt(seeded));
        expect(message).toContain("Kladden er slettet i Dinero");
        expect(message).toContain("kreditnota");
        expect(message).not.toMatch(/faktura/i);
      }
      expect(await linkOf(seeded)).toBe(seeded.guid);
      expect(fakes.dinero.creditNotes).toHaveLength(1);
    });

    it("is told by 'Sync now' when it asks about the credit note", async () => {
      const seeded = await seedDeletedNote();
      // A settled one is not asked about; the user can mark it as sent.
      expect(await syncs["sync now"](seeded)).toMatchObject({ checked: 0 });
      await setStatus(seeded, "sent");
      fakes.requests.length = 0;
      const { errors } = await syncs["sync now"](seeded);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^Dinero, Kreditnota /);
      expect(errors[0]).toContain("Kladden er slettet i Dinero");
      expect(errors[0]).not.toMatch(/faktura/i);
      expect(fakes.requests).toHaveLength(1);
      expect(await linkOf(seeded)).toBe(seeded.guid);
    });

    it("is left alone by 'Sync now' when it is not deleted", async () => {
      const seeded = await seedDeletedNote();
      await setStatus(seeded, "sent");
      Object.assign(fakes.dinero.creditNotes[0], {
        DeletedAt: null,
        Status: "Booked",
        PaymentStatus: "Paid",
      });
      expect(await syncs["sync now"](seeded)).toEqual({
        checked: 1,
        updated: 0,
        errors: [],
      });
    });
  });

  it("stops a credit note when Dinero does not know its invoice", async () => {
    const seeded = await seedExported("sent");
    const note = await webCaller(seeded.acc).invoices.createCreditNote({
      invoiceId: seeded.invoice.id,
    });
    // Code 63 may mean that another company is connected.
    fakes.dinero.invoices.length = 0;
    const message = await failure(
      exportUnlinked({ ...seeded, invoice: note } as Seeded),
    );
    expect(message).toContain("Dinero kan ikke finde fakturaen");
    expect(fakes.dinero.creditNotes).toHaveLength(0);
  });
});
