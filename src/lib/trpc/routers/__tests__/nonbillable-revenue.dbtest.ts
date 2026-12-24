/**
 * Ikke-fakturerbar tid er ikke omsætning, heller ikke når posten har en sats.
 * Timerne tæller stadig. Bliver posten fakturerbar, skal den have en sats.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { notificationChannels, timeEntries, users } from "@/lib/db/schema";
import { aggregateReport, loadReportEntries } from "@/lib/reports/query";
import {
  addDaysToDateStr,
  copenhagenToday,
  entryDateFromStr,
} from "@/lib/time/copenhagen";

const mails = vi.hoisted(() => ({
  weekly: [] as Record<string, unknown>[],
  monthly: [] as Record<string, unknown>[],
  sent: [] as Record<string, unknown>[],
}));
const slack = vi.hoisted(() => [] as { url: string; text: string }[]);
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/email/reports", () => ({
  sendWeeklySummaryEmail: async (m: Record<string, unknown>) =>
    mails.weekly.push(m),
  sendMonthlySummaryEmail: async (m: Record<string, unknown>) =>
    mails.monthly.push(m),
}));
vi.mock("@/lib/integrations/notifications", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/notifications")>()),
  sendSlackMessage: async (url: string, message: unknown) => {
    slack.push({ url, text: JSON.stringify(message) });
    return { success: true };
  },
}));
vi.mock("@/lib/resend", async (original) => ({
  ...(await original<typeof import("@/lib/resend")>()),
  resend: {
    emails: {
      send: async (m: Record<string, unknown>) => {
        mails.sent.push(m);
        return { data: { id: "x" } };
      },
    },
  },
}));

import { GET as endOfDay } from "@/app/api/cron/end-of-day/route";
import { GET as monthly } from "@/app/api/cron/monthly-summary/route";
import { GET as weekly } from "@/app/api/cron/weekly-summary/route";
import { emailPreferences } from "@/lib/db/schema";
import { reportTemplateConfigSchema } from "@/lib/reports/config-schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedEntry, seedPackage, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const runCron = (get: unknown) =>
  (get as (r: Request) => Promise<unknown>)(new Request("http://localhost"));

const setRate = (account: Account, rate: string) =>
  db
    .update(users)
    .set({ defaultHourlyRate: rate })
    .where(eq(users.id, account.userId));

/** Kører mailen ved dagens slutning nu og giver brugerens mail som tekst. */
async function endOfDayMail(userId: string) {
  const endOfDayTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Copenhagen",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
  await db
    .insert(emailPreferences)
    .values({ userId, endOfDayEnabled: true, endOfDayTime } as never);
  await runCron(endOfDay);
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  return JSON.stringify(
    mails.sent.filter((m) => [m.to].flat().includes(user?.email)),
  );
}

/** 2 fakturerbare og 3 ikke-fakturerbare timer, alle til 500 kr. */
async function seedMixed(date = entryDateFromStr(copenhagenToday())) {
  const owner = await seedAccount();
  await setRate(owner, "500.00");
  const client = await seedClient(owner);
  const project = await seedProject(owner, client.id, { hourlyRate: "500.00" });
  const shared = {
    clientId: client.id,
    projectId: project.id,
    billableRate: "500.00",
    date,
  };
  await seedEntry(owner, { ...shared, hours: "2.00", isBillable: true });
  await seedEntry(owner, { ...shared, hours: "3.00", isBillable: false });
  return { owner, client, project, caller: webCaller(owner) };
}

describe.skipIf(!enabled)("omsætning uden ikke-fakturerbar tid", () => {
  it("rapporter: værdien er 0, timerne tæller", async () => {
    const { owner } = await seedMixed();
    const config = reportTemplateConfigSchema.parse({
      filters: { dateRange: "thisMonth" },
      grouping: "client",
      columns: ["date", "hours", "value"],
      branding: {},
    });
    const entries = await loadReportEntries(db as never, {
      userId: owner.userId,
      organizationId: owner.orgId,
      config,
    });
    const { summary, groups } = aggregateReport(entries, "client");
    expect(summary).toMatchObject({ totalHours: 5, totalRevenue: 1000 });
    expect(groups[0]).toMatchObject({ hours: 5, revenue: 1000 });
  });

  it("kunder, projekter og overblikkets tal", async () => {
    const { client, project, caller } = await seedMixed();
    expect((await caller.clients.getTopClients({}))[0]).toMatchObject({
      totalHours: 5,
      totalRevenue: 1000,
    });
    expect(
      await caller.projects.getStats({ projectId: project.id }),
    ).toMatchObject({ totalHours: 5, revenue: 1000 });
    const { projects: listed } = await caller.projects.listWithStats();
    expect(listed.find((p) => p.id === project.id)?.stats).toMatchObject({
      totalHours: 5,
      revenue: 1000,
    });
    expect(await caller.time.monthlyRevenue()).toBe(1000);
    expect((await caller.time.revenueForecast()).currentRevenue).toBe(1000);
    const page = await caller.time.list({
      forClientId: client.id,
      includeClientTotals: true,
    });
    expect((page as { clientTotals?: unknown }).clientTotals).toEqual({
      hours: 5,
      revenue: 1000,
    });
  });

  it("reel timepris: en afregnet, ikke-fakturerbar post er ikke indtjening", async () => {
    const { owner, caller } = await seedMixed();
    await db
      .update(timeEntries)
      .set({ isBilled: true })
      .where(eq(timeEntries.userId, owner.userId));
    const { clients } = await caller.reports.getRealRates();
    expect(clients[0]).toMatchObject({ totalHours: 5, earned: 1000 });
  });

  it("mailen ved dagens slutning", async () => {
    const { owner } = await seedMixed();
    const mail = await endOfDayMail(owner.userId);
    expect(mail).toMatch(/1[.,]000/);
    expect(mail).not.toMatch(/2[.,]500/);
    expect(mail).toContain("er ikke faktureret");
  });

  it("ugemailen", async () => {
    const lastWeek = await seedMixed(
      entryDateFromStr(addDaysToDateStr(copenhagenToday(), -7)),
    );
    await runCron(weekly);
    const w = mails.weekly.find((m) => m.userId === lastWeek.owner.userId);
    expect(w).toMatchObject({
      hoursThisWeek: 5,
      revenueThisWeek: 1000,
      unbilledAmount: 1000,
      topClients: [{ hours: 5, revenue: 1000 }],
    });
  });

  it("værdien af den registrerede tid på abonnementssiden", async () => {
    const { owner, client, caller } = await seedMixed();
    const entry = { clientId: client.id, billableRate: "500.00" };
    // Klippekorttid og gamle poster uden markering tæller med
    await seedEntry(owner, {
      ...entry,
      hours: "4.00",
      isBillable: false,
      isPrepaid: true,
    });
    await seedEntry(owner, { ...entry, hours: "1.00", isBillable: null });
    expect(await caller.subscription.getUsageStats()).toMatchObject({
      totalTrackedValue: 3500,
    });
  });

  it("månedsmailen", async () => {
    const [y, m] = copenhagenToday().split("-").map(Number);
    const lastMonth = await seedMixed(new Date(Date.UTC(y, m - 2, 15)));
    await runCron(monthly);
    const mo = mails.monthly.find((x) => x.userId === lastMonth.owner.userId);
    expect(mo).toMatchObject({
      hoursThisMonth: 5,
      revenueThisMonth: 1000,
      yearToDateRevenue: 1000,
      clientBreakdown: [{ hours: 5, revenue: 1000 }],
    });
  });
});

describe.skipIf(!enabled)("klippekorttid gemt som ikke-fakturerbar", () => {
  /** 2 timer til 500 kr. trukket på et klippekort med "Gem til senere". */
  async function seedPrepaid(date = copenhagenToday(), isBillable = false) {
    const owner = await seedAccount();
    await setRate(owner, "500.00");
    const client = await seedClient(owner);
    const project = await seedProject(owner, client.id, {
      hourlyRate: "500.00",
    });
    const card = await seedPackage(owner, client.id);
    const caller = webCaller(owner);
    await caller.time.create({
      clientId: client.id,
      projectId: project.id,
      description: "Arbejde",
      date,
      hours: 2,
      isBillable,
      prepaidPackageId: card.id,
    });
    const entry = await db.query.timeEntries.findFirst({
      where: eq(timeEntries.userId, owner.userId),
    });
    expect(entry).toMatchObject({ isBillable, isPrepaid: true });
    return { owner, project, caller };
  }

  it("tæller i reel timepris, topkunder og projekter", async () => {
    const { project, caller } = await seedPrepaid();
    expect((await caller.reports.getRealRates()).clients[0]).toMatchObject({
      totalHours: 2,
      settledHours: 2,
      earned: 1000,
    });
    expect((await caller.clients.getTopClients({}))[0]).toMatchObject({
      totalRevenue: 1000,
    });
    expect(
      await caller.projects.getStats({ projectId: project.id }),
    ).toMatchObject({ revenue: 1000 });
    const { projects: listed } = await caller.projects.listWithStats();
    expect(listed.find((p) => p.id === project.id)?.stats).toMatchObject({
      revenue: 1000,
    });
  });

  it("tæller i rapporter", async () => {
    const { owner } = await seedPrepaid();
    const entries = await loadReportEntries(db as never, {
      userId: owner.userId,
      organizationId: owner.orgId,
      config: reportTemplateConfigSchema.parse({
        filters: { dateRange: "thisMonth" },
        grouping: "client",
        columns: ["date", "hours", "value"],
        branding: {},
      }),
    });
    expect(aggregateReport(entries, "client").summary).toMatchObject({
      totalHours: 2,
      totalRevenue: 1000,
    });
  });

  it("tæller i team-lønsomheden", async () => {
    const { project, caller } = await seedPrepaid();
    const result = await caller.reports.getTeamProfitability({ months: 1 });
    expect(result.byMember[0]).toMatchObject({ hours: 2, revenue: 1000 });
    expect(result.byProject.find((p) => p.id === project.id)).toMatchObject({
      revenue: 1000,
    });
  });

  it("er ikke ufaktureret i mailen ved dagens slutning", async () => {
    const { owner } = await seedPrepaid(copenhagenToday(), true);
    const mail = await endOfDayMail(owner.userId);
    expect(mail).toMatch(/1[.,]000/);
    expect(mail).not.toContain("er ikke faktureret");
  });

  // Klippekorttid er betalt, uanset om den er gemt som fakturerbar
  it.each([false, true])(
    "tæller i ugemailens omsætning, men er ikke ufaktureret (fakturerbar: %s)",
    async (isBillable) => {
      const { owner } = await seedPrepaid(
        addDaysToDateStr(copenhagenToday(), -7),
        isBillable,
      );
      await runCron(weekly);
      expect(mails.weekly.find((m) => m.userId === owner.userId)).toMatchObject(
        { revenueThisWeek: 1000, unbilledAmount: 0 },
      );
    },
  );

  it("er ikke ufaktureret i ugebeskeden til Slack", async () => {
    const lastWeek = addDaysToDateStr(copenhagenToday(), -7);
    const { owner, project } = await seedPrepaid(lastWeek, true);
    await seedEntry(owner, {
      clientId: project.clientId,
      projectId: project.id,
      billableRate: "500.00",
      date: entryDateFromStr(lastWeek),
      hours: "3.00",
      isBillable: true,
    });
    const url = `https://slack.invalid/${owner.userId}`;
    await db.insert(notificationChannels).values({
      userId: owner.userId,
      channelType: "slack",
      slackWebhookUrl: url,
      sendWeeklyReview: true,
      activeDays: [0, 1, 2, 3, 4, 5, 6],
    });
    await runCron(weekly);
    const [message] = slack.filter((m) => m.url === url);
    // 5 timer i alt, hvoraf de 2 er trukket på klippekortet
    expect(message.text).toMatch(/Ufaktureret:\*\\n3[^"]* - 1\.500/);
  });
});

describe.skipIf(!enabled)("en post uden sats bliver fakturerbar", () => {
  async function seedUnrated() {
    const { owner, caller, client } = await seedMixed();
    const entry = await seedEntry(owner, {
      clientId: client.id,
      isBillable: false,
      billableRate: null,
    });
    return { owner, caller, client, entry };
  }
  const load = (id: string) =>
    db.query.timeEntries.findFirst({ where: eq(timeEntries.id, id) });

  it("knappen på posten udfylder satsen", async () => {
    const { caller, entry } = await seedUnrated();
    await caller.time.toggleBillable({ id: entry.id, isBillable: true });
    expect(await load(entry.id)).toMatchObject({
      isBillable: true,
      billableRate: "500.00",
    });
  });

  it("samlet markering udfylder tomme satser og beholder de andre", async () => {
    const { owner, caller, client, entry } = await seedUnrated();
    const manual = await seedEntry(owner, {
      clientId: client.id,
      isBillable: false,
      billableRate: "900.00",
    });
    await caller.time.bulkMarkBillable({
      ids: [entry.id, manual.id],
      isBillable: true,
    });
    expect(await load(entry.id)).toMatchObject({
      isBillable: true,
      billableRate: "500.00",
    });
    expect(await load(manual.id)).toMatchObject({
      isBillable: true,
      billableRate: "900.00",
    });
  });

  it("et tomt klippekort med overtræk til faktura udfylder satsen", async () => {
    const { owner, caller, client, entry } = await seedUnrated();
    const card = await seedPackage(owner, client.id, {
      remainingHours: "0.00",
      usedHours: "10.00",
      overdraftPolicy: "invoice",
    });
    await caller.prepaid.bulkAssignEntries({
      packageId: card.id,
      timeEntryIds: [entry.id],
    });
    expect(await load(entry.id)).toMatchObject({
      isPrepaid: false,
      isBillable: true,
      billableRate: "500.00",
    });
  });

  it("time.update udfylder satsen", async () => {
    const { caller, client, entry } = await seedUnrated();
    await caller.time.update({
      id: entry.id,
      data: {
        clientId: client.id,
        description: "Arbejde",
        date: "2026-03-10",
        hours: 1,
        isBillable: true,
      },
    });
    expect(await load(entry.id)).toMatchObject({
      isBillable: true,
      billableRate: "500.00",
    });
  });
});
