/**
 * The steps `invoices.create` and `invoices.generateFromTimeEntries` share:
 * the due date fallback and the mail about the first invoice.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  emailPreferences,
  invoiceTemplates,
  timeEntries,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/email/engagement", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/engagement")>()),
  sendFirstInvoiceEmail: mail.send,
}));

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;

async function seedClient(account: Account, paymentTermsDays?: number) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      name: "Kunde ApS",
      paymentTermsDays,
    } as never)
    .returning();
  return client.id;
}

async function seedTemplate(
  account: Account,
  paymentTermsDays: number,
  isDefault = false,
) {
  const [template] = await db
    .insert(invoiceTemplates)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      name: `Skabelon ${paymentTermsDays}`,
      paymentTermsDays,
      isDefault,
    } as never)
    .returning();
  return template.id;
}

type Extra = { templateId?: string; dueDate?: string };
const ways = {
  create: async (account: Account, clientId: string, extra: Extra = {}) =>
    webCaller(account).invoices.create({
      clientId,
      amount: "1234.00",
      issueDate: "2026-12-01",
      ...extra,
    } as never),
  generateFromTimeEntries: async (
    account: Account,
    clientId: string,
    { dueDate }: Extra = {},
  ) => {
    const [entry] = await db
      .insert(timeEntries)
      .values({
        userId: account.userId,
        organizationId: account.orgId,
        clientId,
        description: "Arbejde",
        hours: "2",
        billableRate: "617",
        date: new Date(),
      } as never)
      .returning();
    const { invoice } = await webCaller(
      account,
    ).invoices.generateFromTimeEntries({
      clientId,
      timeEntryIds: [entry.id],
      dueDate,
    });
    return invoice;
  },
};

/** Whole days from the issue date to the due date. */
const terms = (invoice: { issueDate: Date; dueDate: Date | null }) =>
  Math.round(
    (Date.parse(invoice.dueDate?.toISOString().slice(0, 10) ?? "") -
      Date.parse(invoice.issueDate.toISOString().slice(0, 10))) /
      DAY,
  );

describe.skipIf(!enabled).each(["create", "generateFromTimeEntries"] as const)(
  "invoices.%s",
  (way) => {
    let account: Account;
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
      mail.send.mockReset().mockResolvedValue(undefined);
      account = await seedAccount();
      await seedCompanyProfile(account);
      return () => vi.useRealTimers();
    });

    it("uses the given due date", async () => {
      const clientId = await seedClient(account, 30);
      const invoice = await ways[way](account, clientId, {
        dueDate: "2026-12-06",
      });
      expect(terms(invoice)).toBe(5);
    });

    it("uses the client's payment terms before the default template", async () => {
      await seedTemplate(account, 21, true);
      const clientId = await seedClient(account, 30);
      expect(terms(await ways[way](account, clientId))).toBe(30);
    });

    it("uses the default template when the client has no terms", async () => {
      await seedTemplate(account, 10);
      await seedTemplate(account, 21, true);
      const clientId = await seedClient(account);
      expect(terms(await ways[way](account, clientId))).toBe(21);
    });

    it("falls back to 14 days", async () => {
      const clientId = await seedClient(account);
      expect(terms(await ways[way](account, clientId))).toBe(14);
    });

    it("mails about the first invoice only", async () => {
      const clientId = await seedClient(account);
      const invoice = await ways[way](account, clientId);
      await ways[way](account, clientId);
      expect(mail.send).toHaveBeenCalledTimes(1);
      const [params] = mail.send.mock.calls[0];
      expect(params).toEqual({
        to: `${account.userId}@device.test`,
        userName: "Enhed Test",
        invoiceNumber: invoice.invoiceNumber,
        amount: expect.stringMatching(/^1\.234\skr\.$/),
        clientName: "Kunde ApS",
        userId: account.userId,
        organizationId: account.orgId,
      });
    });

    it("sends no mail when milestone mails are off", async () => {
      await db
        .insert(emailPreferences)
        .values({ userId: account.userId, onboardingMilestones: false })
        .onConflictDoUpdate({
          target: emailPreferences.userId,
          set: { onboardingMilestones: false },
        });
      await ways[way](account, await seedClient(account));
      expect(mail.send).not.toHaveBeenCalled();
    });

    it("keeps the invoice when the mail fails", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      mail.send.mockRejectedValue(new Error("mail down"));
      const invoice = await ways[way](account, await seedClient(account));
      const saved = await db.query.invoices.findFirst({
        where: (t) => eq(t.id, invoice.id),
      });
      expect(saved?.status).toBe("draft");
      log.mockRestore();
    });
  },
);

describe.skipIf(!enabled)("invoices.create with a chosen template", () => {
  it("uses the chosen template before the default one", async () => {
    const account = await seedAccount();
    await seedCompanyProfile(account);
    await seedTemplate(account, 21, true);
    const templateId = await seedTemplate(account, 10);
    const clientId = await seedClient(account);
    expect(terms(await ways.create(account, clientId, { templateId }))).toBe(
      10,
    );
  });
});
