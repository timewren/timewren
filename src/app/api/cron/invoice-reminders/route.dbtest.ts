/**
 * The amounts in mails to the client must be the ones on the invoice PDF:
 * including VAT and in the invoice's currency. Runs the reminder cron and
 * invoices.sendEmail against a real database; only the mail transport and
 * the PDF rendering are stubbed.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoices,
  invoiceTemplates,
} from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const mails = vi.hoisted(() => [] as { to: string; html: string }[]);

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@example.com",
  resend: {
    emails: {
      send: async (mail: { to: string; html: string }) => {
        mails.push(mail);
        return { data: { id: `mail-${mails.length}` }, error: null };
      },
    },
  },
}));
vi.mock("@/lib/email/transport", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/transport")>()),
  isMailAvailable: () => true,
}));
vi.mock("@/lib/invoice-pdf", async (orig) => ({
  ...(await orig<typeof import("@/lib/invoice-pdf")>()),
  renderInvoicePdfBuffer: async () => Buffer.from("pdf"),
}));

const { GET } = await import("./route");
const runCron = () =>
  (GET as unknown as (r: Request) => Promise<unknown>)(
    new Request("http://localhost/api/cron/invoice-reminders"),
  );

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;

async function seedInvoice(
  opts: {
    vatTreatment?: string;
    currency?: string;
    /** Days since the due date; negative = due in the future. */
    overdueDays?: number;
  } = {},
) {
  const acc = await seedAccount();
  await db.insert(companyProfiles).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Momsfirma ApS",
    email: "faktura@momsfirma.test",
    vatRegistered: true,
  } as never);
  if (opts.currency) {
    await db.insert(invoiceTemplates).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Standard",
      isDefault: true,
      currency: opts.currency,
      vatRate: "25.00",
    } as never);
  }
  const email = `${acc.userId}@kunde.test`;
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      email,
      cvrNumber: "12345678",
      autoReminderEnabled: true,
    } as never)
    .returning();
  const overdueDays = opts.overdueDays ?? 30;
  const dueDate = new Date(Date.now() - overdueDays * DAY - 60_000);
  const [invoice] = await db
    .insert(invoices)
    .values({
      invoiceNumber: "INV-001",
      clientId: client.id,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "7000.00",
      status: overdueDays > 0 ? "overdue" : "sent",
      vatTreatment: opts.vatTreatment ?? null,
      issueDate: new Date(dueDate.getTime() - 14 * DAY),
      dueDate,
    } as never)
    .returning();
  const mail = () => {
    const found = mails.filter((m) => m.to === email);
    expect(found).toHaveLength(1);
    // React splits text with comment nodes; the reader sees plain text.
    return found[0].html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ");
  };
  return { acc, invoice, mail };
}

describe.skipIf(!enabled)("amounts in invoice mails", () => {
  beforeEach(() => {
    mails.length = 0;
  });

  it("the reminder claims the total incl. VAT, with interest on that total", async () => {
    const { mail } = await seedInvoice();
    await runCron();
    // 8,750 + fee 100 + compensation 310 + 30 days at 9.6 % of 8,750.
    expect(mail()).toContain("8.750,00 kr.");
    expect(mail()).toContain("69,04 kr.");
    expect(mail()).toContain("9.229,04 kr.");
    expect(mail()).not.toContain("7.000,00");
  });

  it("the friendly reminder shows the total incl. VAT", async () => {
    const { mail } = await seedInvoice({ overdueDays: -2 });
    await runCron();
    expect(mail()).toContain("8.750,00 kr.");
  });

  it("a reverse-charge invoice is claimed without VAT", async () => {
    const { mail } = await seedInvoice({ vatTreatment: "reverse_charge" });
    await runCron();
    expect(mail()).toContain("7.000,00 kr.");
    expect(mail()).not.toContain("8.750,00");
  });

  it("a EUR invoice is claimed in EUR, without the fixed DKK charges", async () => {
    const { mail } = await seedInvoice({ currency: "EUR" });
    await runCron();
    expect(mail()).toContain("8.750,00 EUR");
    // Only the interest is added: 100 and 310 are statutory DKK amounts.
    expect(mail()).toContain("8.819,04 EUR");
    expect(mail()).not.toContain("kr.");
  });

  it("the invoice mail shows the total incl. VAT in the invoice's currency", async () => {
    const dkk = await seedInvoice();
    await webCaller(dkk.acc).invoices.sendEmail({ id: dkk.invoice.id });
    expect(dkk.mail()).toContain("8.750,00 kr.");

    const eur = await seedInvoice({ currency: "EUR" });
    await webCaller(eur.acc).invoices.sendEmail({ id: eur.invoice.id });
    expect(eur.mail()).toContain("8.750,00 EUR");

    // The stored amount is untouched.
    const row = await db.query.invoices.findFirst({
      where: eq(invoices.id, dkk.invoice.id),
    });
    expect(row?.amount).toBe("7000.00");
  });
});
