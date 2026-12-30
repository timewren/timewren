import { render } from "@react-email/render";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCALES } from "@/i18n/config";
import { AdminDigestEmail } from "./AdminDigestEmail";
import { AluntaKlippekortCreatedEmail } from "./AluntaKlippekortCreatedEmail";
import { CancellationConfirmedEmail } from "./CancellationConfirmedEmail";
import { DataExportReadyEmail } from "./DataExportReadyEmail";
import { DripFirstWeekStatsEmail } from "./DripFirstWeekStatsEmail";
import { DripUpgradeReminderEmail } from "./DripUpgradeReminderEmail";
import { DripWinBack30Email } from "./DripWinBack30Email";
import { FirstPaymentEmail } from "./FirstPaymentEmail";
import { ImportCompleteEmail } from "./ImportCompleteEmail";
import { InvoiceEmail } from "./InvoiceEmail";
import { InvoiceReminderEmail } from "./InvoiceReminderEmail";
import { MonthlyClientStatusEmail } from "./MonthlyClientStatusEmail";
import { MonthlySummaryEmail } from "./MonthlySummaryEmail";
import { NewLoginEmail } from "./NewLoginEmail";
import { OrganizationInviteEmail } from "./OrganizationInviteEmail";
import { PasswordResetEmail } from "./PasswordResetEmail";
import { PauseRequestedEmail } from "./PauseRequestedEmail";
import { PaymentFailedEmail } from "./PaymentFailedEmail";
import { PaymentInvoiceEmail } from "./PaymentInvoiceEmail";
import { PaymentReminderEmail } from "./PaymentReminderEmail";
import { PlanEndEmail } from "./PlanEndEmail";
import { PrepaidExpiryEmail } from "./PrepaidExpiryEmail";
import { PrepaidLowBalanceEmail } from "./PrepaidLowBalanceEmail";
import { ProjectBudgetAlertEmail } from "./ProjectBudgetAlertEmail";
import { TaskNotificationEmail } from "./TaskNotificationEmail";
import { TimesheetNotificationEmail } from "./TimesheetNotificationEmail";
import { TrialEndingEmail } from "./TrialEndingEmail";
import { TrialExpiredEmail } from "./TrialExpiredEmail";
import { UnbilledReminderEmail } from "./UnbilledReminderEmail";
import { WeeklySummaryEmail } from "./WeeklySummaryEmail";

import { WelcomeEmail } from "./WelcomeEmail";

// Hver skabelon renderes på alle sprog. Manglende nøgler giver en
// console.error fra next-intl, og selve nøglenavnet ville stå i outputtet.
const templates: Record<
  string,
  (locale: string) => Parameters<typeof render>[0]
> = {
  InvoiceEmail: (locale) =>
    createElement(InvoiceEmail, {
      invoiceNumber: "2026-0042",
      clientName: "Kunde",
      amount: "8125.00",
      dueDate: "2026-10-25T00:00:00.000Z",
      senderName: "Afsender",
      senderEmail: "a@example.com",
      notes: "Tak",
      locale,
    }),
  InvoiceReminderEmail: (locale) =>
    createElement(InvoiceReminderEmail, {
      clientName: "Kunde",
      senderName: "Afsender",
      invoiceNumber: "2026-0042",
      amount: 1000,
      dueDate: "25.10.2026",
      reminder: {
        reminderNumber: 2,
        daysOverdue: 14,
        totalFees: 200,
        compensation: 310,
        accruedInterest: 5.5,
        totalClaim: 1515.5,
      } as never,
      portalUrl: "https://example.com/portal",
      locale,
    }),
  PaymentFailedEmail: (locale) =>
    createElement(PaymentFailedEmail, {
      userName: "Test",
      amountDue: "79,00 kr",
      billingPortalUrl: "https://example.com/billing",
      locale,
    }),
  PaymentInvoiceEmail: (locale) =>
    createElement(PaymentInvoiceEmail, {
      userName: "Test",
      urgency: "urgent",
      invoiceNumber: "1042",
      amount: "98,75 kr.",
      payUrl: "https://example.com/pay",
      subscriptionUrl: "https://example.com/subscription",
      locale,
    }),
  PaymentReminderEmail: (locale) =>
    createElement(PaymentReminderEmail, {
      userName: "Test",
      urgency: "urgent",
      daysOverdue: 5,
      billingPortalUrl: "https://example.com/billing",
      locale,
    }),
  TrialEndingEmail: (locale) =>
    createElement(TrialEndingEmail, {
      userName: "Test",
      daysRemaining: 1,
      endDate: "13 January 2027",
      upgradeUrl: "https://example.com/upgrade",
      locale,
    }),
  TrialExpiredEmail: (locale) =>
    createElement(TrialExpiredEmail, {
      userName: "Test",
      upgradeUrl: "https://example.com/upgrade",
      pausedMembers: ["Bo", "Cia"],
      activeClients: 4,
      maxSeats: 3,
      maxActiveClients: 3,
      locale,
    }),
  FirstPaymentEmail: (locale) =>
    createElement(FirstPaymentEmail, {
      userName: "Test",
      when: "in 7 days",
      planTier: "solo",
      amount: "DKK 123.75",
      hasVat: true,
      interval: 1,
      paymentDate: "14 January 2027",
      trialEndDate: "13 January 2027",
      subscriptionUrl: "https://example.com/subscription",
      locale,
    }),
  FirstPaymentYearlyNoVatEmail: (locale) =>
    createElement(FirstPaymentEmail, {
      userName: "Test",
      when: "in 1 day",
      planTier: "business",
      amount: "EUR 990.00",
      hasVat: false,
      interval: 12,
      paymentDate: "14 January 2027",
      trialEndDate: "13 January 2027",
      subscriptionUrl: "https://example.com/subscription",
      locale,
    }),
  PlanEndingEmail: (locale) =>
    createElement(PlanEndEmail, {
      kind: "ending",
      userName: "Test",
      endDate: "31.01.2027",
      exportUrl: "https://example.com/data",
      maxSeats: 3,
      maxActiveClients: 3,
      paidSeats: [{ count: 41, date: "17.09.2027" }],
      locale,
    }),
  PlanEndedEmail: (locale) =>
    createElement(PlanEndEmail, {
      kind: "ended",
      userName: "Test",
      endDate: "31.01.2027",
      exportUrl: "https://example.com/data",
      maxSeats: 3,
      maxActiveClients: 3,
      paidSeats: [{ count: 41, date: "17.09.2027" }],
      locale,
    }),
  TrialEndingChargeEmail: (locale) =>
    createElement(TrialEndingEmail, {
      userName: "Test",
      daysRemaining: 3,
      upgradeUrl: "https://example.com/subscription",
      endDate: "13 January 2027",
      charge: { amount: "€13.75" },
      locale,
    }),
  CancellationConfirmedEmail: (locale) =>
    createElement(CancellationConfirmedEmail, {
      userName: "Test",
      endDate: "1. december 2026",
      paidSeats: [{ count: 41, date: "17.09.2027" }],
      locale,
    }),
  CancellationUnpaidEmail: (locale) =>
    createElement(CancellationConfirmedEmail, {
      userName: "Test",
      endDate: "1. december 2026",
      unpaid: {
        canKeepAccess: true,
        subscriptionUrl: "https://example.com/dashboard/settings/subscription",
      },
      locale,
    }),
  PauseRequestedEmail: (locale) =>
    createElement(PauseRequestedEmail, {
      userName: "Test",
      months: 2,
      subscriptionUrl: "https://example.com/dashboard/settings/subscription",
      locale,
    }),
  PrepaidExpiryEmail: (locale) =>
    createElement(PrepaidExpiryEmail, {
      recipientName: "Test",
      clientName: "Kunde",
      packageName: "Pakke",
      remainingHours: "4.50",
      expiryDate: "2026-12-01T00:00:00.000Z",
      daysUntilExpiry: 3,
      recipient: "client",
      senderName: "Afsender",
      senderEmail: "a@example.com",
      locale,
    }),
  PrepaidLowBalanceEmail: (locale) =>
    createElement(PrepaidLowBalanceEmail, {
      recipientName: "Test",
      clientName: "Kunde",
      packageName: "Pakke",
      remainingHours: "3.50",
      totalHours: "20",
      percentageRemaining: 17,
      locale,
    }),
  AluntaKlippekortCreatedEmail: (locale) =>
    createElement(AluntaKlippekortCreatedEmail, {
      userName: "Test",
      clientName: "Kunde",
      hours: "10",
      hourlyRate: "850",
      planName: "Plan",
      dashboardUrl: "https://example.com/dashboard",
      locale,
    }),
  WeeklySummaryEmail: (locale) =>
    createElement(WeeklySummaryEmail, {
      userName: "Test",
      weekNumber: 41,
      year: 2026,
      hoursThisWeek: 30,
      hoursLastWeek: 25,
      revenueThisWeek: 20000,
      revenueLastWeek: 20000,
      unbilledAmount: 5000,
      topClients: [{ name: "Kunde", hours: 10, revenue: 5000 }],
      daysTracked: 5,
      locale,
    }),
  MonthlySummaryEmail: (locale) =>
    createElement(MonthlySummaryEmail, {
      userName: "Test",
      monthName: "Oktober",
      year: 2026,
      hoursThisMonth: 100,
      hoursLastMonth: 0,
      revenueThisMonth: 50000,
      revenueLastMonth: 40000,
      clientBreakdown: [{ name: "Kunde", hours: 10, revenue: 5000 }],
      invoiceStats: {
        paid: 2,
        paidAmount: 10000,
        outstanding: 1,
        outstandingAmount: 500,
      },
      prepaidStats: {
        activePackages: 3,
        lowBalancePackages: 1,
        expiringPackages: 1,
      },
      yearToDateRevenue: 300000,
      locale,
    }),
  UnbilledReminderEmail: (locale) =>
    createElement(UnbilledReminderEmail, {
      userName: "Test",
      figures: {
        totalHours: 21.78,
        totalValue: 8600,
        rows: [
          {
            kind: "client",
            clientId: "1",
            name: "Kunde",
            hours: 12.5,
            value: 8000,
          },
          { kind: "others", count: 3, hours: 4, value: 600 },
          { kind: "withoutValue", hours: 5.28, value: 0 },
        ],
      },
      frequency: "weekly",
      locale,
    }),
  MonthlyClientStatusEmail: (locale) =>
    createElement(MonthlyClientStatusEmail, {
      clientName: "Kunde",
      senderName: "Afsender",
      monthLabel: "oktober 2026",
      totalHours: 12.5,
      projects: [{ name: "Projekt", hours: 12.5 }],
      packages: [
        { name: "Pakke", remainingHours: 4, totalHours: 10, overdraftHours: 0 },
      ],
      pendingApprovals: 2,
      personalNote: "Tak for måneden",
      portalUrl: "https://example.com/portal",
      locale,
    }),
  ProjectBudgetAlertEmail: (locale) =>
    createElement(ProjectBudgetAlertEmail, {
      recipientName: "Test",
      projectName: "Projekt",
      clientName: "Kunde",
      monthLabel: "oktober 2026",
      usedHours: "40",
      budgetHours: "50",
      percentage: 80,
      level: 80,
      projectUrl: "https://example.com/project",
      locale,
    }),
  TimesheetNotificationEmail: (locale) =>
    createElement(TimesheetNotificationEmail, {
      recipientName: "Test",
      heading: "Overskrift",
      bodyLines: ["Linje"],
      ctaLabel: "Åbn",
      ctaUrl: "https://example.com",
      locale,
    }),
  DataExportReadyEmail: (locale) =>
    createElement(DataExportReadyEmail, {
      recipientName: "Test",
      downloadUrl: "https://example.com/download",
      expiresAt: "2026-12-01T10:00:00.000Z",
      format: "zip",
      scope: "organization",
      locale,
    }),
  ImportCompleteEmail: (locale) =>
    createElement(ImportCompleteEmail, {
      userName: "Test",
      statusLabel: "Import færdig med fejl",
      status: "completed_with_errors",
      source: "Toggl",
      importedEntries: 100,
      skippedEntries: 3,
      failedEntries: 2,
      totalEntries: 105,
      timeUrl: "https://example.com/time",
      locale,
    }),
  AdminDigestEmail: (locale) =>
    createElement(AdminDigestEmail, {
      weekLabel: "Uge 1",
      mrr: "1.000 kr.",
      mrrChange: "+5 %",
      mrrChangeTone: "up",
      activeSubscriptions: 4,
      trialsEndingSoon: 1,
      alerts: ["x"],
      newSignups: 1,
      signups: [{ name: "A", detail: "b" }],
      adminUrl: "https://example.com/admin",
      locale,
    }),
  TaskNotificationEmail: (locale) =>
    createElement(TaskNotificationEmail, {
      kind: "daily_digest",
      name: "Test",
      dateLabel: "mandag",
      tasksToday: [{ title: "Opgave", deadline: "i dag", priority: "urgent" }],
      overdueCount: 2,
      completedYesterday: 1,
      tasksUrl: "https://example.com/tasks",
      locale,
    }),
  WelcomeEmail: (locale) =>
    createElement(WelcomeEmail, { userName: "Test", locale }),
  PasswordResetEmail: (locale) =>
    createElement(PasswordResetEmail, {
      userName: "Test",
      resetUrl: "https://example.com/reset",
      locale,
    }),
  NewLoginEmail: (locale) =>
    createElement(NewLoginEmail, {
      userName: "Test",
      loginAt: new Date("2026-10-05T09:42:00Z"),
      userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120",
      locale,
    }),
  OrganizationInviteEmail: (locale) =>
    createElement(OrganizationInviteEmail, {
      inviterName: "Anna",
      organizationName: "Acme",
      inviteUrl: "https://example.com/invite",
      role: "member",
      locale,
    }),
  DripFirstWeekStatsEmail: (locale) =>
    createElement(DripFirstWeekStatsEmail, {
      userName: "Test",
      totalHoursTracked: 12.5,
      clientCount: 3,
      projectCount: 4,
      locale,
    }),
  DripUpgradeReminderEmail: (locale) =>
    createElement(DripUpgradeReminderEmail, {
      userName: "Test",
      daysLeft: 3,
      endDate: "13 January 2027",
      locale,
    }),
  DripWinBack30Email: (locale) =>
    createElement(DripWinBack30Email, {
      userName: "Test",
      unbilledHours: 5.5,
      unbilledValue: 4000,
      pendingTasks: 2,
      locale,
    }),
};

describe("betalte ekstra pladser i opsigelsesmailene (#1683)", () => {
  it.each(["CancellationConfirmedEmail", "PlanEndingEmail", "PlanEndedEmail"])(
    "%s siger antal og slutdato på alle sprog",
    async (name) => {
      for (const locale of LOCALES) {
        const text = await render(templates[name](locale), { plainText: true });
        expect(text, locale).toContain("41");
        expect(text, locale).toContain("17.09.2027");
      }
    },
  );
});

describe("opsagt med en ubetalt faktura (#1763)", () => {
  const url = "https://example.com/dashboard/settings/subscription";
  const mail = async (
    locale: string,
    unpaid?: { canKeepAccess: boolean; subscriptionUrl: string },
  ) =>
    (
      await render(
        createElement(CancellationConfirmedEmail, {
          userName: "Test",
          endDate: "DATOEN",
          unpaid,
          locale,
        }),
        { plainText: true },
      )
    ).replace(/\s+/g, " ");

  it.each([
    [
      "da",
      "Du har adgang til alle funktioner indtil DATOEN.",
      "går til Gratis, når opsigelsen er behandlet.",
      "Er fakturaen betalt, inden opsigelsen er behandlet, har du i stedet adgang til alle funktioner indtil DATOEN.",
      "Skiftet til Gratis sletter ingen data",
    ],
    [
      "en",
      "You have access to all features until DATOEN.",
      "moves to Free when the cancellation has been processed.",
      "If the invoice is paid before the cancellation has been processed, you have access to all features until DATOEN instead.",
      "Moving to Free deletes no data",
    ],
  ])(
    "%s: slutdatoen loves kun, når fakturaen er betalt",
    async (locale, promise, free, keep, data) => {
      const paid = await mail(locale);
      expect(paid).toContain(promise);
      expect(paid).not.toContain(free);

      const unpaid = await mail(locale, {
        canKeepAccess: true,
        subscriptionUrl: url,
      });
      expect(unpaid).not.toContain(promise);
      for (const said of [free, keep, data, url])
        expect(unpaid).toContain(said);

      const closed = await mail(locale, {
        canKeepAccess: false,
        subscriptionUrl: url,
      });
      expect(closed).toContain(free);
      expect(closed).toContain(url);
      expect(closed).not.toContain("DATOEN");
    },
  );
});

// Rå nøglenavne som "emailsAuth.welcome.intro" eller "shell.sentVia"
const RAW_KEY = /\b(?:emails\w*|shell|personal)\.[a-z]\w*(?:\.\w+)*/;

describe("mailskabeloner på alle sprog", () => {
  afterEach(() => vi.restoreAllMocks());

  for (const [name, build] of Object.entries(templates)) {
    for (const locale of LOCALES) {
      it(`${name} (${locale}) renderes uden manglende nøgler`, async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const html = await render(build(locale));
        const text = await render(build(locale), { plainText: true });
        expect(errors).not.toHaveBeenCalled();
        expect(html).toContain(`lang="${locale}"`);
        expect(text).not.toMatch(RAW_KEY);
        expect(html).not.toMatch(RAW_KEY);
      });
    }
  }

  it("ændrer sprog i teksten", async () => {
    const da = await render(build("da"), { plainText: true });
    const de = await render(build("de"), { plainText: true });
    expect(da).toMatch(/velkommen/i);
    expect(de).toMatch(/willkommen/i);
  });

  function build(locale: string) {
    return templates.WelcomeEmail(locale);
  }
});
