import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InvoiceEmail } from "@/components/email/InvoiceEmail";
import { InvoiceReminderEmail } from "@/components/email/InvoiceReminderEmail";
import { MessageEmail } from "@/components/email/MessageEmail";
import { MonthlyClientStatusEmail } from "@/components/email/MonthlyClientStatusEmail";
import { PortalInvitationEmail } from "@/components/email/PortalInvitationEmail";

const send = vi.fn();
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "TimeTrack <noreply@timetrack.dk>",
  resend: { emails: { send: (...args: unknown[]) => send(...args) } },
}));
vi.mock("../logger", () => ({
  logEmailSkipped: vi.fn(),
  withEmailLogging: (_ctx: unknown, fn: () => Promise<unknown>) => fn(),
}));

const { renderEmail } = await import("../render-email");
const { customerReplyTo } = await import("../customer-sender");
const { sendLowBalanceAlert, sendExpiryWarning } = await import("../prepaid");
const { sendApprovalRequestEmail } = await import("../approval-request");

const SENDER = "Mette Hansen Design";
const CVR = "39413892";

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue({ data: { id: "x" }, error: null });
  process.env.RESEND_API_KEY = "test";
});

const customerMails = {
  invoice: createElement(InvoiceEmail, {
    invoiceNumber: "1001",
    clientName: "Eksempel ApS",
    amount: "8125.00",
    dueDate: "2026-12-31",
    senderName: SENDER,
    senderEmail: "mette@example.dk",
  }),
  reminder: createElement(InvoiceReminderEmail, {
    clientName: "Eksempel ApS",
    senderName: SENDER,
    invoiceNumber: "1001",
    amount: 8125,
    dueDate: "31.12.2026",
    reminder: null,
    portalUrl: null,
  }),
  portal: createElement(PortalInvitationEmail, {
    clientName: "Eksempel ApS",
    senderName: SENDER,
    senderEmail: "mette@example.dk",
    portalUrl: "https://timetrack.dk/portal/abc",
    accessType: "token",
  }),
  monthlyStatus: createElement(MonthlyClientStatusEmail, {
    clientName: "Eksempel ApS",
    senderName: SENDER,
    monthLabel: "november 2026",
    totalHours: 12,
    projects: [],
    packages: [],
    pendingApprovals: 0,
    personalNote: null,
    portalUrl: null,
    logoUrl: null,
  }),
  message: createElement(MessageEmail, {
    heading: "Dit klippekort er fornyet",
    message: "Hej Lars,\n\nEn ny periode er klar.",
    audience: "kunde",
    senderName: SENDER,
  }),
};

describe("mails til en slutkunde", () => {
  it.each(Object.entries(customerMails))(
    "%s viser afsenderens firma og ikke vores firmalinje",
    async (_name, mail) => {
      const { html, text } = await renderEmail(mail);
      expect(html).toContain(SENDER);
      expect(html).not.toContain(CVR);
      expect(html).not.toContain("mark-64");
      expect(html).toMatch(/via[\s\S]*TimeTrack/);
      expect(text).not.toContain(CVR);
    },
  );

  const prepaid = {
    to: "lars@kunde.dk",
    recipientName: "Eksempel ApS",
    clientName: "Eksempel ApS",
    packageName: "Klippekort 20 timer",
    remainingHours: "2",
    senderName: SENDER,
    senderEmail: "mette@example.dk",
  };
  const senders = {
    lowBalance: (recipient: "client" | "owner") =>
      sendLowBalanceAlert({
        ...prepaid,
        recipient,
        totalHours: "20",
        percentageRemaining: 10,
      }),
    expiry: (recipient: "client" | "owner") =>
      sendExpiryWarning({
        ...prepaid,
        recipient,
        expiryDate: "2027-01-12",
        daysUntilExpiry: 7,
      }),
  };

  it.each(Object.entries(senders))(
    "%s: kundens svar går til afsenderen, og brugerens egen mail er uændret",
    async (_name, sendIt) => {
      await sendIt("client");
      expect(send.mock.calls[0][0].replyTo).toBe("mette@example.dk");
      expect(send.mock.calls[0][0].html).not.toContain(CVR);
      await sendIt("owner");
      expect(send.mock.calls[1][0].replyTo).toBeUndefined();
      expect(send.mock.calls[1][0].html).toContain(CVR);
    },
  );

  it("godkendelse af tid svarer til afsenderen", async () => {
    await sendApprovalRequestEmail({
      to: "lars@kunde.dk",
      recipientName: "Lars",
      freelancerName: SENDER,
      periodLabel: "uge 51",
      totalHours: 12,
      entryCount: 3,
      portalUrl: "https://timetrack.dk/portal/login",
      userId: "user-1",
      replyTo: "mette@example.dk",
    });
    expect(send.mock.calls[0][0].replyTo).toBe("mette@example.dk");
  });

  it("svaradressen er firmaets mail, ellers brugerens", async () => {
    const db = (company: string | null) =>
      ({
        query: {
          companyProfiles: { findFirst: async () => ({ email: company }) },
          users: { findFirst: async () => ({ email: "mette@example.dk" }) },
        },
      }) as never;
    const sender = { userId: "u", organizationId: "o" };
    expect(await customerReplyTo(db("firma@example.dk"), sender)).toBe(
      "firma@example.dk",
    );
    expect(await customerReplyTo(db(null), sender)).toBe("mette@example.dk");
  });
});
