/**
 * Sager (håndværk, 21/12-2026): materialer og udlæg, kørsel, billeder,
 * timeseddel med kundekvittering og fakturakladde "tid og materialer" eller
 * fast pris. En sag er et almindeligt projekt; alt her virker for alle
 * brancher, branchen styrer kun ord og standardvisning (src/lib/org/industry.ts).
 *
 * Rettigheder:
 * - Læs: moduleReadProcedure("projects"). Ejere og admins ser alle
 *   medarbejderes materialer, kørsel og timesedler; medlemmer ser deres egne
 *   (samme regel som tidsposterne, canViewAllOrgTime). Billeder på en sag er
 *   dokumentation og vises for alle, der kan læse sagen.
 * - Registrér egne materialer, kørsel og timesedler: moduleWriteProcedure("time"),
 *   som tidsregistrering. Ret/arkivér: egne poster (admins: alle), og kun
 *   så længe posten ikke er faktureret.
 * - Fakturakladde: moduleWriteProcedure("invoices").
 *
 * Endpoints er beskrevet i docs/jobs-api.md (også til mobilapps).
 */

import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { st, tr } from "@/i18n/server-text";
import { getAppUrl } from "@/lib/config";
import type { db as dbType } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoiceLines,
  invoices,
  invoiceTemplates,
  jobTimesheets,
  mileageEntries,
  organizations,
  projectExpenses,
  projectFiles,
  projects,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { nonDemoTime } from "@/lib/demo/time";
import { roundMoney } from "@/lib/format";
import { clientVatTreatmentSql } from "@/lib/invoices/client-vat-treatment";
import { draftInvoiceNumber } from "@/lib/invoices/draft-number";
import { markMissingPrices } from "@/lib/invoices/missing-prices";
import {
  invoiceNotesWithProjectDefault,
  projectOrClientTerms,
  singleProjectDefaults,
} from "@/lib/invoices/project-defaults";
import { withInvoiceHours } from "@/lib/invoicing/entry-rounding";
import { sumHoursWithoutRate } from "@/lib/invoicing/missing-rate";
import { unbilledTimeEntryFilter } from "@/lib/invoicing/unbilled";
import {
  buildJobInvoiceLines,
  type JobInvoiceMode,
  type JobInvoiceTexts,
} from "@/lib/jobs/billing";
import {
  expenseTotals,
  expenseUnitPrice,
  mileageAmount,
  parseAmount,
  parseDecimalInput,
  sumKm,
  unitCostExVat,
} from "@/lib/jobs/calc";
import {
  buildExpenseReport,
  expenseReportCsv,
} from "@/lib/jobs/expense-report";
import { mileageCsv } from "@/lib/jobs/mileage-csv";
import { stateMileageRate } from "@/lib/jobs/mileage-rates";
import { signatureSchema, signerNameSchema } from "@/lib/jobs/signature";
import {
  type InvoiceSourceItems,
  sheetsCoveredBy,
  tripRoute,
} from "@/lib/jobs/timesheet-coverage";
import type { JobTimesheetSnapshot } from "@/lib/jobs/timesheet-snapshot";
import type { ModuleKey } from "@/lib/modules/constants";
import { getOrgLanguage } from "@/lib/org/region.server";
import { canViewAllOrgTime } from "@/lib/permissions/server";
import { hashToken } from "@/lib/security/token-hash";
import {
  addDaysToDateStr,
  copenhagenToday,
  entryDateFromStr,
} from "@/lib/time/copenhagen";
import { appCodeError } from "../app-code";
import { Errors } from "../errors";
import { guardedRouter } from "../module-guard";
import {
  moduleReadProcedure,
  moduleWriteProcedure,
  requireModuleAccess,
  router,
} from "../trpc";
import { assertClientAccess, getAccessibleClientIds } from "./clientAccess";
import type { ModulesContext } from "./enterprise/middleware";
import {
  assertCompanyProfileForFirstInvoice,
  markEntriesBilled,
} from "./invoices";

type Db = typeof dbType;

interface JobCtx {
  db: Db;
  orgId: string | null;
  session: { user: { id: string } };
  /** Sat af isAuthed; mangler kun i tests, der kalder hjælperne direkte. */
  modules?: ModulesContext;
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Tal fra web (string, dansk "1.234,56" eller "12.5") eller app (number).
 * Hele strengen skal være et tal (parseDecimalInput, samme som formularen).
 */
function decimal(min: number, max: number) {
  return z
    .union([z.number(), z.string().trim().min(1).max(20)])
    .transform((v, ctx) => {
      const n = parseDecimalInput(v);
      if (n === null || n < min || n > max) {
        ctx.addIssue({ code: "custom", message: "invalid_number" });
        return z.NEVER;
      }
      return n;
    });
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

function requireOrg(ctx: JobCtx): string {
  if (!ctx.orgId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: st("errors.projectNotFound"),
    });
  }
  return ctx.orgId;
}

/** Samme fejl som modulvagten (module-guard.ts), når et modul er slået fra. */
async function assertModuleEnabled(ctx: JobCtx, key: ModuleKey) {
  if (ctx.modules && !ctx.modules.isEnabled(key)) {
    throw appCodeError(
      "FORBIDDEN",
      "MODULE_DISABLED",
      await tr("serverErrors", "core.moduleDisabled", { module: key }),
    );
  }
}

async function loadProject(ctx: JobCtx, projectId: string) {
  const orgId = requireOrg(ctx);
  // En sag er et projekt: alt, der rører en sag, kræver projektmodulet. Det
  // gælder også kørsel, som ellers er undtaget fra modulvagten
  // (routers/index.ts), når turen ligger eller flyttes på en sag.
  await assertModuleEnabled(ctx, "projects");
  const project = await ctx.db.query.projects.findFirst({
    where: and(eq(projects.id, projectId), eq(projects.organizationId, orgId)),
    with: { client: true },
  });
  if (!project) throw Errors.projectNotFound();
  await assertClientAccess(
    ctx.db,
    ctx.session.user.id,
    orgId,
    project.clientId,
  );
  return { orgId, project };
}

async function seesAll(ctx: JobCtx): Promise<boolean> {
  return canViewAllOrgTime(ctx.db, ctx.orgId, ctx.session.user.id);
}

/**
 * Egen række, eller admin, og stadig adgang til sagens kunde (et medlem, der
 * har mistet kundeadgangen, kan ikke længere rette sine gamle poster).
 * Fakturerede rækker er låst.
 */
async function assertEditable(
  ctx: JobCtx,
  row:
    | { userId: string; invoiceId: string | null; projectId: string | null }
    | undefined,
) {
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: await tr("serverErrors", "jobs.notFound"),
    });
  }
  if (row.userId !== ctx.session.user.id && !(await seesAll(ctx))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: await tr("serverErrors", "jobs.notFound"),
    });
  }
  if (row.projectId) await loadProject(ctx, row.projectId);
  if (row.invoiceId) await throwAlreadyInvoiced();
}

async function throwAlreadyInvoiced(): Promise<never> {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: await tr("serverErrors", "jobs.alreadyInvoiced"),
  });
}

// ---------------------------------------------------------------------------
// Materialer og udlæg
// ---------------------------------------------------------------------------

const expenseFields = z.object({
  date: dateStr,
  description: z.string().trim().min(1).max(500),
  quantity: decimal(0.01, 1_000_000).default(1),
  unit: optionalText(20),
  unitCost: decimal(0, 10_000_000).default(0),
  // Avance i procent. Udeladt/null og ingen salgspris = videresalg til kostpris.
  markupPercent: decimal(-100, 1000).nullable().optional(),
  // Salgspris pr. enhed ekskl. moms. Vinder over avancen.
  unitPrice: decimal(0, 10_000_000).nullable().optional(),
  // Kostprisen er tastet inkl. moms (kvitteringer): omregnes til ekskl.
  costIncludesVat: z.boolean().optional(),
  vatRate: decimal(0, 100).default(25),
  billable: z.boolean().default(true),
});

function expenseValues(input: z.infer<typeof expenseFields>) {
  const unitCost = unitCostExVat(
    input.unitCost,
    input.costIncludesVat === true,
    input.vatRate,
  );
  const unitPrice = expenseUnitPrice({
    unitCost,
    markupPercent: input.markupPercent ?? null,
    unitPrice: input.unitPrice ?? null,
  });
  return {
    date: input.date,
    description: input.description,
    quantity: input.quantity.toFixed(2),
    unit: input.unit,
    unitCost: unitCost.toFixed(2),
    markupPercent:
      input.unitPrice == null && input.markupPercent != null
        ? input.markupPercent.toFixed(2)
        : null,
    unitPrice: unitPrice.toFixed(2),
    vatRate: input.vatRate.toFixed(2),
    billable: input.billable,
  };
}

const reportInput = z
  .object({ from: dateStr, to: dateStr, userId: z.string().optional() })
  .refine((v) => v.from <= v.to, { message: "invalid_period" });

/**
 * Materialer og udlæg på tværs af sager i en periode. Samme synlighed som
 * listen på sagen: admins ser alle (eller én medarbejder), medlemmer egne;
 * sager for kunder, et kundebegrænset medlem ikke har adgang til, er udeladt.
 */
async function loadExpenseReport(
  ctx: JobCtx,
  input: { from: string; to: string; userId?: string },
) {
  const orgId = requireOrg(ctx);
  const all = await seesAll(ctx);
  const accessible = await getAccessibleClientIds(
    ctx.db,
    ctx.session.user.id,
    orgId,
  );
  const rows = await ctx.db
    .select({
      expense: projectExpenses,
      userName: users.name,
      projectName: projects.name,
    })
    .from(projectExpenses)
    .innerJoin(projects, eq(projects.id, projectExpenses.projectId))
    .leftJoin(users, eq(users.id, projectExpenses.userId))
    .where(
      and(
        eq(projectExpenses.organizationId, orgId),
        eq(projectExpenses.isArchived, false),
        gte(projectExpenses.date, input.from),
        lt(projectExpenses.date, addDaysToDateStr(input.to, 1)),
        all
          ? input.userId
            ? eq(projectExpenses.userId, input.userId)
            : undefined
          : eq(projectExpenses.userId, ctx.session.user.id),
        accessible === null
          ? undefined
          : or(
              isNull(projects.clientId),
              accessible.length > 0
                ? inArray(projects.clientId, accessible)
                : undefined,
            ),
      ),
    )
    .orderBy(asc(projectExpenses.date), asc(projectExpenses.createdAt));
  return buildExpenseReport(
    rows.map(({ expense, userName, projectName }) => ({
      id: expense.id,
      date: expense.date,
      projectId: expense.projectId,
      projectName,
      userName: userName ?? "",
      description: expense.description,
      quantity: expense.quantity,
      unit: expense.unit,
      unitCost: expense.unitCost,
      unitPrice: expense.unitPrice,
      vatRate: expense.vatRate,
      billable: expense.billable,
      invoiced: Boolean(expense.invoiceId),
    })),
  );
}

/** Læseret til både rapporter og projekter (materialerapporten). */
const reportReadProcedure = moduleReadProcedure("reports").use(
  requireModuleAccess("projects", "read"),
);

const expensesRouter = router({
  /**
   * Materialer og udlæg på tværs af sager for en periode (rapport). Som de
   * øvrige rapporter: rapportmodulet skal være slået til, og rollen skal have
   * læseret til rapporter (reports.ts). Rapporten viser sagsnavne og priser,
   * så rollen skal også have læseret til projekter; modulvagten tjekker kun,
   * at sagsmodulet er slået til.
   */
  report: reportReadProcedure
    .input(reportInput)
    .query(async ({ ctx, input }) => {
      await assertModuleEnabled(ctx, "reports");
      return loadExpenseReport(ctx, input);
    }),

  /** Samme rapport som CSV (semikolon, dansk decimalkomma). */
  exportCsv: reportReadProcedure
    .input(reportInput)
    .query(async ({ ctx, input }) => {
      await assertModuleEnabled(ctx, "reports");
      const report = await loadExpenseReport(ctx, input);
      return {
        filename: `materialer-${input.from}-${input.to}.csv`,
        csv: expenseReportCsv(
          report,
          {
            date: st("jobs.csv.date"),
            job: st("jobs.csv.job"),
            employee: st("jobs.csv.employee"),
            description: st("jobs.csv.description"),
            quantity: st("jobs.csv.quantity"),
            unit: st("jobs.csv.unit"),
            cost: st("jobs.csv.cost"),
            sale: st("jobs.csv.sale"),
            margin: st("jobs.csv.margin"),
            inputVat: st("jobs.csv.inputVat"),
            status: st("jobs.csv.status"),
          },
          (l) =>
            !l.billable
              ? st("jobs.csv.notBillable")
              : l.invoiced
                ? st("jobs.csv.invoiced")
                : st("jobs.csv.uninvoiced"),
        ),
      };
    }),

  list: moduleReadProcedure("projects")
    .input(
      z.object({
        projectId: z.string().uuid(),
        includeArchived: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      const all = await seesAll(ctx);
      const rows = await ctx.db
        .select({
          expense: projectExpenses,
          userName: users.name,
        })
        .from(projectExpenses)
        .leftJoin(users, eq(users.id, projectExpenses.userId))
        .where(
          and(
            eq(projectExpenses.organizationId, orgId),
            eq(projectExpenses.projectId, input.projectId),
            input.includeArchived
              ? undefined
              : eq(projectExpenses.isArchived, false),
            all ? undefined : eq(projectExpenses.userId, ctx.session.user.id),
          ),
        )
        .orderBy(desc(projectExpenses.date), desc(projectExpenses.createdAt));
      const ids = rows.map((r) => r.expense.id);
      const receipts =
        ids.length > 0
          ? await ctx.db
              .select({
                id: projectFiles.id,
                expenseId: projectFiles.expenseId,
                filename: projectFiles.filename,
                contentType: projectFiles.contentType,
              })
              .from(projectFiles)
              .where(
                and(
                  inArray(projectFiles.expenseId, ids),
                  eq(projectFiles.isArchived, false),
                ),
              )
          : [];
      return rows.map(({ expense, userName }) => ({
        ...expense,
        userName,
        totals: expenseTotals(expense),
        receipts: receipts
          .filter((r) => r.expenseId === expense.id)
          .map((r) => ({
            id: r.id,
            filename: r.filename,
            contentType: r.contentType,
            url: `/api/project-files/${r.id}`,
          })),
      }));
    }),

  create: moduleWriteProcedure("time")
    .input(expenseFields.extend({ projectId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      const [row] = await ctx.db
        .insert(projectExpenses)
        .values({
          organizationId: orgId,
          userId: ctx.session.user.id,
          projectId: input.projectId,
          ...expenseValues(input),
        })
        .returning();
      return row;
    }),

  update: moduleWriteProcedure("time")
    .input(expenseFields.extend({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.projectExpenses.findFirst({
        where: and(
          eq(projectExpenses.id, input.id),
          eq(projectExpenses.organizationId, orgId),
        ),
      });
      await assertEditable(ctx, existing);
      const [row] = await ctx.db
        .update(projectExpenses)
        .set({ ...expenseValues(input), updatedAt: new Date() })
        .where(
          and(
            eq(projectExpenses.id, input.id),
            isNull(projectExpenses.invoiceId),
          ),
        )
        .returning();
      // En kladde nåede at tage posten mellem opslag og skrivning
      if (!row) await throwAlreadyInvoiced();
      return row;
    }),

  archive: moduleWriteProcedure("time")
    .input(
      z.object({ id: z.string().uuid(), archived: z.boolean().optional() }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.projectExpenses.findFirst({
        where: and(
          eq(projectExpenses.id, input.id),
          eq(projectExpenses.organizationId, orgId),
        ),
      });
      await assertEditable(ctx, existing);
      const [row] = await ctx.db
        .update(projectExpenses)
        .set({ isArchived: input.archived ?? true, updatedAt: new Date() })
        .where(
          and(
            eq(projectExpenses.id, input.id),
            isNull(projectExpenses.invoiceId),
          ),
        )
        .returning({ id: projectExpenses.id });
      if (!row) await throwAlreadyInvoiced();
      return { success: true };
    }),
});

// ---------------------------------------------------------------------------
// Kørsel
// ---------------------------------------------------------------------------

const mileageFields = z.object({
  projectId: z.string().uuid().nullable().optional(),
  date: dateStr,
  fromAddress: optionalText(300),
  toAddress: optionalText(300),
  km: decimal(0.1, 5000),
  purpose: optionalText(300),
  billable: z.boolean().default(true),
});

/** Organisationens egen sats; null = statens takst (mileage-rates.ts). */
async function orgMileageRate(db: Db, orgId: string): Promise<string | null> {
  const org = await db.query.organizations.findFirst({
    where: eq(organizations.id, orgId),
    columns: { mileageRatePerKm: true },
  });
  return org?.mileageRatePerKm ?? null;
}

/**
 * Den sats, der gemmes på en ny tur: organisationens egen eller statens takst
 * for turens år. Turen bærer altid sin sats, så et senere satsskift ikke
 * ændrer den.
 */
function rateForTrip(orgRate: string | null, date: string): string {
  return orgRate ?? stateMileageRate(date);
}

const mileageRouter = router({
  list: moduleReadProcedure("projects")
    .input(
      z.object({
        projectId: z.string().uuid(),
        includeArchived: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      const all = await seesAll(ctx);
      const orgRate = await orgMileageRate(ctx.db, orgId);
      const rows = await ctx.db
        .select({ trip: mileageEntries, userName: users.name })
        .from(mileageEntries)
        .leftJoin(users, eq(users.id, mileageEntries.userId))
        .where(
          and(
            eq(mileageEntries.organizationId, orgId),
            eq(mileageEntries.projectId, input.projectId),
            input.includeArchived
              ? undefined
              : eq(mileageEntries.isArchived, false),
            all ? undefined : eq(mileageEntries.userId, ctx.session.user.id),
          ),
        )
        .orderBy(desc(mileageEntries.date), desc(mileageEntries.createdAt));
      return rows.map(({ trip, userName }) => ({
        ...trip,
        userName,
        amount: mileageAmount(
          trip.km,
          trip.ratePerKm ?? rateForTrip(orgRate, trip.date),
        ),
      }));
    }),

  create: moduleWriteProcedure("time")
    .input(mileageFields)
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      if (input.projectId) await loadProject(ctx, input.projectId);
      const rate = await orgMileageRate(ctx.db, orgId);
      const [row] = await ctx.db
        .insert(mileageEntries)
        .values({
          organizationId: orgId,
          userId: ctx.session.user.id,
          projectId: input.projectId ?? null,
          date: input.date,
          fromAddress: input.fromAddress,
          toAddress: input.toAddress,
          km: input.km.toFixed(1),
          purpose: input.purpose,
          ratePerKm: rateForTrip(rate, input.date),
          billable: input.projectId ? input.billable : false,
        })
        .returning();
      return row;
    }),

  update: moduleWriteProcedure("time")
    .input(mileageFields.extend({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.mileageEntries.findFirst({
        where: and(
          eq(mileageEntries.id, input.id),
          eq(mileageEntries.organizationId, orgId),
        ),
      });
      await assertEditable(ctx, existing);
      if (input.projectId) await loadProject(ctx, input.projectId);
      // Ældre ture uden sats får den gældende nu (ellers skifter beløbet
      // ved hvert satsskift); en gemt sats røres ikke.
      const ratePerKm =
        existing?.ratePerKm ??
        rateForTrip(await orgMileageRate(ctx.db, orgId), input.date);
      const [row] = await ctx.db
        .update(mileageEntries)
        .set({
          projectId: input.projectId ?? null,
          date: input.date,
          fromAddress: input.fromAddress,
          toAddress: input.toAddress,
          km: input.km.toFixed(1),
          purpose: input.purpose,
          ratePerKm,
          billable: input.projectId ? input.billable : false,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(mileageEntries.id, input.id),
            isNull(mileageEntries.invoiceId),
          ),
        )
        .returning();
      if (!row) await throwAlreadyInvoiced();
      return row;
    }),

  archive: moduleWriteProcedure("time")
    .input(
      z.object({ id: z.string().uuid(), archived: z.boolean().optional() }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.mileageEntries.findFirst({
        where: and(
          eq(mileageEntries.id, input.id),
          eq(mileageEntries.organizationId, orgId),
        ),
      });
      await assertEditable(ctx, existing);
      const [row] = await ctx.db
        .update(mileageEntries)
        .set({ isArchived: input.archived ?? true, updatedAt: new Date() })
        .where(
          and(
            eq(mileageEntries.id, input.id),
            isNull(mileageEntries.invoiceId),
          ),
        )
        .returning({ id: mileageEntries.id });
      if (!row) await throwAlreadyInvoiced();
      return { success: true };
    }),

  /**
   * Kørselsoversigt pr. medarbejder for en periode (til skattefri
   * godtgørelse). Admins ser alle (eller én med userId); medlemmer kun sig
   * selv. Også ture uden sag tæller med.
   */
  report: moduleReadProcedure("time")
    .input(
      z.object({
        from: dateStr,
        to: dateStr,
        userId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => loadMileageReport(ctx, input)),

  /** Samme oversigt som CSV (semikolon, dansk decimalkomma). */
  exportCsv: moduleReadProcedure("time")
    .input(
      z.object({
        from: dateStr,
        to: dateStr,
        userId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const report = await loadMileageReport(ctx, input);
      return {
        filename: `koersel-${input.from}-${input.to}.csv`,
        csv: mileageCsv(report.trips, {
          date: st("jobs.csv.date"),
          employee: st("jobs.csv.employee"),
          from: st("jobs.csv.from"),
          to: st("jobs.csv.to"),
          purpose: st("jobs.csv.purpose"),
          job: st("jobs.csv.job"),
          km: st("jobs.csv.km"),
          rate: st("jobs.csv.rate"),
          amount: st("jobs.csv.amount"),
        }),
      };
    }),
});

async function loadMileageReport(
  ctx: JobCtx,
  input: { from: string; to: string; userId?: string },
) {
  const orgId = requireOrg(ctx);
  const all = await seesAll(ctx);
  const userFilter = all
    ? input.userId
      ? eq(mileageEntries.userId, input.userId)
      : undefined
    : eq(mileageEntries.userId, ctx.session.user.id);
  const orgRate = await orgMileageRate(ctx.db, orgId);
  // Et kundebegrænset medlem ser ikke ture på sager for kunder, det ikke
  // (længere) har adgang til; ture uden sag eller uden kunde tæller altid.
  const accessible = await getAccessibleClientIds(
    ctx.db,
    ctx.session.user.id,
    orgId,
  );
  const clientFilter =
    accessible === null
      ? undefined
      : or(
          isNull(mileageEntries.projectId),
          isNull(projects.clientId),
          accessible.length > 0
            ? inArray(projects.clientId, accessible)
            : undefined,
        );
  const rows = await ctx.db
    .select({
      trip: mileageEntries,
      userName: users.name,
      projectName: projects.name,
    })
    .from(mileageEntries)
    .leftJoin(users, eq(users.id, mileageEntries.userId))
    .leftJoin(projects, eq(projects.id, mileageEntries.projectId))
    .where(
      and(
        eq(mileageEntries.organizationId, orgId),
        eq(mileageEntries.isArchived, false),
        gte(mileageEntries.date, input.from),
        lt(mileageEntries.date, addDaysToDateStr(input.to, 1)),
        userFilter,
        clientFilter,
      ),
    )
    .orderBy(asc(mileageEntries.date), asc(mileageEntries.createdAt));

  const trips = rows.map(({ trip, userName, projectName }) => {
    const rate = trip.ratePerKm ?? rateForTrip(orgRate, trip.date);
    return {
      id: trip.id,
      date: trip.date,
      userId: trip.userId,
      userName: userName ?? "",
      fromAddress: trip.fromAddress,
      toAddress: trip.toAddress,
      purpose: trip.purpose,
      projectName,
      km: parseAmount(trip.km),
      ratePerKm: parseAmount(rate),
      amount: mileageAmount(trip.km, rate),
    };
  });
  const byUser = new Map<
    string,
    {
      userId: string;
      userName: string;
      km: number;
      amount: number;
      trips: number;
    }
  >();
  for (const trip of trips) {
    const row = byUser.get(trip.userId) ?? {
      userId: trip.userId,
      userName: trip.userName,
      km: 0,
      amount: 0,
      trips: 0,
    };
    row.km = Math.round((row.km + trip.km) * 10) / 10;
    row.amount = roundMoney(row.amount + trip.amount);
    row.trips += 1;
    byUser.set(trip.userId, row);
  }
  return {
    trips,
    employees: [...byUser.values()].sort((a, b) =>
      a.userName.localeCompare(b.userName),
    ),
    totalKm: sumKm(trips),
    totalAmount: roundMoney(trips.reduce((s, t) => s + t.amount, 0)),
  };
}

// ---------------------------------------------------------------------------
// Billeder og bilag (upload: /api/upload/project-file)
// ---------------------------------------------------------------------------

const filesRouter = router({
  list: moduleReadProcedure("projects")
    .input(
      z.object({
        projectId: z.string().uuid(),
        timeEntryId: z.string().uuid().optional(),
        kind: z.enum(["photo", "receipt"]).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      // Kvitteringer følger udlægget: et medlem ser kun bilag på egne
      // materialer (som expenses.list). Billeder er sagens dokumentation og
      // vises for alle, der kan læse sagen.
      const all = await seesAll(ctx);
      const accessible = await getAccessibleClientIds(
        ctx.db,
        ctx.session.user.id,
        orgId,
      );
      const rows = await ctx.db
        .select({
          id: projectFiles.id,
          kind: projectFiles.kind,
          tag: projectFiles.tag,
          caption: projectFiles.caption,
          filename: projectFiles.filename,
          contentType: projectFiles.contentType,
          sizeBytes: projectFiles.sizeBytes,
          timeEntryId: projectFiles.timeEntryId,
          expenseId: projectFiles.expenseId,
          userId: projectFiles.userId,
          userName: users.name,
          createdAt: projectFiles.createdAt,
          timeEntryDate: timeEntries.date,
          timeEntryDescription: timeEntries.description,
        })
        .from(projectFiles)
        .leftJoin(users, eq(users.id, projectFiles.userId))
        .leftJoin(
          projectExpenses,
          eq(projectExpenses.id, projectFiles.expenseId),
        )
        // Tidspostens dato og beskrivelse kun, når posten er synlig for
        // kalderen (som time.list: egne, eller alle for admins) og stadig
        // ligger på samme sag og hos en kunde, kalderen har adgang til.
        .leftJoin(
          timeEntries,
          and(
            eq(timeEntries.id, projectFiles.timeEntryId),
            eq(timeEntries.organizationId, orgId),
            eq(timeEntries.projectId, input.projectId),
            all ? undefined : eq(timeEntries.userId, ctx.session.user.id),
            accessible === null
              ? undefined
              : accessible.length > 0
                ? or(
                    isNull(timeEntries.clientId),
                    inArray(timeEntries.clientId, accessible),
                  )
                : isNull(timeEntries.clientId),
          ),
        )
        .where(
          and(
            eq(projectFiles.organizationId, orgId),
            eq(projectFiles.projectId, input.projectId),
            eq(projectFiles.isArchived, false),
            all
              ? undefined
              : or(
                  isNull(projectFiles.expenseId),
                  eq(projectExpenses.userId, ctx.session.user.id),
                ),
            input.timeEntryId
              ? eq(projectFiles.timeEntryId, input.timeEntryId)
              : undefined,
            input.kind ? eq(projectFiles.kind, input.kind) : undefined,
          ),
        )
        .orderBy(desc(projectFiles.createdAt));
      return rows.map(({ timeEntryDate, ...r }) => ({
        ...r,
        timeEntryDate: timeEntryDate
          ? timeEntryDate.toISOString().slice(0, 10)
          : null,
        url: `/api/project-files/${r.id}`,
      }));
    }),

  update: moduleWriteProcedure("time")
    .input(
      z.object({
        id: z.string().uuid(),
        caption: optionalText(300),
        tag: z.enum(["before", "after"]).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.projectFiles.findFirst({
        where: and(
          eq(projectFiles.id, input.id),
          eq(projectFiles.organizationId, orgId),
        ),
        columns: { userId: true, projectId: true },
      });
      await assertEditable(
        ctx,
        existing ? { ...existing, invoiceId: null } : undefined,
      );
      await ctx.db
        .update(projectFiles)
        .set({
          caption: input.caption,
          ...(input.tag !== undefined && { tag: input.tag }),
        })
        .where(eq(projectFiles.id, input.id));
      return { success: true };
    }),

  archive: moduleWriteProcedure("time")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = requireOrg(ctx);
      const existing = await ctx.db.query.projectFiles.findFirst({
        where: and(
          eq(projectFiles.id, input.id),
          eq(projectFiles.organizationId, orgId),
        ),
        columns: { userId: true, projectId: true },
      });
      await assertEditable(
        ctx,
        existing ? { ...existing, invoiceId: null } : undefined,
      );
      await ctx.db
        .update(projectFiles)
        .set({ isArchived: true })
        .where(eq(projectFiles.id, input.id));
      return { success: true };
    }),
});

// ---------------------------------------------------------------------------
// Timeseddel med kundekvittering
// ---------------------------------------------------------------------------

export async function buildTimesheetSnapshot(
  ctx: JobCtx,
  input: { projectId: string; from: string; to: string },
): Promise<JobTimesheetSnapshot> {
  const { orgId, project } = await loadProject(ctx, input.projectId);
  const all = await seesAll(ctx);
  const own = (col: typeof timeEntries.userId) =>
    all ? undefined : eq(col, ctx.session.user.id);
  const fromDate = entryDateFromStr(input.from);
  const toExclusive = entryDateFromStr(addDaysToDateStr(input.to, 1));

  const [entries, materials, trips, profile] = await Promise.all([
    ctx.db
      .select({
        id: timeEntries.id,
        date: timeEntries.date,
        description: timeEntries.description,
        hours: timeEntries.hours,
        employee: users.name,
      })
      .from(timeEntries)
      .leftJoin(users, eq(users.id, timeEntries.userId))
      .where(
        and(
          eq(timeEntries.organizationId, orgId),
          eq(timeEntries.projectId, input.projectId),
          // Som faktureringen: tid med en eksplicit anden kunde (fx fra før
          // sagen skiftede kunde) hører ikke til denne kundes timeseddel.
          project.clientId
            ? or(
                isNull(timeEntries.clientId),
                eq(timeEntries.clientId, project.clientId),
              )
            : isNull(timeEntries.clientId),
          gte(timeEntries.date, fromDate),
          lt(timeEntries.date, toExclusive),
          or(
            isNull(timeEntries.approvalStatus),
            inArray(timeEntries.approvalStatus, [
              "not_required",
              "pending",
              "approved",
            ]),
          ),
          nonDemoTime(),
          own(timeEntries.userId),
        ),
      )
      .orderBy(asc(timeEntries.date), asc(timeEntries.createdAt)),
    ctx.db
      .select()
      .from(projectExpenses)
      .where(
        and(
          eq(projectExpenses.organizationId, orgId),
          eq(projectExpenses.projectId, input.projectId),
          eq(projectExpenses.isArchived, false),
          gte(projectExpenses.date, input.from),
          lt(projectExpenses.date, addDaysToDateStr(input.to, 1)),
          all ? undefined : eq(projectExpenses.userId, ctx.session.user.id),
        ),
      )
      .orderBy(asc(projectExpenses.date)),
    ctx.db
      .select()
      .from(mileageEntries)
      .where(
        and(
          eq(mileageEntries.organizationId, orgId),
          eq(mileageEntries.projectId, input.projectId),
          eq(mileageEntries.isArchived, false),
          gte(mileageEntries.date, input.from),
          lt(mileageEntries.date, addDaysToDateStr(input.to, 1)),
          all ? undefined : eq(mileageEntries.userId, ctx.session.user.id),
        ),
      )
      .orderBy(asc(mileageEntries.date)),
    ctx.db.query.companyProfiles.findFirst({
      where: eq(companyProfiles.organizationId, orgId),
      columns: { name: true },
    }),
  ]);

  const time = entries.map((e) => ({
    id: e.id,
    date: e.date.toISOString().slice(0, 10),
    description: e.description ?? "",
    hours: parseAmount(e.hours),
    employee: e.employee,
  }));
  return {
    version: 1,
    projectName: project.name,
    clientId: project.clientId ?? null,
    clientName: project.client?.name ?? null,
    siteAddress: project.siteAddress ?? null,
    companyName: profile?.name ?? null,
    time,
    materials: materials.map((m) => ({
      id: m.id,
      date: m.date,
      description: m.description,
      quantity: parseAmount(m.quantity),
      unit: m.unit,
    })),
    mileage: trips.map((t) => ({
      id: t.id,
      date: t.date,
      km: parseAmount(t.km),
      route: tripRoute(t),
      purpose: t.purpose ?? null,
    })),
    totals: {
      hours: Math.round(time.reduce((s, e) => s + e.hours, 0) * 100) / 100,
      materialLines: materials.length,
      km: sumKm(trips),
    },
  };
}

async function loadTimesheet(ctx: JobCtx, id: string) {
  const orgId = requireOrg(ctx);
  const sheet = await ctx.db.query.jobTimesheets.findFirst({
    where: and(
      eq(jobTimesheets.id, id),
      eq(jobTimesheets.organizationId, orgId),
    ),
  });
  if (
    !sheet ||
    (sheet.userId !== ctx.session.user.id && !(await seesAll(ctx)))
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: await tr("serverErrors", "jobs.notFound"),
    });
  }
  // Stadig adgang til sagens kunde: ellers kunne et medlem, der har mistet
  // kundeadgangen, hente sedlen eller udstede et nyt link med kundens data.
  // Både den nuværende kunde og den, sedlen blev udstedt til (sagen kan være
  // flyttet til en anden kunde siden).
  await loadProject(ctx, sheet.projectId);
  await assertClientAccess(
    ctx.db,
    ctx.session.user.id,
    orgId,
    snapshotClientId(sheet.snapshot),
  );
  return sheet;
}

function snapshotClientId(snapshot: unknown): string | null {
  const id = (snapshot as JobTimesheetSnapshot | null)?.clientId;
  return typeof id === "string" ? id : null;
}

function publicSheet(sheet: typeof jobTimesheets.$inferSelect) {
  const { tokenHash: _tokenHash, ...rest } = sheet;
  return { ...rest, hasLink: Boolean(sheet.tokenHash) };
}

const periodInput = z
  .object({ projectId: z.string().uuid(), from: dateStr, to: dateStr })
  .refine((v) => v.from <= v.to, { message: "invalid_period" });

const timesheetsRouter = router({
  preview: moduleReadProcedure("projects")
    .input(periodInput)
    .query(async ({ ctx, input }) => buildTimesheetSnapshot(ctx, input)),

  list: moduleReadProcedure("projects")
    .input(z.object({ projectId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      const all = await seesAll(ctx);
      const accessible = await getAccessibleClientIds(
        ctx.db,
        ctx.session.user.id,
        orgId,
      );
      const snapshotClient = sql<
        string | null
      >`${jobTimesheets.snapshot} ->> 'clientId'`;
      // Listen bærer kun nøgletal: snapshot og underskrift hentes med get,
      // når en seddel åbnes.
      const rows = await ctx.db
        .select({
          id: jobTimesheets.id,
          projectId: jobTimesheets.projectId,
          userId: jobTimesheets.userId,
          periodStart: jobTimesheets.periodStart,
          periodEnd: jobTimesheets.periodEnd,
          status: jobTimesheets.status,
          signerName: jobTimesheets.signerName,
          signedAt: jobTimesheets.signedAt,
          signedVia: jobTimesheets.signedVia,
          invoiceId: jobTimesheets.invoiceId,
          createdAt: jobTimesheets.createdAt,
          hasLink: sql<boolean>`${jobTimesheets.tokenHash} is not null`,
          totals: sql<
            JobTimesheetSnapshot["totals"]
          >`${jobTimesheets.snapshot} -> 'totals'`,
        })
        .from(jobTimesheets)
        .where(
          and(
            eq(jobTimesheets.organizationId, orgId),
            eq(jobTimesheets.projectId, input.projectId),
            all ? undefined : eq(jobTimesheets.userId, ctx.session.user.id),
            // Sedler udstedt til en kunde, medlemmet ikke (længere) har
            // adgang til, vises ikke (sagen kan være flyttet til en anden kunde).
            accessible === null
              ? undefined
              : accessible.length > 0
                ? or(
                    isNull(snapshotClient),
                    inArray(snapshotClient, accessible),
                  )
                : isNull(snapshotClient),
          ),
        )
        .orderBy(desc(jobTimesheets.createdAt));
      return rows;
    }),

  get: moduleReadProcedure("projects")
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) =>
      publicSheet(await loadTimesheet(ctx, input.id)),
    ),

  create: moduleWriteProcedure("time")
    .input(periodInput)
    .mutation(async ({ ctx, input }) => {
      const snapshot = await buildTimesheetSnapshot(ctx, input);
      const orgId = requireOrg(ctx);
      const [row] = await ctx.db
        .insert(jobTimesheets)
        .values({
          organizationId: orgId,
          projectId: input.projectId,
          userId: ctx.session.user.id,
          periodStart: input.from,
          periodEnd: input.to,
          snapshot,
        })
        .returning();
      return publicSheet(row);
    }),

  /** Kunden skriver under på håndværkerens telefon. */
  signOnDevice: moduleWriteProcedure("time")
    .input(
      z.object({
        id: z.string().uuid(),
        signerName: signerNameSchema,
        signature: signatureSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await loadTimesheet(ctx, input.id);
      const [row] = await ctx.db
        .update(jobTimesheets)
        .set({
          status: "signed",
          signerName: input.signerName,
          signature: input.signature,
          signedAt: new Date(),
          signedVia: "device",
          // Et udsendt link kan ikke bruges, når sedlen er underskrevet
          tokenHash: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(jobTimesheets.id, input.id),
            eq(jobTimesheets.status, "pending"),
          ),
        )
        .returning();
      if (!row) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "jobs.timesheetNotPending"),
        });
      }
      return publicSheet(row);
    }),

  /**
   * Link til kunden (klientportalens token-mønster): kun hashen gemmes, og
   * linket vises én gang. Et nyt link erstatter det gamle.
   */
  createLink: moduleWriteProcedure("time")
    .input(
      z.object({
        id: z.string().uuid(),
        expiresInDays: z.number().int().min(1).max(90).default(14),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const sheet = await loadTimesheet(ctx, input.id);
      if (sheet.status !== "pending") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "jobs.timesheetNotPending"),
        });
      }
      const token = randomBytes(32).toString("base64url");
      const [row] = await ctx.db
        .update(jobTimesheets)
        .set({
          tokenHash: hashToken(token),
          tokenExpiresAt: new Date(
            Date.now() + input.expiresInDays * 86_400_000,
          ),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(jobTimesheets.id, input.id),
            eq(jobTimesheets.status, "pending"),
          ),
        )
        .returning({ id: jobTimesheets.id });
      // Sedlen blev underskrevet eller annulleret imens
      if (!row) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "jobs.timesheetNotPending"),
        });
      }
      return { url: `${getAppUrl()}/portal/timeseddel/${token}` };
    }),

  /** Annullér en ikke-underskrevet timeseddel (rækken bevares). */
  void: moduleWriteProcedure("time")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await loadTimesheet(ctx, input.id);
      const [row] = await ctx.db
        .update(jobTimesheets)
        .set({ status: "void", tokenHash: null, updatedAt: new Date() })
        .where(
          and(
            eq(jobTimesheets.id, input.id),
            eq(jobTimesheets.status, "pending"),
          ),
        )
        .returning({ id: jobTimesheets.id });
      if (!row) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "jobs.timesheetNotPending"),
        });
      }
      return { success: true };
    }),
});

// ---------------------------------------------------------------------------
// Fakturakladde for sagen
// ---------------------------------------------------------------------------

const invoiceInput = z.object({
  projectId: z.string().uuid(),
  mode: z.enum(["time_and_materials", "fixed_price"]),
  onAccountAmount: decimal(0.01, 100_000_000).nullable().optional(),
  includeExtras: z.boolean().optional(),
  notes: z.string().max(5000).optional(),
});

function invoiceTexts(projectName: string): JobInvoiceTexts {
  const day = (d: string) =>
    `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  return {
    time: (e) =>
      st("jobs.invoice.timeLine", {
        date: day(e.date),
        description: e.description || st("jobs.invoice.timeFallback"),
      }),
    material: (e) =>
      st("jobs.invoice.materialLine", {
        date: day(e.date),
        description: e.description,
      }),
    mileage: (e) =>
      st("jobs.invoice.mileageLine", {
        date: day(e.date),
        km: e.km.toLocaleString("da-DK", { maximumFractionDigits: 1 }),
        purpose: e.purpose ?? "",
      }).trim(),
    fixedPrice: () =>
      st("jobs.invoice.fixedPriceLine", { project: projectName }),
    onAccount: () => st("jobs.invoice.onAccountLine", { project: projectName }),
    fixedPriceRemainder: () =>
      st("jobs.invoice.fixedPriceRemainderLine", { project: projectName }),
  };
}

/**
 * Fast pris- og a conto-beløb, der allerede er faktureret på sagen: linjer på
 * fakturaer, der ikke er slettet, netto efter kreditnotaer (de kopierer
 * linjens art og sag med negativt beløb).
 */
async function fixedPriceInvoiced(
  db: Pick<Db, "select">,
  projectId: string,
): Promise<number> {
  const [row] = await db
    .select({
      total: sql<string | null>`coalesce(sum(${invoiceLines.amount}), 0)`,
    })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        eq(invoiceLines.projectId, projectId),
        inArray(invoiceLines.lineKind, ["fixed_price", "on_account"]),
        ne(invoices.status, "deleted"),
      ),
    );
  return parseAmount(row?.total ?? 0);
}

/**
 * Grundlaget for kladden. Inde i kladdens transaktion låses materialer, ture
 * og tidsposter (FOR UPDATE), så en samtidig rettelse, flytning eller
 * arkivering enten venter på kladden eller er slået igennem, før
 * grundlaget læses.
 */
async function loadInvoiceSource(
  ctx: JobCtx,
  input: z.infer<typeof invoiceInput>,
  options: { lock?: boolean } = {},
) {
  if (options.lock) {
    // Lås sagen før kunde, fast pris og allerede faktureret beløb læses:
    // to samtidige slutafregninger på samme sag venter på hinanden, så den
    // anden ser den førstes linjer i resten.
    await ctx.db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, input.projectId),
          eq(projects.organizationId, requireOrg(ctx)),
        ),
      )
      .for("update");
  }
  const { orgId, project } = await loadProject(ctx, input.projectId);
  if (!project.clientId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: await tr("serverErrors", "jobs.projectNeedsClient"),
    });
  }
  const clientId = project.clientId;
  const wantsExtras =
    input.mode === "time_and_materials" || input.includeExtras === true;

  const entriesQuery = ctx.db
    .select({
      id: timeEntries.id,
      date: timeEntries.date,
      description: timeEntries.description,
      hours: timeEntries.hours,
      rate: timeEntries.billableRate,
    })
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.projectId, project.id),
        or(isNull(timeEntries.clientId), eq(timeEntries.clientId, clientId)),
        // Samme regel som markEntriesBilled: ellers viser forhåndsvisningen
        // tid (fx på en intern kunde), som kladden ikke kan markere.
        unbilledTimeEntryFilter({ userId: ctx.session.user.id, orgId }),
        nonDemoTime(),
      ),
    );
  const expensesQuery = ctx.db
    .select()
    .from(projectExpenses)
    .where(
      and(
        eq(projectExpenses.organizationId, orgId),
        eq(projectExpenses.projectId, project.id),
        eq(projectExpenses.billable, true),
        eq(projectExpenses.isArchived, false),
        isNull(projectExpenses.invoiceId),
      ),
    );
  const tripsQuery = ctx.db
    .select()
    .from(mileageEntries)
    .where(
      and(
        eq(mileageEntries.organizationId, orgId),
        eq(mileageEntries.projectId, project.id),
        eq(mileageEntries.billable, true),
        eq(mileageEntries.isArchived, false),
        isNull(mileageEntries.invoiceId),
      ),
    );

  // Sekventielt: en transaktion har kun én forbindelse.
  const entries =
    input.mode === "time_and_materials"
      ? await (options.lock ? entriesQuery.for("update") : entriesQuery)
      : [];
  const expenses = wantsExtras
    ? await (options.lock ? expensesQuery.for("update") : expensesQuery)
    : [];
  const trips = wantsExtras
    ? await (options.lock ? tripsQuery.for("update") : tripsQuery)
    : [];
  const orgRate = await orgMileageRate(ctx.db, orgId);
  const invoicedBefore =
    input.mode === "fixed_price"
      ? await fixedPriceInvoiced(ctx.db, project.id)
      : 0;

  const client = await ctx.db.query.clients.findFirst({
    where: eq(clients.id, clientId),
    columns: { roundInvoiceHours: true },
  });
  // Kun linjerne afrundes; timesedlens dækning (sourceItems) sammenlignes med
  // de timer, kunden skrev under på.
  const billedEntries = await withInvoiceHours(
    ctx.db,
    { roundInvoiceHours: client?.roundInvoiceHours ?? false },
    entries,
  );

  const result = buildJobInvoiceLines(
    {
      entries: billedEntries.map((e) => ({
        id: e.id,
        date: e.date.toISOString().slice(0, 10),
        description: e.description,
        hours: e.hours,
        rate: e.rate,
      })),
      expenses: expenses.map((x) => ({
        id: x.id,
        date: x.date,
        description: x.description,
        quantity: x.quantity,
        unit: x.unit,
        unitPrice: x.unitPrice,
      })),
      // Ældre ture uden gemt sats: organisationens eller statens takst
      mileage: trips.map((t) => ({
        id: t.id,
        date: t.date,
        km: t.km,
        ratePerKm: t.ratePerKm ?? rateForTrip(orgRate, t.date),
        purpose: t.purpose,
      })),
    },
    invoiceTexts(project.name),
    {
      mode: input.mode as JobInvoiceMode,
      fallbackRatePerKm: null,
      fixedPrice: project.fixedPrice,
      onAccountAmount: input.onAccountAmount ?? null,
      includeExtras: input.includeExtras,
      fixedPriceInvoiced: invoicedBefore,
    },
  );
  // Grundlaget for de poster, der kom med på kladden: kundens godkendelse
  // følger kun med, hvis indholdet stadig er det, kunden skrev under på.
  const onDraft = new Set(
    result.lines.flatMap((l) =>
      [l.timeEntryId, l.expenseId, l.mileageEntryId].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );
  const sourceItems: InvoiceSourceItems = {
    time: entries
      .filter((e) => onDraft.has(e.id))
      .map((e) => ({
        id: e.id,
        date: e.date.toISOString().slice(0, 10),
        description: e.description ?? "",
        hours: parseAmount(e.hours),
      })),
    materials: expenses
      .filter((x) => onDraft.has(x.id))
      .map((x) => ({
        id: x.id,
        date: x.date,
        description: x.description,
        quantity: parseAmount(x.quantity),
        unit: x.unit,
      })),
    mileage: trips
      .filter((t) => onDraft.has(t.id))
      .map((t) => ({
        id: t.id,
        date: t.date,
        km: parseAmount(t.km),
        route: tripRoute(t),
        purpose: t.purpose ?? null,
      })),
  };
  return {
    orgId,
    project,
    clientId,
    fixedPriceInvoiced: invoicedBefore,
    hoursWithoutRate: sumHoursWithoutRate(
      billedEntries.map((e) => ({ hours: e.hours, billableRate: e.rate })),
    ),
    sourceItems,
    ...result,
  };
}

const invoicingRouter = router({
  preview: moduleWriteProcedure("invoices")
    .input(invoiceInput)
    .query(async ({ ctx, input }) => {
      const {
        lines,
        total,
        skippedMileageIds,
        fixedPriceRemaining,
        fixedPriceInvoiced: invoicedBefore,
        onAccountExceedsRemaining,
        hoursWithoutRate,
      } = await loadInvoiceSource(ctx, input);
      return {
        lines,
        total,
        skippedMileageCount: skippedMileageIds.length,
        fixedPriceInvoiced: invoicedBefore,
        fixedPriceRemaining,
        onAccountExceedsRemaining,
        hoursWithoutRate,
      };
    }),

  createDraft: moduleWriteProcedure("invoices")
    .input(invoiceInput)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const orgId = requireOrg(ctx);

      // Samme krav som invoices.create: den første faktura skal have
      // afsenderoplysninger (web viser vejen via appCode).
      const existing = await ctx.db.query.invoices.findFirst({
        where: eq(invoices.organizationId, orgId),
        columns: { id: true },
      });
      if (!existing) {
        await assertCompanyProfileForFirstInvoice(ctx.db, userId, orgId);
      }

      const language = await getOrgLanguage(ctx.db, orgId, userId);

      const { invoice, lineCount, total } = await ctx.db.transaction(
        async (tx) => {
          // Grundlaget læses og låses i transaktionen (se loadInvoiceSource);
          // tx har samme forespørgsels-API som db.
          const source = await loadInvoiceSource(
            { ...ctx, db: tx as unknown as Db },
            input,
            {
              lock: true,
            },
          );
          const { project, clientId, lines } = source;
          if (source.onAccountExceedsRemaining) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: await tr("serverErrors", "jobs.onAccountTooHigh", {
                remaining: (source.fixedPriceRemaining ?? 0).toFixed(2),
              }),
            });
          }
          if (lines.length === 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: await tr("serverErrors", "jobs.nothingToInvoice"),
            });
          }
          const client = await tx.query.clients.findFirst({
            where: and(
              eq(clients.id, clientId),
              eq(clients.organizationId, orgId),
            ),
            columns: { paymentTermsDays: true },
          });

          // Underskrevne timesedler for denne kunde, der dækker poster på
          // kladden, nævnes i noterne (kundens kvittering følger med).
          const unused = await tx
            .select()
            .from(jobTimesheets)
            .where(
              and(
                eq(jobTimesheets.organizationId, orgId),
                eq(jobTimesheets.projectId, project.id),
                eq(jobTimesheets.status, "signed"),
                isNull(jobTimesheets.invoiceId),
              ),
            )
            .orderBy(asc(jobTimesheets.periodStart))
            .for("update");
          const signed = sheetsCoveredBy(unused, clientId, source.sourceItems);
          const day = (d: string) =>
            `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
          const approvalNotes = signed.map((s) =>
            st("jobs.invoice.timesheetSigned", {
              from: day(s.periodStart),
              to: day(s.periodEnd),
              name: s.signerName ?? "",
              date: s.signedAt
                ? s.signedAt.toLocaleString("da-DK", {
                    timeZone: "Europe/Copenhagen",
                    dateStyle: "short",
                    timeStyle: "short",
                  })
                : "",
            }),
          );
          const projectDefaults = singleProjectDefaults(
            [{ projectId: project.id, project }],
            project.clientId,
          );
          const notes = [
            invoiceNotesWithProjectDefault(input.notes, projectDefaults) ||
              null,
            project.siteAddress
              ? st("jobs.invoice.siteAddress", {
                  address: project.siteAddress,
                })
              : null,
            ...approvalNotes,
          ]
            .filter(Boolean)
            .join("\n");

          let terms = projectOrClientTerms(
            projectDefaults,
            client?.paymentTermsDays,
          );
          if (terms == null) {
            const tpl = await tx.query.invoiceTemplates.findFirst({
              where: and(
                eq(invoiceTemplates.organizationId, orgId),
                eq(invoiceTemplates.isDefault, true),
              ),
              columns: { paymentTermsDays: true },
            });
            terms = tpl?.paymentTermsDays ?? null;
          }
          const today = copenhagenToday();
          const due = entryDateFromStr(addDaysToDateStr(today, terms ?? 14));
          const [created] = await tx
            .insert(invoices)
            .values({
              invoiceNumber: draftInvoiceNumber(language),
              clientId,
              userId,
              organizationId: orgId,
              amount: source.total.toFixed(2),
              status: "draft",
              issueDate: entryDateFromStr(today),
              dueDate: due,
              notes: notes || null,
              vatTreatment: clientVatTreatmentSql(clientId),
            })
            .returning();

          const entryIds = lines
            .map((l) => l.timeEntryId)
            .filter((id): id is string => Boolean(id));
          const marked = await markEntriesBilled(
            tx,
            entryIds,
            created.id,
            orgId,
            userId,
            clientId,
          );
          const expenseIds = lines
            .map((l) => l.expenseId)
            .filter((id): id is string => Boolean(id));
          const tripIds = lines
            .map((l) => l.mileageEntryId)
            .filter((id): id is string => Boolean(id));
          const now = new Date();
          // Samme betingelser som grundlaget: posten skal stadig ligge på
          // sagen, være fakturerbar, aktiv og ledig.
          const markedExpenses =
            expenseIds.length > 0
              ? await tx
                  .update(projectExpenses)
                  .set({
                    invoiceId: created.id,
                    invoicedAt: now,
                    updatedAt: now,
                  })
                  .where(
                    and(
                      inArray(projectExpenses.id, expenseIds),
                      eq(projectExpenses.projectId, project.id),
                      eq(projectExpenses.billable, true),
                      eq(projectExpenses.isArchived, false),
                      isNull(projectExpenses.invoiceId),
                    ),
                  )
                  .returning({ id: projectExpenses.id })
              : [];
          const markedTrips =
            tripIds.length > 0
              ? await tx
                  .update(mileageEntries)
                  .set({
                    invoiceId: created.id,
                    invoicedAt: now,
                    updatedAt: now,
                  })
                  .where(
                    and(
                      inArray(mileageEntries.id, tripIds),
                      eq(mileageEntries.projectId, project.id),
                      eq(mileageEntries.billable, true),
                      eq(mileageEntries.isArchived, false),
                      isNull(mileageEntries.invoiceId),
                    ),
                  )
                  .returning({ id: mileageEntries.id })
              : [];
          // En samtidig kladde fik nogle af posterne først: rul alt tilbage.
          if (
            marked !== entryIds.length ||
            markedExpenses.length !== expenseIds.length ||
            markedTrips.length !== tripIds.length
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: await tr("serverErrors", "jobs.invoiceConflict"),
            });
          }
          await tx.insert(invoiceLines).values(
            lines.map((l) => ({
              ...l,
              invoiceId: created.id,
              projectId: project.id,
            })),
          );
          await markMissingPrices(tx, created.id);
          if (signed.length > 0) {
            await tx
              .update(jobTimesheets)
              .set({ invoiceId: created.id, updatedAt: now })
              .where(
                and(
                  inArray(
                    jobTimesheets.id,
                    signed.map((s) => s.id),
                  ),
                  isNull(jobTimesheets.invoiceId),
                ),
              );
          }
          return {
            invoice: created,
            lineCount: lines.length,
            total: source.total,
          };
        },
      );

      return { invoice, lineCount, total };
    }),
});

// ---------------------------------------------------------------------------
// Sagsoverblik
// ---------------------------------------------------------------------------

export const jobsRouter = router({
  expenses: expensesRouter,
  mileage: mileageRouter,
  files: filesRouter,
  timesheets: timesheetsRouter,
  // Kladden kræver faktureringsmodulet ud over projekter (index.ts)
  invoicing: guardedRouter("invoicing", invoicingRouter),

  /** Nøgletal for sagen: materialer, kørsel og billeder (egne eller alle). */
  summary: moduleReadProcedure("projects")
    .input(z.object({ projectId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { orgId } = await loadProject(ctx, input.projectId);
      const all = await seesAll(ctx);
      const fallback = await orgMileageRate(ctx.db, orgId);
      const [expenses, trips, files] = await Promise.all([
        ctx.db
          .select()
          .from(projectExpenses)
          .where(
            and(
              eq(projectExpenses.organizationId, orgId),
              eq(projectExpenses.projectId, input.projectId),
              eq(projectExpenses.isArchived, false),
              all ? undefined : eq(projectExpenses.userId, ctx.session.user.id),
            ),
          ),
        ctx.db
          .select()
          .from(mileageEntries)
          .where(
            and(
              eq(mileageEntries.organizationId, orgId),
              eq(mileageEntries.projectId, input.projectId),
              eq(mileageEntries.isArchived, false),
              all ? undefined : eq(mileageEntries.userId, ctx.session.user.id),
            ),
          ),
        ctx.db
          .select({ id: projectFiles.id })
          .from(projectFiles)
          .where(
            and(
              eq(projectFiles.organizationId, orgId),
              eq(projectFiles.projectId, input.projectId),
              eq(projectFiles.isArchived, false),
              eq(projectFiles.kind, "photo"),
            ),
          ),
      ]);
      const totals = expenses.map((e) => ({ e, t: expenseTotals(e) }));
      return {
        materials: {
          count: expenses.length,
          cost: roundMoney(totals.reduce((s, x) => s + x.t.cost, 0)),
          sale: roundMoney(totals.reduce((s, x) => s + x.t.sale, 0)),
          uninvoicedSale: roundMoney(
            totals
              .filter((x) => x.e.billable && !x.e.invoiceId)
              .reduce((s, x) => s + x.t.sale, 0),
          ),
        },
        mileage: {
          count: trips.length,
          km: sumKm(trips),
          amount: roundMoney(
            trips.reduce(
              (s, t) =>
                s +
                mileageAmount(
                  t.km,
                  t.ratePerKm ?? rateForTrip(fallback, t.date),
                ),
              0,
            ),
          ),
        },
        photos: files.length,
        mileageRatePerKm: fallback ?? stateMileageRate(copenhagenToday()),
        mileageRateIsDefault: fallback === null,
      };
    }),
});
