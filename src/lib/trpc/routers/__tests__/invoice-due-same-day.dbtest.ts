/**
 * An invoice can be due on the day it is issued. Some databases
 * refuse a due date before the invoice date (check_invoice_dates in
 * docs/legacy-migrations), and a new test database does not, so the stored
 * values are compared here.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { renewPackageInTx } from "@/lib/prepaid/renew-package";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "../ext/__tests__/fixture";
import {
  seedClient,
  seedEntry,
  seedInvoice,
  seedPackage,
  seedProject,
} from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const TODAY = "2026-12-01";
const midnight = (day: string) => new Date(`${day}T00:00:00Z`);

/** The stored dates, after the check some databases make. */
async function storedDates(invoiceId: string) {
  const row = await db.query.invoices.findFirst({
    where: eq(invoices.id, invoiceId),
    columns: { issueDate: true, dueDate: true },
  });
  if (!row?.dueDate) throw new Error("The invoice has no due date");
  expect(row.dueDate.getTime()).toBeGreaterThanOrEqual(row.issueDate.getTime());
  return row;
}

describe.skipIf(!enabled)("invoice due on the invoice date", () => {
  let account: Account;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: new Date(`${TODAY}T14:00:00Z`),
      toFake: ["Date"],
    });
    account = await seedAccount();
    await seedCompanyProfile(account);
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    { name: "0 days of payment terms", terms: 0, dueDate: undefined },
    { name: "today chosen as due date", terms: 14, dueDate: TODAY },
  ])("from time entries: $name", async ({ terms, dueDate }) => {
    const client = await seedClient(account, { paymentTermsDays: terms });
    const entry = await seedEntry(account, { clientId: client.id });
    const { invoice } = await webCaller(
      account,
    ).invoices.generateFromTimeEntries({
      clientId: client.id,
      timeEntryIds: [entry.id],
      dueDate,
    });
    expect(await storedDates(invoice.id)).toEqual({
      issueDate: midnight(TODAY),
      dueDate: midnight(TODAY),
    });
  });

  it("from a job, for a client with 0 days of payment terms", async () => {
    const client = await seedClient(account, { paymentTermsDays: 0 });
    const project = await seedProject(account, client.id);
    await seedEntry(account, { projectId: project.id });
    const { invoice } = await webCaller(account).jobs.invoicing.createDraft({
      projectId: project.id,
      mode: "time_and_materials",
    });
    expect(await storedDates(invoice.id)).toEqual({
      issueDate: midnight(TODAY),
      dueDate: midnight(TODAY),
    });
  });

  it("created with a time of day in both dates", async () => {
    const client = await seedClient(account);
    const invoice = await webCaller(account).invoices.create({
      clientId: client.id,
      amount: "100.00",
      issueDate: `${TODAY}T14:00:00Z`,
      dueDate: `${TODAY}T10:00:00Z`,
    });
    expect(await storedDates(invoice.id)).toEqual({
      issueDate: midnight(TODAY),
      dueDate: midnight(TODAY),
    });
  });

  it("an older draft with a time of day can be made due the same day", async () => {
    const client = await seedClient(account);
    const draft = await seedInvoice(account, client.id, {
      status: "draft",
      issueDate: new Date(`${TODAY}T14:00:00Z`),
      dueDate: midnight("2026-12-15"),
    });
    await webCaller(account).invoices.update({ id: draft.id, dueDate: TODAY });
    expect((await storedDates(draft.id)).dueDate).toEqual(midnight(TODAY));
  });

  it("a card renewed after Danish midnight, and an older draft from then, can be issued later", async () => {
    const client = await seedClient(account, { paymentTermsDays: 0 });
    const card = await seedPackage(account, client.id);
    // 00:30 on 2 December in Denmark
    const night = new Date(`${TODAY}T23:30:00Z`);
    const { draftInvoiceId } = await db.transaction((tx) =>
      renewPackageInTx(tx, card, night),
    );
    if (!draftInvoiceId) throw new Error("The renewal made no draft");
    expect(await storedDates(draftInvoiceId)).toEqual({
      issueDate: midnight("2026-12-02"),
      dueDate: midnight("2026-12-02"),
    });
    await db
      .update(invoices)
      .set({ createdAt: night })
      .where(eq(invoices.id, draftInvoiceId));
    const older = await seedInvoice(account, client.id, {
      status: "draft",
      createdAt: night,
      issueDate: night,
      dueDate: night,
    });

    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    for (const id of [draftInvoiceId, older.id]) {
      await webCaller(account).invoices.transition({ id, newStatus: "sent" });
      expect(await storedDates(id)).toEqual({
        issueDate: midnight("2026-12-05"),
        dueDate: midnight("2026-12-05"),
      });
    }
  });
});
