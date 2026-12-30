/**
 * A draft that is booked in Billy, Dinero or e-conomic becomes sent in
 * TimeTrack, through the export itself, "Sync now", the status check and the
 * cron. Nothing else may happen because of it: no mail, reminder or webhook,
 * and drafts exported before the rule existed stay as they are.
 */
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  integrationSyncLogs,
  invoiceLines,
  invoices,
  invoiceTemplates,
  users,
} from "@/lib/db/schema";
import {
  addDaysToDateStr,
  copenhagenToday,
  entryDateFromStr,
} from "@/lib/time/copenhagen";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type Row } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

const mails = vi.hoisted(() => [] as { to: string; html: string }[]);
const events = vi.hoisted(() => [] as { eventType: string }[]);
const notices = vi.hoisted(() => [] as unknown[]);
const numbering = vi.hoisted(() => ({ fails: false }));

vi.mock("@/lib/invoices/numbering", async (original) => {
  const real = await original<typeof import("@/lib/invoices/numbering")>();
  return {
    ...real,
    ensureRealInvoiceNumber: (
      ...args: Parameters<typeof real.ensureRealInvoiceNumber>
    ) => {
      if (numbering.fails) throw new Error("no number");
      return real.ensureRealInvoiceNumber(...args);
    },
  };
});

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/webhooks/events", () => ({
  emitWebhookEvent: (event: { eventType: string }) => events.push(event),
}));
vi.mock("@/lib/notifications", () => ({
  sendNotification: async (notice: unknown) => {
    notices.push(notice);
    return [];
  },
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@example.com",
  resend: {
    emails: {
      send: async (mail: { to: string; html: string }) => {
        mails.push(mail);
        return { data: { id: "mail" }, error: null };
      },
    },
  },
}));

const cron = async (name: "invoice-sync" | "invoice-overdue" | "reminders") => {
  const { GET } = await (name === "invoice-sync"
    ? import("@/app/api/cron/invoice-sync/route")
    : name === "invoice-overdue"
      ? import("@/app/api/cron/invoice-overdue/route")
      : import("@/app/api/cron/invoice-reminders/route"));
  await (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request(`http://localhost/api/cron/${name}`),
  );
};

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = ["billy", "dinero", "economic"] as const;
type Provider = (typeof PROVIDERS)[number];
let fakes: AccountingFakes;

const today = () => copenhagenToday();
const day = (offset: number) =>
  entryDateFromStr(addDaysToDateStr(today(), offset));
const dateOf = (date: Date | null | undefined) =>
  date?.toISOString().slice(0, 10);

/** A draft with a placeholder number, dated and due on days the user chose. */
async function seedDraft(over: Partial<typeof invoices.$inferInsert> = {}) {
  const seeded = await seedInvoice(fakes);
  const [draft] = await db
    .update(invoices)
    .set({
      status: "draft",
      invoiceNumber: `UDKAST-${seeded.acc.userId}`,
      issueDate: day(-1),
      dueDate: day(20),
      createdAt: new Date(),
      ...over,
    })
    .where(eq(invoices.id, seeded.invoice.id))
    .returning();
  await db
    .update(users)
    .set({ autoSyncInvoices: true })
    .where(eq(users.id, seeded.acc.userId));
  return { ...seeded, invoice: draft };
}

function exportTo(provider: Provider, { acc, invoice }: Seeded, book: boolean) {
  const api = webCaller(acc).integrations;
  const invoiceId = invoice.id;
  if (provider === "billy") {
    return api.exportInvoiceToBilly({
      invoiceId,
      action: book ? "approve" : "draft",
    });
  }
  if (provider === "dinero") {
    return api.exportInvoiceToDinero({
      invoiceId,
      action: book ? "book" : "draft",
    });
  }
  return api.exportInvoiceToEconomic({ invoiceId, autoBook: book });
}

/** The user books the draft in the accounting system itself. */
function bookThere(provider: Provider, over: Row = {}) {
  if (provider === "billy") {
    Object.assign(fakes.billy.invoices[0], { state: "approved", ...over });
  } else if (provider === "dinero") {
    Object.assign(fakes.dinero.invoices[0], { Status: "Booked", ...over });
  } else {
    const [draft] = fakes.economic.drafts.splice(0, 1);
    fakes.economic.booked.push({
      ...draft,
      draftInvoiceNumber: undefined,
      bookedInvoiceNumber: 900_001,
      ...over,
    });
  }
}

const syncs = {
  "sync now": ({ acc }: Seeded) =>
    webCaller(acc).integrations.batchSyncInvoiceStatus(),
  "status check": ({ acc, invoice }: Seeded, provider: Provider) => {
    const api = webCaller(acc).integrations;
    const input = { invoiceId: invoice.id };
    if (provider === "billy") return api.syncBillyInvoiceStatus(input);
    if (provider === "dinero") return api.syncDineroInvoiceStatus(input);
    return api.syncEconomicInvoiceStatus(input);
  },
  cron: () => cron("invoice-sync"),
};

async function read(id: string) {
  const row = await db.query.invoices.findFirst({ where: eq(invoices.id, id) });
  if (!row) throw new Error("gone");
  return row;
}

/** The user adds a line of 100 kr. to the draft. */
async function addLine({ invoice }: Seeded) {
  await db.transaction(async (tx) => {
    await tx
      .update(invoices)
      .set({ amount: "3800.00" })
      .where(eq(invoices.id, invoice.id));
    await tx.insert(invoiceLines).values({
      invoiceId: invoice.id,
      description: "Ekstra",
      quantity: "1",
      unitPrice: "100",
      amount: "100",
      sortOrder: 9,
    });
  });
}

/** The user changes the VAT rate or currency invoices are issued with. */
const changeTemplate = (
  { acc }: Seeded,
  change: Partial<typeof invoiceTemplates.$inferInsert>,
) =>
  db
    .update(invoiceTemplates)
    .set(change)
    .where(eq(invoiceTemplates.userId, acc.userId));

/** Runs `edit` while the accounting system books the invoice. */
function whileBooking(edit: () => Promise<unknown>) {
  let ran = false;
  fakes.intercept = async (request, answer) => {
    const books =
      request.method === "PUT" ||
      /\/book$|\/invoices\/booked$/.test(request.path);
    if (!books || request.method === "GET" || ran) return undefined;
    ran = true;
    const response = answer();
    await edit();
    return response;
  };
  return () => expect(ran).toBe(true);
}

/** The largest VAT difference the export lets through on the seeded lines. */
const ROUNDING = { billy: 0.01, dinero: 0.02, economic: 0.01 };
const VAT_FIELD = {
  billy: "tax",
  dinero: "TotalVat",
  economic: "vatAmount",
} as const;

/** What the accounting system says about an invoice the client has paid. */
const PAID = {
  billy: { isPaid: true, balance: 0 },
  dinero: { PaymentStatus: "Paid" },
  economic: { remainder: 0 },
};

/** What the activity log says about invoices that stayed drafts. */
const stayedDraft = async ({ acc }: Seeded, provider: Provider) =>
  (
    await webCaller(acc).integrations.getSyncHistory({
      integrationType: provider,
    })
  ).filter((log) => log.operation === "follow_invoice");

/** As an export made before the rule: the log has no mark. */
async function forgetMark(invoiceId: string) {
  const logs = await db.query.integrationSyncLogs.findMany({
    where: eq(integrationSyncLogs.operation, "link_invoice_draft"),
  });
  for (const log of logs) {
    const metadata = log.metadata as Row;
    if (metadata.invoiceId !== invoiceId) continue;
    await db
      .update(integrationSyncLogs)
      .set({ metadata: { invoiceId, externalId: metadata.externalId } })
      .where(eq(integrationSyncLogs.id, log.id));
  }
}

/**
 * The user has removed the link and exported a new draft with the same amounts.
 * In e-conomic its draft number is the number the first one was booked with:
 * the two series are separate.
 */
async function relink(
  provider: Provider,
  invoiceId: string,
  { marked = true, conn = db as Pick<typeof db, "update" | "insert"> } = {},
) {
  const externalId = provider === "economic" ? 900_001 : `new-${randomUUID()}`;
  const [row] = await conn
    .update(invoices)
    .set(
      provider === "billy"
        ? { billyInvoiceId: String(externalId) }
        : provider === "dinero"
          ? { dineroInvoiceGuid: String(externalId) }
          : {
              economicDraftInvoiceNumber: Number(externalId),
              economicInvoiceNumber: null,
            },
    )
    .where(eq(invoices.id, invoiceId))
    .returning();
  await conn.insert(integrationSyncLogs).values({
    userId: row.userId,
    organizationId: row.organizationId,
    integrationType: provider,
    operation: "link_invoice_draft",
    status: "success",
    metadata: { invoiceId, externalId, ...(marked && { followsStatus: true }) },
  });
}

/** Runs `change` while the accounting system's answer about it is on its way. */
function whileAnswering(
  provider: Provider,
  row: typeof invoices.$inferSelect,
  change: () => Promise<unknown>,
) {
  let ran = false;
  const path =
    provider === "economic"
      ? "/invoices/booked"
      : String(row.billyInvoiceId ?? row.dineroInvoiceGuid);
  fakes.intercept = async (request, answer) => {
    if (ran || request.method !== "GET" || !request.path.includes(path)) {
      return undefined;
    }
    ran = true;
    const response = answer();
    await change();
    return response;
  };
  return () => expect(ran).toBe(true);
}

/** Nothing about the first export was saved on the invoice, or logged. */
async function expectUntouched(
  { invoice }: Seeded,
  before: Pick<typeof invoices.$inferSelect, "status" | "invoiceNumber">,
) {
  const row = await read(invoice.id);
  expect(row).toMatchObject({
    status: before.status,
    invoiceNumber: before.invoiceNumber,
    paidDate: null,
    issuedVatRate: null,
    economicInvoiceNumber: null,
  });
  const logs = await db.query.integrationSyncLogs.findMany({
    where: and(
      sql`${integrationSyncLogs.metadata}->>'invoiceId' = ${invoice.id}`,
      inArray(integrationSyncLogs.operation, [
        "mark_invoice_sent",
        "follow_invoice",
        "register_payment",
      ]),
    ),
  });
  expect(logs).toEqual([]);
  expect(events).toEqual([]);
  expect(mails).toEqual([]);
}

describe.skipIf(!enabled)("a booked export is sent in TimeTrack", () => {
  beforeEach(async () => {
    fakes = new AccountingFakes();
    mails.length = 0;
    events.length = 0;
    notices.length = 0;
    numbering.fails = false;
    await db.update(users).set({ autoSyncInvoices: false });
    await db.update(clients).set({ autoReminderEnabled: false });
    // The crons see every invoice: only the test's own may be overdue.
    await db.update(invoices).set({ status: "deleted" });
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(PROVIDERS)("%s", (provider) => {
    it("booking with the export marks the draft as sent, like the user does", async () => {
      const seeded = await seedDraft();
      await exportTo(provider, seeded, true);

      const row = await read(seeded.invoice.id);
      expect(row.status).toBe("sent");
      expect(row.invoiceNumber).not.toMatch(/^UDKAST/);
      expect(row.issuedVatRate).toBe("25.00");
      expect(row.issuedCurrency).toBe("DKK");
      expect(row.issuedVatRegistered).toBe(true);
      // Dates the user chose stay.
      expect(dateOf(row.issueDate)).toBe(dateOf(seeded.invoice.issueDate));
      expect(dateOf(row.dueDate)).toBe(dateOf(seeded.invoice.dueDate));
      expect(events).toEqual([]);
      expect(mails).toEqual([]);
    });

    it("gets the same number and dates as marking it as sent by hand", async () => {
      const dates = {
        createdAt: day(-9),
        issueDate: day(-9),
        dueDate: day(-1),
      };
      const exported = await seedDraft(dates);
      await exportTo(provider, exported, true);
      const byHand = await seedDraft(dates);
      await webCaller(byHand.acc).invoices.transition({
        id: byHand.invoice.id,
        newStatus: "sent",
      });

      const [a, b] = [
        await read(exported.invoice.id),
        await read(byHand.invoice.id),
      ];
      expect(a.status).toBe("sent");
      expect(a.invoiceNumber).toBe(b.invoiceNumber);
      expect(dateOf(a.issueDate)).toBe(dateOf(b.issueDate));
      expect(dateOf(a.dueDate)).toBe(dateOf(b.dueDate));
      expect(dateOf(a.dueDate)).toBe(dateOf(day(8)));
    });

    it.each(Object.entries(syncs))(
      "a draft there stays a draft until it is booked: %s",
      async (_, sync) => {
        // e-conomic finds an invoice booked there through its number.
        const seeded = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, seeded, false);
        await sync(seeded, provider);
        expect((await read(seeded.invoice.id)).status).toBe("draft");

        bookThere(provider);
        await sync(seeded, provider);
        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("sent");
        expect(row.invoiceNumber).toBe("2026-A");
        expect(row.issuedVatRate).toBe("25.00");
        expect(events).toEqual([]);
        expect(mails).toEqual([]);
      },
    );

    it("a draft exported before the change stays a draft", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      await forgetMark(seeded.invoice.id);
      bookThere(provider);
      fakes.requests = [];

      await syncs["sync now"](seeded);
      // Dinero is asked whether the draft is deleted, the others not at all.
      expect(fakes.requests.map((r) => r.method)).toEqual(
        provider === "dinero" ? ["GET"] : [],
      );
      await syncs["status check"](seeded, provider);
      await syncs.cron();
      const row = await read(seeded.invoice.id);
      expect(row.status).toBe("draft");
      expect(row.issuedVatRate).toBeNull();
    });

    it.each(["deleted", "paid"])(
      "a status set meanwhile is kept: %s",
      async (status) => {
        const seeded = await seedDraft();
        fakes.intercept = async (request, answer) => {
          const books =
            request.method === "PUT" ||
            /\/book$|\/invoices\/booked$/.test(request.path);
          if (!books) return undefined;
          await db
            .update(invoices)
            .set({ status })
            .where(eq(invoices.id, seeded.invoice.id));
          return answer();
        };
        await exportTo(provider, seeded, true);
        const row = await read(seeded.invoice.id);
        expect(row.status).toBe(status);
        expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
      },
    );

    it("two checks at once issue one number and one log", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      bookThere(provider);
      await Promise.all([
        syncs["sync now"](seeded),
        syncs["status check"](seeded, provider),
        syncs["sync now"](seeded),
      ]);
      expect((await read(seeded.invoice.id)).status).toBe("sent");
      const logs = await db.query.integrationSyncLogs.findMany({
        where: and(
          eq(integrationSyncLogs.operation, "mark_invoice_sent"),
          eq(integrationSyncLogs.userId, seeded.acc.userId),
        ),
      });
      expect(logs).toHaveLength(1);
    });

    describe("the link is replaced while the answer is on its way", () => {
      it.each(
        Object.entries(syncs).flatMap(([name, sync]) => [
          [name, "the same amounts", {}, sync] as const,
          [name, "other amounts", { amount: "3800.00" }, sync] as const,
        ]),
      )(
        "%s: the new draft with %s stays a draft",
        async (_, _what, change, sync) => {
          const seeded = await seedDraft({ invoiceNumber: "2026-A" });
          await exportTo(provider, seeded, false);
          bookThere(provider, PAID[provider]);
          const { id } = seeded.invoice;
          const replaced = whileAnswering(
            provider,
            await read(id),
            async () => {
              await relink(provider, id);
              await db
                .update(invoices)
                .set({ updatedAt: new Date(), ...change })
                .where(eq(invoices.id, id));
            },
          );
          await sync(seeded, provider);
          replaced();
          await expectUntouched(seeded, seeded.invoice);
        },
      );

      it.each(Object.entries(syncs))(
        "%s: a sent invoice is not paid",
        async (_, sync) => {
          const seeded = await seedDraft({ invoiceNumber: "2026-A" });
          await exportTo(provider, seeded, false);
          bookThere(provider, PAID[provider]);
          const { id } = seeded.invoice;
          await db
            .update(invoices)
            .set({ status: "sent" })
            .where(eq(invoices.id, id));
          const replaced = whileAnswering(provider, await read(id), () =>
            relink(provider, id),
          );
          await sync(seeded, provider);
          replaced();
          await expectUntouched(seeded, {
            status: "sent",
            invoiceNumber: "2026-A",
          });
        },
      );

      it("status check: a draft without the mark is not paid", async () => {
        const seeded = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, seeded, false);
        const { id } = seeded.invoice;
        await forgetMark(id);
        bookThere(provider, PAID[provider]);
        const replaced = whileAnswering(provider, await read(id), () =>
          relink(provider, id, { marked: false }),
        );
        await syncs["status check"](seeded, provider);
        replaced();
        await expectUntouched(seeded, seeded.invoice);
      });

      it("the export that books the first draft does not mark the new one", async () => {
        const seeded = await seedDraft();
        const replaced = whileBooking(() =>
          relink(provider, seeded.invoice.id),
        );
        await exportTo(provider, seeded, true);
        replaced();
        await expectUntouched(seeded, seeded.invoice);
      });
    });

    it("a credit note is not touched", async () => {
      const seeded = await seedDraft();
      await exportTo(provider, seeded, true);
      const note = await webCaller(seeded.acc).invoices.createCreditNote({
        invoiceId: seeded.invoice.id,
      });
      const before = await read(note.id);
      await exportTo(provider, { ...seeded, invoice: note as never }, true);
      const after = await read(note.id);
      expect(after.status).toBe("paid");
      expect(after.invoiceNumber).toBe(before.invoiceNumber);
      expect(after.issueDate).toEqual(before.issueDate);
    });

    it("a draft edited after the export stays a draft, also when it is paid", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      await db
        .update(invoices)
        .set({ amount: "3800.00" })
        .where(eq(invoices.id, seeded.invoice.id));
      bookThere(provider, PAID[provider]);
      await syncs["sync now"](seeded);
      await syncs.cron();
      expect((await read(seeded.invoice.id)).status).toBe("draft");
    });

    it.each([
      ["lines", addLine, "beløb uden moms 3.700,00"],
      [
        "VAT",
        (s: Seeded) => changeTemplate(s, { vatRate: "0.00" }),
        "moms 925,00",
      ],
      [
        "currency",
        (s: Seeded) => changeTemplate(s, { currency: "EUR" }),
        "valuta DKK",
      ],
    ])(
      "%s changed while it is being booked: stays a draft, and says why",
      async (_, edit, reason) => {
        const seeded = await seedDraft();
        const edited = whileBooking(() => edit(seeded));
        await exportTo(provider, seeded, true);
        edited();

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
        expect(row.issuedVatRate).toBeNull();
        const logs = await stayedDraft(seeded, provider);
        expect(logs).toHaveLength(1);
        expect(logs[0].status).toBe("error");
        expect(logs[0].errorMessage).toContain(reason);
        // As on the screens, where the placeholder number is not shown.
        expect(logs[0].errorMessage).toMatch(/^Kladden til Kunde ApS er /);
        expect(logs[0].errorMessage).not.toContain("UDKAST");
        expect(events).toEqual([]);
        expect(mails).toEqual([]);
      },
    );

    it.each(
      Object.entries(syncs).flatMap(([name, sync]) => [
        [name, "VAT", { vatRate: "0.00" }, { vatRate: "25.00" }, sync] as const,
        [
          name,
          "currency",
          { currency: "EUR" },
          { currency: "DKK" },
          sync,
        ] as const,
      ]),
    )(
      "%s: %s changed after the export stays a draft until it is changed back",
      async (_name, _what, change, back, sync) => {
        const seeded = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, seeded, false);
        await changeTemplate(seeded, change);
        bookThere(provider);
        await sync(seeded, provider);
        await sync(seeded, provider);

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.issuedVatRate).toBeNull();
        // The job runs every 15 minutes, but says it only once.
        expect(await stayedDraft(seeded, provider)).toHaveLength(1);

        await changeTemplate(seeded, back);
        await sync(seeded, provider);
        const sent = await read(seeded.invoice.id);
        expect(sent.status).toBe("sent");
        expect(sent.issuedVatRate).toBe("25.00");
        expect(sent.issuedCurrency).toBe("DKK");
        expect(events).toEqual([]);
        expect(mails).toEqual([]);
      },
    );

    it.each([
      ["lines", addLine],
      ["VAT", (s: Seeded) => changeTemplate(s, { vatRate: "0.00" })],
      ["currency", (s: Seeded) => changeTemplate(s, { currency: "EUR" })],
    ])(
      "status check: %s changed after the export is not paid, and says why",
      async (_, edit) => {
        const seeded = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, seeded, false);
        await edit(seeded);
        bookThere(provider, PAID[provider]);
        await syncs["status check"](seeded, provider);

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.issuedVatRate).toBeNull();
        expect(await stayedDraft(seeded, provider)).toHaveLength(1);
        expect(events).toEqual([]);
      },
    );

    it("status check: a paid draft exported before the change is paid as before", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      await forgetMark(seeded.invoice.id);
      bookThere(provider, PAID[provider]);
      await syncs["status check"](seeded, provider);
      expect((await read(seeded.invoice.id)).status).toBe("paid");
      expect(await stayedDraft(seeded, provider)).toEqual([]);
    });

    it("lines edited without the amount column are seen too", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      await addLine(seeded);
      await db
        .update(invoices)
        .set({ amount: "3700.00" })
        .where(eq(invoices.id, seeded.invoice.id));
      bookThere(provider);
      await syncs["sync now"](seeded);
      expect((await read(seeded.invoice.id)).status).toBe("draft");
    });

    it.each([1, -1])(
      "a rounding difference within the export's rule is sent (%s)",
      async (sign) => {
        fakes.vatOffset = sign * ROUNDING[provider];
        const booked = await seedDraft();
        await exportTo(provider, booked, true);
        expect((await read(booked.invoice.id)).status).toBe("sent");

        fakes = new AccountingFakes();
        fakes.vatOffset = sign * ROUNDING[provider];
        vi.stubGlobal("fetch", vi.fn(fakes.fetch));
        const later = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, later, false);
        bookThere(provider);
        await syncs["sync now"](later);
        expect((await read(later.invoice.id)).status).toBe("sent");
        expect(await stayedDraft(later, provider)).toEqual([]);
      },
    );

    it("VAT changed there by more than rounding stays a draft", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      const vat = 925.01 + ROUNDING[provider];
      bookThere(provider, {
        [VAT_FIELD[provider]]: vat,
        ...(provider === "dinero" && { TotalInclVat: 3700 + vat }),
        ...(provider === "economic" && { grossAmount: 3700 + vat }),
      });
      await syncs["sync now"](seeded);
      expect((await read(seeded.invoice.id)).status).toBe("draft");
    });

    it("waits when the VAT cannot be read, and the next sync takes it", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      bookThere(provider, { [VAT_FIELD[provider]]: undefined });
      await syncs["sync now"](seeded);
      expect((await read(seeded.invoice.id)).status).toBe("draft");
      const [shown] = await stayedDraft(seeded, provider);
      expect(shown.errorMessage).toContain("kunne ikke læse");
      expect(shown.errorMessage).toMatch(/^Faktura 2026-A er /);

      const { invoices: billy } = fakes.billy;
      const row = {
        billy,
        dinero: fakes.dinero.invoices,
        economic: fakes.economic.booked,
      }[provider][0];
      row[VAT_FIELD[provider]] = 925;
      await syncs["sync now"](seeded);
      expect((await read(seeded.invoice.id)).status).toBe("sent");
    });

    it("a failed sync names the draft by its client", async () => {
      const seeded = await seedDraft();
      await exportTo(provider, seeded, false);
      if (provider === "economic") {
        // Only one with a booked number is looked up there.
        await db
          .update(invoices)
          .set({ economicInvoiceNumber: 900_001 })
          .where(eq(invoices.id, seeded.invoice.id));
      }
      fakes.intercept = () => Response.json({}, { status: 400 });
      const { errors } = await syncs["sync now"](seeded);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("Kladden til Kunde ApS");
      expect(errors[0]).not.toContain("UDKAST");
    });

    it("a web page with 403 is an outage: the link and the login are kept", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      const link = await read(seeded.invoice.id);
      fakes.requests.length = 0;
      fakes.intercept = () =>
        new Response("<html><head><title>403 Forbidden</title></head></html>", {
          status: 403,
          headers: { "content-type": "text/html", server: "awselb/2.0" },
        });
      const { errors } = await syncs["sync now"](seeded);
      expect(errors.join()).toContain("svarer ikke lige nu");
      await syncs.cron();
      expect(fakes.requests.length).toBeGreaterThan(1);
      expect(await read(seeded.invoice.id)).toEqual(link);
      const logs = await db.query.integrationSyncLogs.findMany({
        where: and(
          eq(integrationSyncLogs.userId, seeded.acc.userId),
          eq(integrationSyncLogs.operation, "connection"),
        ),
      });
      expect(logs).toEqual([]);
    });

    it("an invoice already paid there becomes paid, with a number", async () => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo(provider, seeded, false);
      bookThere(provider, PAID[provider]);
      await syncs["sync now"](seeded);
      const row = await read(seeded.invoice.id);
      expect(row.status).toBe("paid");
      expect(row.issuedVatRate).toBe("25.00");
      expect(events.map((e) => e.eventType)).toEqual(["invoice.paid"]);
    });
  });

  it("Billy: an invoice approved but not mailed is sent, since it is booked", async () => {
    const seeded = await seedDraft();
    fakes.intercept = (request) =>
      request.path.endsWith("/emails")
        ? new Response("{}", { status: 503 })
        : undefined;
    await expect(
      webCaller(seeded.acc).integrations.exportInvoiceToBilly({
        invoiceId: seeded.invoice.id,
        action: "send",
      }),
    ).rejects.toThrow();
    expect((await read(seeded.invoice.id)).status).toBe("sent");
  });

  describe.each(["billy", "dinero"] as const)(
    "%s: payment webhook",
    (provider) => {
      const paidThere =
        provider === "billy"
          ? { isPaid: true, balance: 0 }
          : { PaymentStatus: "Paid" };

      async function paymentWebhook({ acc, invoice }: Seeded) {
        const row = await read(invoice.id);
        const account = `account-${acc.userId}`;
        await db
          .update(users)
          .set(
            provider === "billy"
              ? { billyOrganizationId: account }
              : { dineroOrganizationId: account },
          )
          .where(eq(users.id, acc.userId));
        vi.stubEnv("BILLY_WEBHOOK_SECRET", "secret");
        vi.stubEnv("DINERO_WEBHOOK_SECRET", "secret");
        const body = JSON.stringify(
          provider === "billy"
            ? {
                event: "invoice.paid",
                organizationId: account,
                data: {
                  invoice: { id: row.billyInvoiceId, state: "approved" },
                },
              }
            : {
                EventType: "InvoicePaid",
                Data: {
                  OrganizationId: account,
                  InvoiceId: row.dineroInvoiceGuid,
                },
              },
        );
        const { POST } = await (provider === "billy"
          ? import("@/app/api/webhooks/billy/route")
          : import("@/app/api/webhooks/dinero/route"));
        const response = await POST(
          new Request("http://localhost/webhook", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [`x-${provider}-signature`]: createHmac("sha256", "secret")
                .update(body)
                .digest(provider === "billy" ? "hex" : "base64"),
            },
            body,
          }),
        );
        vi.unstubAllEnvs();
        expect(response.status).toBe(200);
      }

      /** The errors in the activity log under Settings → Integrations. */
      const shownFailures = async ({ acc }: Seeded) =>
        (
          await webCaller(acc).integrations.getSyncHistory({
            integrationType: provider,
          })
        ).filter((log) => log.status === "error");

      /**
       * The user's edit, made while the invoice is read there. It holds the row
       * until the payment waits for it. Resolves when the edit is saved.
       */
      function editWhilePaying(
        { invoice }: Seeded,
        change: Partial<typeof invoices.$inferInsert>,
      ) {
        let edit: Promise<void> | undefined;
        fakes.intercept = async (_, answer) => {
          if (!edit) {
            await new Promise<void>((edited) => {
              edit = db.transaction(async (tx) => {
                await tx
                  .update(invoices)
                  .set(change)
                  .where(eq(invoices.id, invoice.id));
                edited();
                await vi.waitFor(
                  async () => {
                    const [waiting] = await tx
                      .select({
                        count: sql<number>`(SELECT count(*)::int FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)))`,
                      })
                      .from(invoices)
                      .limit(1);
                    expect(waiting.count).toBe(1);
                  },
                  { timeout: 20_000 },
                );
              });
            });
          }
          return answer();
        };
        return async () => {
          expect(edit).toBeDefined();
          await edit;
        };
      }

      it.each([
        ["with", true],
        ["without", false],
      ])(
        "a draft %s the mark that gets a new link while it is read stays a draft",
        async (_, marked) => {
          const seeded = await seedDraft();
          await exportTo(provider, seeded, false);
          const { id } = seeded.invoice;
          if (!marked) await forgetMark(id);
          bookThere(provider, paidThere);
          const replaced = whileAnswering(provider, await read(id), () =>
            relink(provider, id, { marked }),
          );
          await paymentWebhook(seeded);
          replaced();
          await expectUntouched(seeded, seeded.invoice);
          expect(await shownFailures(seeded)).toEqual([]);
        },
      );

      it("a sent invoice that gets a new link just before it is saved is not paid", async () => {
        const seeded = await seedDraft({ invoiceNumber: "2026-A" });
        await exportTo(provider, seeded, false);
        const { id } = seeded.invoice;
        await db
          .update(invoices)
          .set({ status: "sent" })
          .where(eq(invoices.id, id));
        const { webhook } = await db.transaction(async (tx) => {
          await relink(provider, id, { conn: tx });
          const webhook = paymentWebhook(seeded);
          await vi.waitFor(
            async () => {
              const [blocked] = await tx.execute<{ count: number }>(
                sql`SELECT count(*)::int AS count FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
              );
              expect(blocked.count).toBe(1);
            },
            { timeout: 20_000 },
          );
          return { webhook };
        });
        await webhook;
        await expectUntouched(seeded, {
          status: "sent",
          invoiceNumber: "2026-A",
        });
        const shown = await webCaller(seeded.acc).integrations.getSyncHistory({
          integrationType: provider,
        });
        expect(
          shown.filter((log) => log.operation.startsWith("webhook_")),
        ).toEqual([]);
      });

      it("gives a booked draft its number first", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        bookThere(provider, paidThere);
        await paymentWebhook(seeded);

        const paid = await read(seeded.invoice.id);
        expect(paid.status).toBe("paid");
        expect(paid.invoiceNumber).not.toMatch(/^UDKAST/);
        expect(events.map((e) => e.eventType)).toEqual(["invoice.paid"]);
      });

      it("a draft edited after the export stays a draft, without a number", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await db
          .update(invoices)
          .set({ amount: "3800.00" })
          .where(eq(invoices.id, seeded.invoice.id));
        bookThere(provider, paidThere);
        await paymentWebhook(seeded);

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
        expect(row.issuedVatRate).toBeNull();
        expect(events).toEqual([]);
        expect(mails).toEqual([]);
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).toContain("3.800,00");
        expect(shown.errorMessage).toContain("Ret beløbet");
        expect(shown.errorMessage).toMatch(/^Kladden til Kunde ApS er betalt/);
        expect(shown.errorMessage).not.toContain("UDKAST");
        expect(shown.itemsFailed).toBe(1);
      });

      it.each([
        ["VAT", { vatRate: "0.00" }, "moms 925,00"],
        ["currency", { currency: "EUR" }, "valuta DKK"],
      ])(
        "%s changed after the export stays a draft, and says why",
        async (_, change, reason) => {
          const seeded = await seedDraft();
          await exportTo(provider, seeded, false);
          await changeTemplate(seeded, change);
          bookThere(provider, paidThere);
          await paymentWebhook(seeded);

          const row = await read(seeded.invoice.id);
          expect(row.status).toBe("draft");
          expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
          expect(row.issuedVatRate).toBeNull();
          expect(events).toEqual([]);
          const shown = await shownFailures(seeded);
          expect(shown).toHaveLength(1);
          expect(shown[0].operation).toBe("register_payment");
          expect(shown[0].errorMessage).toContain(reason);
        },
      );

      it("waits when the invoice cannot be read, and takes the next delivery", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        bookThere(provider, paidThere);
        fakes.intercept = () => new Response("{}", { status: 403 });
        await paymentWebhook(seeded);
        expect((await read(seeded.invoice.id)).status).toBe("draft");
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).toContain("kunne ikke kontrolleres");
        expect(shown.errorMessage).toContain("Synkroniser nu");

        fakes.intercept = undefined;
        await paymentWebhook(seeded);
        expect((await read(seeded.invoice.id)).status).toBe("paid");
        expect(await shownFailures(seeded)).toHaveLength(1);
      });

      it("does not guess when the answer has no net amount", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        bookThere(provider, {
          ...paidThere,
          ...(provider === "billy"
            ? { amount: undefined }
            : { TotalExclVat: undefined }),
        });
        await paymentWebhook(seeded);
        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
        expect(await shownFailures(seeded)).toHaveLength(1);
      });

      it("a draft exported before the change is paid as before", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await forgetMark(seeded.invoice.id);
        bookThere(provider, paidThere);
        await paymentWebhook(seeded);
        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("paid");
        expect(row.invoiceNumber).toBe(seeded.invoice.invoiceNumber);
        expect(await shownFailures(seeded)).toEqual([]);
      });

      it("a draft exported before the change and edited since stays a draft", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await forgetMark(seeded.invoice.id);
        bookThere(provider, paidThere);
        await db
          .update(invoices)
          .set({ amount: "3800.00" })
          .where(eq(invoices.id, seeded.invoice.id));
        await paymentWebhook(seeded);
        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.issuedVatRate).toBeNull();
        expect(events).toEqual([]);
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).toContain("3.800,00");
        // No sync looks at it, so correcting the amount alone does nothing.
        expect(shown.errorMessage).not.toMatch(/Ret beløbet|Synkroniser nu/);
        expect(shown.errorMessage).toContain("markér den selv");
      });

      it("a draft exported before the change that cannot be read is not sent to Sync now", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await forgetMark(seeded.invoice.id);
        bookThere(provider, paidThere);
        fakes.intercept = () => new Response("{}", { status: 403 });
        await paymentWebhook(seeded);
        expect((await read(seeded.invoice.id)).status).toBe("draft");
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).toContain("kunne ikke kontrolleres");
        expect(shown.errorMessage).not.toContain("Synkroniser nu");
        expect(shown.errorMessage).toContain("markér den selv");
      });

      it("does not blame the amount when the draft cannot be issued", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        bookThere(provider, paidThere);
        numbering.fails = true;
        await paymentWebhook(seeded);
        expect((await read(seeded.invoice.id)).status).toBe("draft");
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).not.toContain("beløbet");
        expect(shown.errorMessage).toContain("Synkroniser nu");
      });

      it("an amount corrected just before the payment is saved is not paid", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await forgetMark(seeded.invoice.id);
        bookThere(provider, paidThere);

        const edited = editWhilePaying(seeded, { amount: "3800.00" });
        await paymentWebhook(seeded);
        await edited();

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("draft");
        expect(row.issuedVatRate).toBeNull();
        expect(events).toEqual([]);
        const [shown] = await shownFailures(seeded);
        expect(shown.errorMessage).toContain("3.800,00");
      });

      it("locks the VAT the draft has when the payment is saved", async () => {
        const seeded = await seedDraft();
        await exportTo(provider, seeded, false);
        await forgetMark(seeded.invoice.id);
        bookThere(provider, paidThere);
        const [template] = await db
          .insert(invoiceTemplates)
          .values({
            userId: seeded.acc.userId,
            organizationId: seeded.acc.orgId,
            name: "Uden moms",
            vatRate: "0.00",
          })
          .returning();

        const edited = editWhilePaying(seeded, { templateId: template.id });
        await paymentWebhook(seeded);
        await edited();

        const row = await read(seeded.invoice.id);
        expect(row.status).toBe("paid");
        expect(row.issuedVatRate).toBe("0.00");
        expect(events.map((e) => e.eventType)).toEqual(["invoice.paid"]);
      });

      it.each([
        ["deleted", "deleted"],
        // Sent by the user meanwhile: the payment still counts.
        ["sent", "paid"],
      ])(
        "a status the user sets while the invoice is read: %s ends as %s",
        async (status, end) => {
          const seeded = await seedDraft();
          await exportTo(provider, seeded, false);
          await forgetMark(seeded.invoice.id);
          bookThere(provider, paidThere);
          fakes.intercept = async (_, answer) => {
            await db
              .update(invoices)
              .set({ status })
              .where(eq(invoices.id, seeded.invoice.id));
            return answer();
          };
          await paymentWebhook(seeded);
          expect((await read(seeded.invoice.id)).status).toBe(end);
          expect(await shownFailures(seeded)).toEqual([]);
        },
      );
    },
  );

  it.each(Object.entries(syncs))(
    "e-conomic, %s: an older invoice known by its booked number only is not paid when it gets a new draft",
    async (_, sync) => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo("economic", seeded, false);
      bookThere("economic", PAID.economic);
      const { id } = seeded.invoice;
      await db
        .update(invoices)
        .set({
          status: "sent",
          economicDraftInvoiceNumber: null,
          economicInvoiceNumber: 900_001,
        })
        .where(eq(invoices.id, id));
      const replaced = whileAnswering("economic", await read(id), () =>
        relink("economic", id),
      );
      await sync(seeded, "economic");
      replaced();
      await expectUntouched(seeded, {
        status: "sent",
        invoiceNumber: "2026-A",
      });
    },
  );

  it.each(Object.entries(syncs))(
    "e-conomic, %s: an older invoice known by its booked number only is still paid",
    async (_, sync) => {
      const seeded = await seedDraft({ invoiceNumber: "2026-A" });
      await exportTo("economic", seeded, false);
      bookThere("economic", PAID.economic);
      const { id } = seeded.invoice;
      await db
        .update(invoices)
        .set({
          status: "sent",
          economicDraftInvoiceNumber: null,
          economicInvoiceNumber: 900_001,
        })
        .where(eq(invoices.id, id));
      await sync(seeded, "economic");
      expect((await read(id)).status).toBe("paid");
    },
  );

  it("Billy: a voided invoice is not sent", async () => {
    const seeded = await seedDraft();
    await exportTo("billy", seeded, false);
    bookThere("billy", { state: "voided" });
    await syncs["sync now"](seeded);
    expect((await read(seeded.invoice.id)).status).toBe("draft");
  });

  it("the VAT is locked as it was when the invoice became sent", async () => {
    const seeded = await seedDraft();
    await exportTo("billy", seeded, true);
    await db
      .update(invoiceTemplates)
      .set({ vatRate: "0.00" })
      .where(eq(invoiceTemplates.userId, seeded.acc.userId));
    expect((await read(seeded.invoice.id)).issuedVatRate).toBe("25.00");
  });

  describe("reminders", () => {
    /** The daily crons, on a day counted from now. */
    async function crons(offset: number) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(
        new Date(`${addDaysToDateStr(copenhagenToday(), offset)}T06:40:00Z`),
      );
      await cron("invoice-overdue");
      await cron("reminders");
      vi.useRealTimers();
    }
    const remind = (seeded: Seeded) =>
      db
        .update(clients)
        .set({ autoReminderEnabled: true })
        .where(eq(clients.id, seeded.client.id));

    it("an old invoice gets no reminder or overdue notice right away", async () => {
      const seeded = await seedDraft({
        issueDate: day(-50),
        dueDate: day(-36),
      });
      await remind(seeded);
      await exportTo("dinero", seeded, true);
      expect(dateOf((await read(seeded.invoice.id)).dueDate)).toBe(
        dateOf(day(-36)),
      );

      for (const offset of [0, 1, 9]) {
        await crons(offset);
        expect((await read(seeded.invoice.id)).status).toBe("sent");
      }
      expect([mails, notices, events]).toEqual([[], [], []]);

      await crons(10);
      expect((await read(seeded.invoice.id)).status).toBe("overdue");
      expect(mails).toHaveLength(1);
    });

    it("an overdue invoice marked by hand in the list still waits", async () => {
      const seeded = await seedDraft({
        issueDate: day(-50),
        dueDate: day(-36),
      });
      await remind(seeded);
      await exportTo("dinero", seeded, true);
      await webCaller(seeded.acc).integrations.batchMarkOverdue();
      expect((await read(seeded.invoice.id)).status).toBe("overdue");
      await crons(1);
      expect(mails).toEqual([]);
    });

    it("the friendly reminder does not go out for one that is nearly due", async () => {
      const seeded = await seedDraft({ dueDate: day(2) });
      fakes.economic.daysOfCredit = 3;
      await remind(seeded);
      await exportTo("economic", seeded, true);
      await crons(0);
      await crons(1);
      expect(mails).toEqual([]);
    });

    it("waits for the due date the client has got from the accounting system", async () => {
      const seeded = await seedDraft({ issueDate: day(-1), dueDate: day(7) });
      await remind(seeded);
      await webCaller(seeded.acc).integrations.exportInvoiceToBilly({
        invoiceId: seeded.invoice.id,
        action: "approve",
        paymentTermsDays: 30,
      });
      for (const offset of [5, 8, 20]) await crons(offset);
      expect(mails).toEqual([]);
      expect((await read(seeded.invoice.id)).status).toBe("sent");

      // Due on day 29: one friendly reminder before it, a real one after it.
      await crons(27);
      expect(mails).toHaveLength(1);
      expect((await read(seeded.invoice.id)).status).toBe("sent");
      await crons(30);
      expect(mails).toHaveLength(2);
      expect((await read(seeded.invoice.id)).status).toBe("overdue");
    });

    it("uses a due date changed in the accounting system before booking", async () => {
      const seeded = await seedDraft({ issueDate: day(-1), dueDate: day(7) });
      await remind(seeded);
      await exportTo("billy", seeded, false);
      bookThere("billy", { dueDate: addDaysToDateStr(today(), 40) });
      await syncs["sync now"](seeded);
      await crons(30);
      expect(mails).toEqual([]);
    });

    /** Answers a call with some fields of the invoice changed. */
    const answerWith = (
      matches: (method: string, path: string) => boolean,
      over: Row,
    ) => {
      fakes.intercept = async (request, answer) => {
        if (!matches(request.method, request.path)) return undefined;
        const response = answer();
        const body = (await response.json()) as Row;
        const change = (row: Row) => ({ ...row, ...over });
        return Response.json(
          body.invoice
            ? { invoice: change(body.invoice as Row) }
            : body.invoices
              ? { invoices: (body.invoices as Row[]).map(change) }
              : change(body),
          { status: response.status },
        );
      };
    };
    const isBooking = (method: string, path: string) =>
      method === "PUT" ||
      (method === "POST" && /\/book$|\/invoices\/booked$/.test(path));
    const dueIn = (days: number) => addDaysToDateStr(today(), days);
    /** The due date later syncs find in the export's log. */
    const markedDueDate = async ({ invoice }: Seeded) => {
      const [log] = await db
        .select({ metadata: integrationSyncLogs.metadata })
        .from(integrationSyncLogs)
        .where(
          and(
            eq(integrationSyncLogs.operation, "link_invoice_draft"),
            sql`${integrationSyncLogs.metadata}->>'invoiceId' = ${invoice.id}`,
          ),
        );
      return (log.metadata as Row).dueDate;
    };
    /** Due three days ago here. */
    // Regnes i hver prøve: filen kan være indlæst før midnat og køre efter.
    const late = () => ({ issueDate: day(-12), dueDate: day(-3) });

    it("e-conomic: nothing goes out before the due date it worked out itself", async () => {
      const seeded = await seedDraft(late());
      fakes.economic.daysOfCredit = 38;
      await remind(seeded);
      await exportTo("economic", seeded, true);
      expect(await markedDueDate(seeded)).toBe(dueIn(26));

      // Past the ten days a late invoice waits, and up to the due date.
      for (const offset of [0, 11, 22]) await crons(offset);
      expect([mails, notices, events]).toEqual([[], [], []]);
      await crons(26);
      expect((await read(seeded.invoice.id)).status).toBe("sent");

      mails.length = 0;
      await crons(27);
      expect((await read(seeded.invoice.id)).status).toBe("overdue");
      expect(mails).toHaveLength(1);
    });

    it.each(["billy", "economic"] as const)(
      "%s: the date in the answer to the booking counts most",
      async (provider) => {
        const seeded = await seedDraft(late());
        await remind(seeded);
        answerWith(isBooking, { dueDate: dueIn(40) });
        await exportTo(provider, seeded, true);
        expect(await markedDueDate(seeded)).toBe(dueIn(40));
        for (const offset of [11, 36]) await crons(offset);
        expect((await read(seeded.invoice.id)).status).toBe("sent");
        expect(mails).toEqual([]);
      },
    );

    it.each(["billy", "dinero", "economic"] as const)(
      "%s: a date changed there is read back with the draft",
      async (provider) => {
        const over =
          provider === "dinero"
            ? { PaymentConditionNumberOfDays: 38 }
            : { dueDate: dueIn(26) };
        const seeded = await seedDraft(late());
        await remind(seeded);
        answerWith((method) => method === "GET", over);
        await exportTo(provider, seeded, false);
        expect(await markedDueDate(seeded)).toBe(dueIn(26));

        const booked = await seedDraft(late());
        await remind(booked);
        answerWith(() => true, over);
        await exportTo(provider, booked, true);
        for (const offset of [11, 22]) await crons(offset);
        expect((await read(booked.invoice.id)).status).toBe("sent");
        expect(mails).toEqual([]);
      },
    );

    it("e-conomic: a later sync knows the date when the booked invoice has none", async () => {
      const seeded = await seedDraft({ ...late(), invoiceNumber: "2026-A" });
      fakes.economic.daysOfCredit = 38;
      await remind(seeded);
      await exportTo("economic", seeded, false);
      bookThere("economic", { dueDate: undefined });
      await syncs["sync now"](seeded);
      for (const offset of [11, 22]) await crons(offset);
      expect((await read(seeded.invoice.id)).status).toBe("sent");
      expect(mails).toEqual([]);
    });

    it.each([undefined, null, "", "18/1 2027", "2027-02-31", 20270118])(
      "e-conomic: with an unreadable due date (%s) the reminders are as before",
      async (dueDate) => {
        const seeded = await seedDraft(late());
        await remind(seeded);
        answerWith(() => true, { dueDate });
        await exportTo("economic", seeded, true);
        for (const offset of [0, 9]) await crons(offset);
        expect((await read(seeded.invoice.id)).status).toBe("sent");
        expect(mails).toEqual([]);
        await crons(10);
        expect((await read(seeded.invoice.id)).status).toBe("overdue");
        expect(mails).toHaveLength(1);
      },
    );

    it("an invoice with time left follows the usual dates", async () => {
      const seeded = await seedDraft({ issueDate: day(0), dueDate: day(14) });
      await remind(seeded);
      await exportTo("billy", seeded, true);
      await crons(10);
      expect(mails).toHaveLength(0);
      await crons(12);
      expect(mails).toHaveLength(1);
      await crons(15);
      expect(mails).toHaveLength(2);
    });
  });

  it("the script counts only drafts exported before the change, and changes nothing", async () => {
    const old = await seedDraft();
    await exportTo("billy", old, false);
    await forgetMark(old.invoice.id);
    const current = await seedDraft();
    await exportTo("billy", current, false);

    const count = () => {
      const out = execFileSync(
        "node",
        ["scripts/count-unfollowed-exports.mjs"],
        { env: process.env, encoding: "utf8" },
      );
      const line = out.split("\n").find((l) => /^billy\s+draft\s/.test(l));
      return Number(line?.trim().split(/\s+/).at(-1) ?? 0);
    };
    const before = count();
    await forgetMark(current.invoice.id);
    expect(count()).toBe(before + 1);
    expect(before).toBeGreaterThan(0);
    expect((await read(old.invoice.id)).status).toBe("draft");
  });
});
