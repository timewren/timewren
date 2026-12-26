import { beforeEach, expect, it, vi } from "vitest";

/**
 * Every mail with a List-Unsubscribe header also shows the same link in the
 * mail, and account mails have neither.
 */
const send = vi.fn();
const logged = vi.fn();
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "TimeTrack <noreply@timetrack.dk>",
  PERSONAL_FROM_EMAIL: "Mads Holst Jensen <mads@timetrack.dk>",
  resend: { emails: { send: (...args: unknown[]) => send(...args) } },
}));
vi.mock("../logger", () => ({
  logEmailSkipped: vi.fn(),
  withEmailLogging: (context: unknown, fn: () => Promise<unknown>) => {
    logged(context);
    return fn();
  },
}));
vi.mock("../test-recipient", () => ({
  isTestEmailRecipient: async () => false,
  isTestEmailRecipientOrAllow: async () => false,
}));

const drip = await import("../drip");
const engagement = await import("../engagement");
const reports = await import("../reports");
const { sendTwoFactorCodeEmail } = await import("../security");

beforeEach(() => {
  send.mockReset();
  logged.mockReset();
  send.mockResolvedValue({ data: { id: "x" }, error: null });
  process.env.RESEND_API_KEY = "test";
  process.env.NEXT_PUBLIC_APP_URL = "https://app.timetrack.dk";
});

// A superset of what the templates need; each picks its own fields
const params = {
  to: "mette@firma.dk",
  userName: "Mette",
  recipientName: "Mette",
  userId: "user-1",
  hasClient: true,
  clientName: "Eksempel ApS",
  projectName: "Website",
  projectId: "p1",
  clientId: "c1",
  invoiceNumber: "1001",
  hours: "3",
  totalHours: 12,
  billableHours: 10,
  revenue: 8000,
  totalRevenue: 8000,
  projectCount: 2,
  clientCount: 2,
  entryCount: 5,
  daysInactive: 14,
  daysSinceLastEntry: 14,
  lastEntryDate: "2026-12-01",
  endsAt: new Date("2027-01-13T12:00:00Z"),
  trialDaysLeft: 3,
  amount: "1000",
  unbilledHours: 5,
  unbilledAmount: 4000,
  weekStart: "2026-12-14",
  weekEnd: "2026-12-20",
  month: "2026-11",
  monthDate: new Date("2026-11-01T12:00:00Z"),
  year: 2026,
  hoursThisMonth: 12,
  hoursLastMonth: 10,
  revenueThisMonth: 8000,
  revenueLastMonth: 7000,
  yearToDateRevenue: 90000,
  clientBreakdown: [],
  invoiceStats: { sent: 1, paid: 1, overdue: 0, totalAmount: 1000 },
  prepaidStats: { active: 1, lowBalance: 0, expiringSoon: 0 },
  figures: { totalHours: 5, totalValue: 4000, rows: [] },
  topProjects: [],
  topClients: [],
  projects: [],
  clients: [],
  entries: [],
  days: [],
};

const senders = Object.entries({ ...drip, ...engagement, ...reports }).filter(
  ([name, fn]) => name.startsWith("send") && typeof fn === "function",
) as Array<[string, (p: never) => Promise<unknown>]>;

it.each(senders)("%s", async (_name, sendMail) => {
  await sendMail(params as never);
  const mail = send.mock.calls[0][0];
  const header = mail.headers?.["List-Unsubscribe"];
  expect(header).toBeTruthy();
  expect(mail.html).toContain(`href="${header.slice(1, -1)}"`);
});

it("the two-factor code is in the mail, but not in the mail log", async () => {
  await sendTwoFactorCodeEmail({
    to: "mette@firma.dk",
    userName: "Mette",
    code: "482913",
    userId: "user-1",
  });
  const mail = send.mock.calls[0][0];
  expect(mail.subject).toContain("482913");
  expect(mail.headers).toBeUndefined();
  expect(mail.html).not.toContain("/api/unsubscribe");
  expect(JSON.stringify(logged.mock.calls)).not.toContain("482913");
});
