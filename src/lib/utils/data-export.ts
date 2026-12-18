import { and, eq, gt, inArray, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { sharedT } from "@/i18n/shared-text";
import type { db as dbType } from "@/lib/db";
import {
  clients,
  companyProfiles,
  emailPreferences,
  invoiceLines,
  invoices,
  notificationChannels,
  prepaidPackages,
  prepaidUsage,
  projects,
  rateHistory,
  tasks,
  timeEntries,
  timerTemplates,
  users,
} from "@/lib/db/schema";
import { runWithDemoCurrency } from "@/lib/demo/server-currency";
import {
  nonDemoPrepaidPackage,
  nonDemoProject,
  nonDemoTime,
} from "@/lib/demo/time";
import {
  CLIENT_COLUMNS,
  convertToCSV,
  INVOICE_COLUMNS,
  INVOICE_LINE_COLUMNS,
  PREPAID_COLUMNS,
  PREPAID_USAGE_COLUMNS,
  PROJECT_COLUMNS,
  RATE_HISTORY_COLUMNS,
  TASK_COLUMNS,
  TIME_ENTRY_COLUMNS,
} from "@/lib/utils/csv-export";

const PAGE_SIZE = 500;
type Row = Record<string, unknown>;

async function* pages<T extends { id: string }>(
  id: AnyPgColumn,
  scope: SQL | undefined,
  load: (options: {
    where: SQL | undefined;
    orderBy: AnyPgColumn;
    limit: number;
  }) => Promise<T[]>,
  project: (row: T) => Row,
) {
  let after: string | undefined;
  while (true) {
    const rows = await load({
      where: and(scope, after ? gt(id, after) : undefined),
      orderBy: id,
      limit: PAGE_SIZE,
    });
    if (!rows.length) return;
    yield rows.map(project);
    if (rows.length < PAGE_SIZE) return;
    after = rows[rows.length - 1].id;
  }
}

async function profile(db: typeof dbType, userId: string, orgId: string) {
  const [user, company, userEmailPrefs] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, userId) }),
    db.query.companyProfiles.findFirst({
      where: and(
        eq(companyProfiles.userId, userId),
        eq(companyProfiles.organizationId, orgId),
      ),
    }),
    db.query.emailPreferences.findFirst({
      where: and(
        eq(emailPreferences.userId, userId),
        eq(emailPreferences.organizationId, orgId),
      ),
    }),
  ]);
  // Build safe profile (exclude sensitive fields)
  const safeProfile = user
    ? {
        name: user.name,
        email: user.email,
        phoneNumber: user.phoneNumber,
        defaultHourlyRate: user.defaultHourlyRate,
        weeklyHourGoal: user.weeklyHourGoal,
        timezone: user.timezone,
        workingHoursStart: user.workingHoursStart,
        workingHoursEnd: user.workingHoursEnd,
        workingDays: user.workingDays,
        onboardingCompleted: user.onboardingCompleted,
        createdAt: user.createdAt,
      }
    : {};

  const safeCompany = company
    ? {
        name: company.name,
        cvrNumber: company.cvrNumber,
        email: company.email,
        phone: company.phone,
        address: company.address,
        postalCode: company.postalCode,
        city: company.city,
        country: company.country,
        vatRegistered: company.vatRegistered,
        vatNumber: company.vatNumber,
      }
    : null;

  const exportEmailPrefs = userEmailPrefs
    ? {
        weeklyReport: userEmailPrefs.weeklyReport,
        monthlyReport: userEmailPrefs.monthlyReport,
        unbilledReminder: userEmailPrefs.unbilledReminder,
        passwordChanged: userEmailPrefs.passwordChanged,
        newLoginAlert: userEmailPrefs.newLoginAlert,
        inactivityReminder: userEmailPrefs.inactivityReminder,
      }
    : null;

  return {
    profile: safeProfile,
    companyProfile: safeCompany,
    emailPreferences: exportEmailPrefs,
  };
}

function sections(db: typeof dbType, userId: string, orgId: string) {
  const mine = (table: { userId: AnyPgColumn; organizationId: AnyPgColumn }) =>
    and(eq(table.userId, userId), eq(table.organizationId, orgId));
  const prepaidScope = and(mine(prepaidPackages), nonDemoPrepaidPackage());
  const client = { columns: { name: true, organizationId: true } } as const;
  const name = (row: { name: string; organizationId: string | null } | null) =>
    row?.organizationId === orgId ? row.name : "";
  return {
    clients: {
      csv: {
        title: sharedT("sharedExport", "sections.kunder"),
        columns: CLIENT_COLUMNS,
      },
      rows: pages(
        clients.id,
        and(mine(clients), eq(clients.isDemoData, false)),
        (opts) => db.query.clients.findMany({ ...opts, with: {} }),
        (c) => ({
          name: c.name,
          email: c.email,
          phone: c.phone,
          company: c.company,
          address: c.address,
          city: c.city,
          postalCode: c.postalCode,
          country: c.country,
          cvrNumber: c.cvrNumber,
          notes: c.notes,
          defaultHourlyRate: c.defaultHourlyRate,
          isActive: c.isActive,
          isArchived: c.isArchived,
          createdAt: c.createdAt,
        }),
      ),
    },
    projects: {
      csv: {
        title: sharedT("sharedExport", "sections.projekter"),
        columns: PROJECT_COLUMNS,
      },
      rows: pages(
        projects.id,
        and(mine(projects), nonDemoProject()),
        (opts) => db.query.projects.findMany({ ...opts, with: { client } }),
        (p) => ({
          name: p.name,
          description: p.description,
          clientName: name(p.client),
          hourlyRate: p.hourlyRate,
          fixedPrice: p.fixedPrice,
          status: p.status,
          startDate: p.startDate,
          endDate: p.endDate,
          createdAt: p.createdAt,
        }),
      ),
    },
    timeEntries: {
      csv: {
        title: sharedT("sharedExport", "sections.tidsregistreringer"),
        columns: TIME_ENTRY_COLUMNS,
      },
      rows: pages(
        timeEntries.id,
        and(mine(timeEntries), nonDemoTime()),
        (opts) =>
          db.query.timeEntries.findMany({
            ...opts,
            with: { client, project: client },
          }),
        (t) => ({
          date: t.date,
          description: t.description,
          notes: t.notes,
          hours: t.hours,
          startTime: t.startTime,
          endTime: t.endTime,
          billableRate: t.billableRate,
          isBillable: t.isBillable,
          isBilled: t.isBilled,
          isPrepaid: t.isPrepaid,
          source: t.source,
          projectName: name(t.project),
          clientName: name(t.client),
          createdAt: t.createdAt,
        }),
      ),
    },
    tasks: {
      csv: {
        title: sharedT("sharedExport", "sections.opgaver"),
        columns: TASK_COLUMNS,
      },
      rows: pages(
        tasks.id,
        mine(tasks),
        (opts) =>
          db.query.tasks.findMany({
            ...opts,
            with: { client, project: client },
          }),
        (t) => ({
          title: t.title,
          description: t.description,
          projectName: name(t.project),
          clientName: name(t.client),
          status: t.status,
          priority: t.priority,
          deadline: t.deadline,
          completedAt: t.completedAt,
          estimatedMinutes: t.estimatedMinutes,
          actualMinutes: t.actualMinutes,
          sourceType: t.sourceType,
          createdAt: t.createdAt,
        }),
      ),
    },
    invoices: {
      csv: {
        title: sharedT("sharedExport", "sections.fakturaer"),
        columns: INVOICE_COLUMNS,
      },
      rows: pages(
        invoices.id,
        mine(invoices),
        (opts) => db.query.invoices.findMany({ ...opts, with: { client } }),
        (i) => ({
          invoiceNumber: i.invoiceNumber,
          clientName: name(i.client),
          amount: i.amount,
          status: i.status,
          issueDate: i.issueDate,
          dueDate: i.dueDate,
          paidDate: i.paidDate,
          notes: i.notes,
          createdAt: i.createdAt,
        }),
      ),
    },
    invoiceLines: {
      csv: {
        title: sharedT("sharedExport", "sections.fakturaliner"),
        columns: INVOICE_LINE_COLUMNS,
      },
      rows: pages(
        invoiceLines.id,
        inArray(
          invoiceLines.invoiceId,
          db.select({ id: invoices.id }).from(invoices).where(mine(invoices)),
        ),
        (opts) =>
          db.query.invoiceLines.findMany({
            ...opts,
            with: { invoice: { columns: { invoiceNumber: true } } },
          }),
        (line) => ({
          invoiceNumber: line.invoice?.invoiceNumber,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          amount: line.amount,
          sortOrder: line.sortOrder,
        }),
      ),
    },
    prepaidPackages: {
      csv: {
        title: sharedT("sharedExport", "sections.klippekort"),
        columns: PREPAID_COLUMNS,
      },
      rows: pages(
        prepaidPackages.id,
        prepaidScope,
        (opts) =>
          db.query.prepaidPackages.findMany({ ...opts, with: { client } }),
        (p) => ({
          name: p.name,
          clientName: name(p.client),
          totalHours: p.totalHours,
          usedHours: p.usedHours,
          remainingHours: p.remainingHours,
          hourlyRate: p.hourlyRate,
          totalValue: p.totalValue,
          purchaseDate: p.purchaseDate,
          expiryDate: p.expiryDate,
          isActive: p.isActive,
        }),
      ),
    },
    prepaidUsage: {
      csv: {
        title: sharedT("sharedExport", "sections.klippekortForbrug"),
        columns: PREPAID_USAGE_COLUMNS,
      },
      rows: pages(
        prepaidUsage.id,
        inArray(
          prepaidUsage.prepaidPackageId,
          db
            .select({ id: prepaidPackages.id })
            .from(prepaidPackages)
            .where(prepaidScope),
        ),
        (opts) =>
          db.query.prepaidUsage.findMany({
            ...opts,
            with: { prepaidPackage: { columns: { name: true } } },
          }),
        (usage) => ({
          packageName: usage.prepaidPackage?.name,
          hoursUsed: usage.hoursUsed,
          valueUsed: usage.valueUsed,
          description: usage.description,
          createdAt: usage.createdAt,
        }),
      ),
    },
    rateHistory: {
      csv: {
        title: sharedT("sharedExport", "sections.prishistorik"),
        columns: RATE_HISTORY_COLUMNS,
      },
      rows: pages(
        rateHistory.id,
        mine(rateHistory),
        (opts) =>
          db.query.rateHistory.findMany({
            ...opts,
            with: { client, project: client },
          }),
        (r) => ({
          clientName: name(r.client),
          projectName: name(r.project),
          oldRate: r.oldRate,
          newRate: r.newRate,
          rateType: r.rateType,
          effectiveDate: r.effectiveDate,
          reason: r.reason,
        }),
      ),
    },
    timerTemplates: {
      csv: null,
      rows: pages(
        timerTemplates.id,
        mine(timerTemplates),
        (opts) =>
          db.query.timerTemplates.findMany({
            ...opts,
            with: { client, project: client },
          }),
        (t) => ({
          name: t.name,
          projectName: name(t.project),
          clientName: name(t.client),
          description: t.description,
          color: t.color,
          isFavorite: t.isFavorite,
        }),
      ),
    },
    notificationChannels: {
      csv: null,
      rows: pages(
        notificationChannels.id,
        mine(notificationChannels),
        (opts) => db.query.notificationChannels.findMany({ ...opts, with: {} }),
        (nc) => ({
          channelType: nc.channelType,
          isEnabled: nc.isEnabled,
          sendDailyDigest: nc.sendDailyDigest,
          sendDeadlineReminders: nc.sendDeadlineReminders,
        }),
      ),
    },
  };
}

async function* encodeExport(
  db: typeof dbType,
  userId: string,
  orgId: string,
  format: "json" | "csv",
  email: string,
) {
  const tables = sections(db, userId, orgId);
  if (format === "csv") {
    yield "\uFEFF";
    for (const { csv, rows } of Object.values(tables)) {
      if (!csv) continue;
      let first = true;
      for await (const batch of rows) {
        if (first) yield `\n=== ${csv.title} ===\n`;
        else yield "\n";
        yield runWithDemoCurrency(email, () =>
          convertToCSV(batch, csv.columns, {
            delimiter: ";",
            dateFormat: "danish",
            decimalSeparator: ",",
            includeHeaders: first,
          }),
        );
        first = false;
      }
    }
    return;
  }
  const exportedAt = new Date().toISOString();
  yield JSON.stringify(await profile(db, userId, orgId)).slice(0, -1);
  let totalRecords = 0;
  for (const [key, { rows }] of Object.entries(tables)) {
    yield `,"${key}":[`;
    let first = true;
    for await (const batch of rows) {
      if (key !== "notificationChannels") totalRecords += batch.length;
      yield (first ? "" : ",") + JSON.stringify(batch).slice(1, -1);
      first = false;
    }
    yield "]";
  }
  yield `,"metadata":${JSON.stringify({ exportedAt, format, userId, totalRecords })}}`;
}

export function streamUserDataExport(...args: Parameters<typeof encodeExport>) {
  const parts = encodeExport(...args);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = await parts.next();
      if (part.done) controller.close();
      else controller.enqueue(encoder.encode(part.value));
    },
    async cancel() {
      await parts.return();
    },
  });
}
