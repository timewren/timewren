// SPDX-FileCopyrightText: 2025-present Mahope
// SPDX-License-Identifier: AGPL-3.0-only

import type { AuthInfo } from "@modelcontextprotocol/server";
import { TRPCError } from "@trpc/server";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { apiSiteForRequest } from "@/lib/api/api-site";
import { createdId, replayedInvoice, runOnce } from "@/lib/api/idempotency";
import {
  previewEntryInvoice,
  selectInvoiceEntries,
} from "@/lib/api/invoice-from-entries";
import { sendInvoiceFromApi } from "@/lib/api/invoice-send";
import { moreResultsHint, pageOffset } from "@/lib/api/list-query";
import { describeAccount } from "@/lib/api/mcp-account";
import { logToolActions } from "@/lib/api/mcp-actions";
import {
  buildKlippekortStatus,
  type KlippekortInput,
  klippekortSummary,
} from "@/lib/api/mcp-apps/klippekort-status";
import {
  currentMcpAppsContext,
  mcpAppsContextFor,
  runWithMcpAppsContext,
  withNegotiationSession,
} from "@/lib/api/mcp-apps/request-context";
import {
  toolUiMeta,
  UI_EXTENSION_ID,
  UI_MIME_TYPE,
  UI_SERVER_CAPABILITY,
} from "@/lib/api/mcp-apps/ui-extension";
import {
  VIEW_RESOURCE_META,
  VIEW_URIS,
  viewResourceContents,
} from "@/lib/api/mcp-apps/views";
import {
  buildWeekTimesheet,
  type WeekEntryInput,
  weekInstantBounds,
  weekRange,
  weekTimesheetSummary,
} from "@/lib/api/mcp-apps/week-timesheet";
import { verifyMcpToken } from "@/lib/api/mcp-auth";
import { createTimeEntriesBatch, MAX_BATCH_ENTRIES } from "@/lib/api/mcp-batch";
import {
  compactClient,
  compactInvoice,
  compactTimeEntry,
  errorText,
  INTERNAL_TIME_NOTE,
  readResult,
} from "@/lib/api/mcp-format";
import { registerInvoiceTools } from "@/lib/api/mcp-invoice-tools";
import { registerKlippekortTools } from "@/lib/api/mcp-klippekort-tools";
import { findClientsAndProjects, listProjectRows } from "@/lib/api/mcp-lookup";
import { OUTPUT_SCHEMAS } from "@/lib/api/mcp-output-schemas";
import { registerPrompts, registerResources } from "@/lib/api/mcp-resources";
import { guardToolScopes } from "@/lib/api/mcp-scopes";
import { registerTaskTools } from "@/lib/api/mcp-task-tools";
import { registerTimerTools } from "@/lib/api/mcp-timer-tools";
import {
  DESTRUCTIVE,
  identityFrom,
  optionalIdempotencyKey,
} from "@/lib/api/mcp-tool-helpers";
import { localizeTools } from "@/lib/api/mcp-tool-texts";
import type { ToolContext } from "@/lib/api/mcp-types";
import {
  parsePrepaidMode,
  resolveAutoPrepaidPackageId,
} from "@/lib/api/prepaid-auto";
import { patchTimeEntry } from "@/lib/api/time-entry-patch";
import type { Session } from "@/lib/auth";
import {
  MCP_RESOURCE_METADATA_PATH,
  mcpResourceUrlForHost,
} from "@/lib/auth/mcp-oauth";
import { db } from "@/lib/db";
import { INVOICE_PREVIEW_PERIODS } from "@/lib/invoicing/invoice-preview";
import { upgradeUrlOf } from "@/lib/trpc/app-code";
import { appRouter } from "@/lib/trpc/routers/index";
import {
  getClientIp,
  ipRateLimitKey,
  rateLimiter,
} from "@/lib/utils/rate-limiter";

// Build a per-request, org-scoped tRPC caller from the AuthInfo the
// verifyToken step resolved. Tools reuse the exact same logic as the REST API.
function callerFrom(ctx: ToolContext) {
  const { userId, organizationId } = identityFrom(ctx);
  const locale = ctx.http?.authInfo?.extra?.locale;
  return appRouter.createCaller({
    session: {
      user: { id: userId },
      activeOrganizationId: organizationId,
    } as Session & { activeOrganizationId: string | undefined },
    db,
    headers: new Headers(
      typeof locale === "string" ? { "accept-language": locale } : {},
    ),
  });
}

const detailArg = z
  .enum(["compact", "full"])
  .optional()
  .describe('"full" returns every field (default "compact")');

const INVOICE_STATUSES = [
  "draft",
  "sent",
  "paid",
  "overdue",
  "deleted",
] as const;

// Errors from the procedures arrive as raw validator output; say "field: problem".
// A plan limit also gets the link to the plans (#1307).
function readableErrors(server: {
  // biome-ignore lint/suspicious/noExplicitAny: McpServer.registerTool is heavily generic
  registerTool: (...args: any[]) => unknown;
}): void {
  const register = server.registerTool.bind(server);
  server.registerTool = (
    name: string,
    config: unknown,
    cb: (...args: unknown[]) => unknown,
  ) =>
    register(name, config, async (...args: unknown[]) => {
      try {
        return await cb(...args);
      } catch (error) {
        if (!(error instanceof TRPCError)) throw error;
        const text = errorText(error);
        const upgradeUrl = upgradeUrlOf(error);
        throw new TRPCError({
          code: error.code,
          message: upgradeUrl ? `${text} ${upgradeUrl}` : text,
          cause: error,
        });
      }
    });
}

// A create tool with an optional idempotencyKey. A repeated call is answered
// with the object the first one created.
function createOnce(
  extra: ToolContext,
  scope: string,
  key: string | undefined,
  run: () => Promise<ReturnType<typeof ok> | ReturnType<typeof fail>>,
  load: (id: string) => Promise<unknown>,
) {
  return runOnce(identityFrom(extra), scope, key, {
    run,
    idOf: (result) =>
      "isError" in result
        ? undefined
        : createdId(JSON.parse(result.content[0].text)),
    replay: async (id) => ok(await load(id)),
  });
}

// Wrap any JSON-serialisable result as MCP text content. A list that is only
// part of the result gets a second text block saying so (#573) — the data
// block keeps its shape, so existing consumers are unaffected.
function ok(data: unknown, hint?: string | null) {
  const content = [
    { type: "text" as const, text: JSON.stringify(data, null, 2) },
  ];
  if (hint) content.push({ type: "text" as const, text: hint });
  return { content };
}

// Shared paging inputs for the list tools. Defaults match what each tool
// returned before, so a call without them behaves as it did.
function pagingInput(defaultLimit: number, maxLimit: number) {
  return {
    page: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Page number, 1-indexed (default 1)"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(maxLimit)
      .optional()
      .describe(`Results per page (default ${defaultLimit}, max ${maxLimit})`),
  };
}

// Resultat for et værktøj med app-visning (#1357): structuredContent til
// visningen, en kort opsummering plus JSON som tekst til modellen og til værter
// uden MCP Apps.
function appResult(data: Record<string, unknown>, summary: string) {
  return {
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text: JSON.stringify(data, null, 2) },
    ],
    structuredContent: data,
  };
}

function fail(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

// Read by the model on connect. ChatGPT relies on the first 512 characters.
const SERVER_INSTRUCTIONS = [
  "Time tracking and invoicing. Turn a client or project name into an id with find; never guess ids.",
  "Get today's date from whoami.",
  "A klippekort is a prepaid hour package: use klippekort_status for the balance.",
  "Preview before you invoice (preview_invoice). Ask the user before you send, delete, mark as paid or sell a klippekort.",
  "Send an idempotencyKey when you create something, and reuse it on a retry.",
].join(" ");

const baseHandler = createMcpHandler(
  (server) => {
    // Håndhæv API-nøglens scopes pr. værktøj, som REST-ruternes requireScope.
    const { locale } = currentMcpAppsContext();
    localizeTools(server, locale);
    readableErrors(server);
    guardToolScopes(server);
    // Innermost: only calls that passed the scope check are logged
    logToolActions(server);

    server.registerTool(
      "whoami",
      {
        title: "Who am I",
        description:
          'Who the key belongs to, the organization with its name and currency, the user\'s time zone and language, today\'s date there, and the key\'s scopes. Call it first when you need "today" or "this week".',
        inputSchema: z.object({}),
        outputSchema: OUTPUT_SCHEMAS.whoami,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (_args, extra) => {
        const { userId, organizationId } = identityFrom(extra);
        return readResult(
          await describeAccount(
            userId,
            organizationId,
            extra.http?.authInfo?.scopes ?? [],
          ),
        );
      },
    );

    server.registerTool(
      "list_clients",
      {
        title: "List clients",
        description:
          'List clients with their default hourly rate, sorted by name. detail: "full" adds contact info and the other fields. Paginated: if there are more clients, a note says which page to request next.',
        inputSchema: z.object({
          q: z
            .string()
            .optional()
            .describe("Search name, email, company or CVR"),
          includeArchived: z.boolean().optional(),
          detail: detailArg,
          ...pagingInput(200, 500),
        }),
        outputSchema: OUTPUT_SCHEMAS.list_clients,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ q, includeArchived, detail, page = 1, limit = 200 }, extra) => {
        const result = await callerFrom(extra).clients.listPage({
          q,
          includeArchived,
          limit,
          offset: pageOffset(page, limit),
        });
        const compact = detail !== "full";
        return readResult(
          compact ? result.clients.map(compactClient) : result.clients,
          {
            key: "clients",
            compact,
            hint: moreResultsHint(
              "clients",
              page,
              limit,
              result.clients.length,
              result.total,
            ),
          },
        );
      },
    );

    server.registerTool(
      "get_client",
      {
        title: "Get client",
        description: "Get a single client by id.",
        inputSchema: z.object({ id: z.string().describe("Client id (UUID)") }),
        outputSchema: OUTPUT_SCHEMAS.get_client,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ id }, extra) =>
        readResult(await callerFrom(extra).clients.getById({ id })),
    );

    server.registerTool(
      "create_client",
      {
        title: "Create client",
        description:
          'Create a new client. Provide defaultHourlyRate as a decimal string (e.g. "850").',
        inputSchema: z.object({
          name: z.string().describe("Client name"),
          email: z.string().optional(),
          cvrNumber: z.string().optional(),
          defaultHourlyRate: z
            .string()
            .optional()
            .describe("Decimal as string"),
          notes: z.string().optional(),
          idempotencyKey: optionalIdempotencyKey,
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ idempotencyKey, ...args }, extra) => {
        const caller = callerFrom(extra);
        return createOnce(
          extra,
          "api.clients.create",
          idempotencyKey,
          async () => ok(await caller.clients.create(args)),
          (id) => caller.clients.getById({ id }),
        );
      },
    );

    server.registerTool(
      "list_projects",
      {
        title: "List projects",
        description:
          "List projects with their client and the hourly rate a new time entry would get today (a member rate first, then project rate, client rate and your own). Use the id as projectId.",
        inputSchema: z.object({
          clientId: z.string().optional(),
          search: z
            .string()
            .optional()
            .describe("Part of the project or client name"),
          includeArchived: z.boolean().optional(),
        }),
        outputSchema: OUTPUT_SCHEMAS.list_projects,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (args, extra) =>
        readResult(
          await listProjectRows(callerFrom(extra), identityFrom(extra), args),
          { key: "projects", compact: true },
        ),
    );

    server.registerTool(
      "find",
      {
        title: "Find client or project",
        description:
          'Find the client or project behind words like "Acme, the website". Returns at most 10 matches, best first, with ids and rates (for a client, its own rate; null means a default applies). Ask the user if several fit equally well.',
        inputSchema: z.object({ query: z.string().min(2).max(200) }),
        outputSchema: OUTPUT_SCHEMAS.find,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ query }, extra) =>
        readResult(
          await findClientsAndProjects(
            callerFrom(extra),
            identityFrom(extra),
            query,
          ),
        ),
    );

    server.registerTool(
      "list_time_entries",
      {
        title: "List time entries",
        description:
          "List time entries, newest first. Filter by client, project, date range, billable and billed status. Paginated: if there are more entries, a note says which page to request next.",
        inputSchema: z.object({
          clientId: z.string().optional(),
          projectId: z.string().optional(),
          startDate: z.string().optional().describe("YYYY-MM-DD"),
          endDate: z.string().optional().describe("YYYY-MM-DD"),
          isBillable: z.boolean().optional(),
          isBilled: z.boolean().optional(),
          detail: detailArg,
          ...pagingInput(100, 1000),
        }),
        outputSchema: OUTPUT_SCHEMAS.list_time_entries,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ detail, page = 1, limit = 100, ...filters }, extra) => {
        const result = await callerFrom(extra).time.list({
          ...filters,
          limit,
          offset: pageOffset(page, limit),
          includeTotal: true,
        });
        const compact = detail !== "full";
        return readResult(
          compact
            ? { ...result, entries: result.entries.map(compactTimeEntry) }
            : result,
          {
            compact,
            hint: moreResultsHint(
              "time entries",
              page,
              limit,
              result.entries.length,
              result.total ?? 0,
            ),
          },
        );
      },
    );

    server.registerTool(
      "create_time_entry",
      {
        title: "Create time entry",
        description:
          'Log a time entry for a client or project. Set startTime/endTime (ISO) so it shows in the calendar. billableRate overrides the rate hierarchy. To draw the hours from a prepaid package (klippekort), send prepaid: "auto" (the client\'s active auto-deduct package that expires first, same rule as the web app; no package = no deduction) or an explicit prepaidPackageId.',
        inputSchema: z.object({
          clientId: z.string().optional(),
          projectId: z.string().optional(),
          description: z.string(),
          hours: z.number().describe("Decimal hours, e.g. 1.5"),
          date: z.string().describe("YYYY-MM-DD"),
          startTime: z.string().optional().describe("ISO datetime"),
          endTime: z.string().optional().describe("ISO datetime"),
          isBillable: z.boolean().optional(),
          billableRate: z.string().optional().describe("Decimal as string"),
          activityTypeId: z
            .string()
            .optional()
            .describe(
              "Activity type id (UUID) from list_activity_types, e.g. bookkeeping or meetings",
            ),
          prepaid: z
            .literal("auto")
            .optional()
            .describe(
              '"auto" draws from the client\'s klippekort that expires first',
            ),
          prepaidPackageId: z
            .string()
            .optional()
            .describe(
              "Explicit klippekort id (UUID); cannot be combined with prepaid",
            ),
          idempotencyKey: optionalIdempotencyKey,
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ prepaid, prepaidPackageId, idempotencyKey, ...args }, extra) => {
        const mode = parsePrepaidMode({ prepaid, prepaidPackageId });
        if (!mode.ok) return fail(mode.message);
        const caller = callerFrom(extra);
        return createOnce(
          extra,
          "api.time.create",
          idempotencyKey,
          async () => {
            // prepaid: "auto" (#422) — samme udløber-først-regel som web
            const packageId = mode.auto
              ? await resolveAutoPrepaidPackageId(caller, args)
              : prepaidPackageId;
            return ok(
              await caller.time.create({
                ...args,
                prepaidPackageId: packageId ?? undefined,
              }),
              args.clientId || args.projectId ? null : INTERNAL_TIME_NOTE,
            );
          },
          (id) => caller.time.getById({ id }),
        );
      },
    );

    server.registerTool(
      "create_time_entries",
      {
        title: "Create several time entries",
        description:
          "Log up to 50 time entries in one call, for example a week from notes. Run with dryRun: true first and show the user the rows, then run without it. Always send an idempotencyKey: if some rows fail, correct them and resend the whole list, in the same order, with the same key, and only the missing rows are created.",
        inputSchema: z.object({
          entries: z
            .array(
              z.object({
                clientId: z.string().optional(),
                projectId: z.string().optional(),
                description: z.string(),
                hours: z.number().describe("Decimal hours, e.g. 1.5"),
                date: z.string().describe("YYYY-MM-DD"),
                startTime: z.string().optional().describe("ISO datetime"),
                endTime: z.string().optional().describe("ISO datetime"),
                isBillable: z.boolean().optional(),
                billableRate: z.string().optional(),
                activityTypeId: z.string().optional(),
                prepaid: z.literal("auto").optional(),
                prepaidPackageId: z.string().optional(),
              }),
            )
            .min(1)
            .max(MAX_BATCH_ENTRIES),
          idempotencyKey: optionalIdempotencyKey,
          dryRun: z.boolean().optional().describe("Check without creating"),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ entries, idempotencyKey, dryRun }, extra) =>
        ok(
          await createTimeEntriesBatch({
            caller: callerFrom(extra),
            userId: identityFrom(extra).userId,
            rows: entries,
            idempotencyKey,
            dryRun,
          }),
        ),
    );

    server.registerTool(
      "update_time_entry",
      {
        title: "Update time entry",
        description:
          "Update fields on a time entry. Only provided fields change; omitted fields keep their current value. Send clientId or projectId as null to remove it. Billed entries are locked. prepaid: \"auto\" draws the entry from the client's klippekort that expires first (kept if already drawn from one of the client's packages); prepaidPackageId moves the deduction, null removes it.",
        inputSchema: z.object({
          id: z.string().describe("Time entry id (UUID)"),
          description: z.string().optional(),
          hours: z.number().positive().optional(),
          date: z.string().min(1).optional().describe("YYYY-MM-DD"),
          clientId: z
            .string()
            .nullable()
            .optional()
            .describe("null removes the client"),
          projectId: z
            .string()
            .nullable()
            .optional()
            .describe("null removes the project"),
          isBillable: z.boolean().optional(),
          billableRate: z.string().optional(),
          startTime: z.string().optional(),
          endTime: z.string().optional(),
          activityTypeId: z
            .string()
            .nullable()
            .optional()
            .describe("Activity type id (UUID); null removes the activity"),
          prepaid: z
            .literal("auto")
            .optional()
            .describe(
              '"auto" draws from the client\'s klippekort that expires first',
            ),
          prepaidPackageId: z
            .string()
            .nullable()
            .optional()
            .describe(
              "Klippekort id (UUID) to draw from; null removes the deduction",
            ),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async ({ id, ...args }, extra) => {
        // PATCH-semantik (#718): kun sendte felter ændres, eksplicit null rydder.
        const patch = Object.fromEntries(
          Object.entries(args).filter(([, v]) => v !== undefined),
        );
        const result = await patchTimeEntry(callerFrom(extra), id, patch);
        return result.ok ? ok(result.entry) : fail(result.message);
      },
    );

    server.registerTool(
      "preview_invoice",
      {
        title: "Preview invoice",
        description:
          "Show what an invoice for a client would contain, by the same selection as the web app: unbilled billable time, not klippekort time. Creates nothing. To create the draft, call invoice_from_time_entries with the returned timeEntryIds (not when the list is empty) and check that its total matches. If hoursWithoutRate is above 0, those hours have no hourly rate and count as 0: tell the user before you create the draft.",
        inputSchema: z.object({
          clientId: z.string().describe("Client id (UUID)"),
          period: z
            .enum(INVOICE_PREVIEW_PERIODS)
            .optional()
            .describe("Which time to include (default all)"),
        }),
        outputSchema: OUTPUT_SCHEMAS.preview_invoice,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ clientId, period }, extra) => {
        const preview = await callerFrom(extra).invoices.previewLines({
          clientId,
          period,
        });
        return readResult({
          clientId,
          clientName: preview.clientName,
          entryCount: preview.lineItems.length,
          totalAmount: preview.totalAmount,
          hoursWithoutRate: preview.hoursWithoutRate,
          lineItems: preview.lineItems,
          timeEntryIds: preview.timeEntryIds,
        });
      },
    );

    server.registerTool(
      "delete_time_entry",
      {
        title: "Delete time entry",
        description:
          "Delete a time entry for good. Hours drawn from a klippekort go back to it. Billed entries cannot be deleted. Confirm the entry with the user first.",
        inputSchema: z.object({
          id: z.string().describe("Time entry id (UUID)"),
        }),
        annotations: DESTRUCTIVE,
      },
      async ({ id }, extra) => {
        await callerFrom(extra).time.delete({ id });
        return ok({ id, deleted: true });
      },
    );

    registerTimerTools(server, callerFrom);
    registerTaskTools(server, callerFrom);
    registerKlippekortTools(server, callerFrom);
    registerInvoiceTools(server, callerFrom);

    server.registerTool(
      "list_activity_types",
      {
        title: "List activity types",
        description:
          "List the account's activity types (e.g. bookkeeping, payroll, meetings). They are defined once and can be used on time entries for every client; pass the id as activityTypeId. allowedByProject lists the only activity ids a project accepts; a project that is not listed accepts all.",
        inputSchema: z.object({}),
        outputSchema: OUTPUT_SCHEMAS.list_activity_types,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (_args, extra) =>
        readResult(await callerFrom(extra).activityTypes.picker()),
    );

    server.registerTool(
      "list_prepaid_packages",
      {
        title: "List prepaid packages (klippekort)",
        description:
          "List prepaid hour packages (klippekort) with their balance: total, used and remaining hours, expiry and status. Filter by client.",
        inputSchema: z.object({
          clientId: z.string().optional(),
          activeOnly: z.boolean().optional().describe("Only active packages"),
          includeArchived: z.boolean().optional(),
        }),
        outputSchema: OUTPUT_SCHEMAS.list_prepaid_packages,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ clientId, activeOnly, includeArchived }, extra) => {
        const packages = await callerFrom(extra).prepaid.list({
          clientId,
          activeOnly,
          includeArchived,
        });
        return readResult(
          packages.map((p) => ({
            id: p.id,
            name: p.name,
            clientId: p.clientId,
            clientName: p.client?.name ?? null,
            totalHours: p.totalHours,
            usedHours: p.usedHours,
            remainingHours: p.remainingHours,
            purchaseDate: p.purchaseDate,
            expiryDate: p.expiryDate,
            isActive: p.isActive,
          })),
          { key: "packages" },
        );
      },
    );

    server.registerTool(
      "unbilled_summary",
      {
        title: "Unbilled summary",
        description:
          "Unbilled (billable, not yet invoiced) hours and amount grouped by client, with totals.",
        inputSchema: z.object({}),
        outputSchema: OUTPUT_SCHEMAS.unbilled_summary,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (_args, extra) => {
        // Same aggregate as GET /api/v1/reports/unbilled. Aggregating
        // time.list here stopped silently at its default of 100 entries.
        const groups = await callerFrom(extra).time.unbilledByClient();
        let totalHours = 0;
        let totalAmount = 0;
        for (const g of groups) {
          totalHours += g.hours;
          totalAmount += g.value;
        }
        return readResult({
          totalHours: totalHours.toFixed(2),
          totalAmount: totalAmount.toFixed(2),
          byClient: [...groups]
            .sort((a, b) => b.value - a.value)
            .map((g) => ({
              clientId: g.clientId,
              clientName: g.clientName,
              hours: g.hours.toFixed(2),
              amount: g.value.toFixed(2),
              entryCount: g.entryCount,
            })),
        });
      },
    );

    server.registerTool(
      "list_invoices",
      {
        title: "List invoices",
        description:
          "List invoices, newest first, optionally for a single client or status. Paginated: if there are more invoices, a note says which page to request next.",
        inputSchema: z.object({
          clientId: z.string().optional(),
          status: z.enum(INVOICE_STATUSES).optional(),
          detail: detailArg,
          ...pagingInput(100, 500),
        }),
        outputSchema: OUTPUT_SCHEMAS.list_invoices,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ clientId, status, detail, page = 1, limit = 100 }, extra) => {
        const result = await callerFrom(extra).invoices.listPage({
          clientId,
          status,
          limit,
          offset: pageOffset(page, limit),
        });
        const compact = detail !== "full";
        return readResult(
          compact ? result.invoices.map(compactInvoice) : result.invoices,
          {
            key: "invoices",
            compact,
            hint: moreResultsHint(
              "invoices",
              page,
              limit,
              result.invoices.length,
              result.total,
            ),
          },
        );
      },
    );

    server.registerTool(
      "invoice_from_time_entries",
      {
        title: "Invoice from time entries",
        description:
          "Generate a draft invoice from a client's time entries. With dryRun=true, returns the line items + total WITHOUT creating anything (preview). Omit timeEntryIds to use all unbilled billable entries for the client. Creating (dryRun=false) marks the entries billed. Confirm with the user first, and say so if hoursWithoutRate is above 0: those hours have no hourly rate and count as 0.",
        inputSchema: z.object({
          clientId: z.string(),
          timeEntryIds: z.array(z.string()).optional(),
          notes: z
            .string()
            .optional()
            .describe(
              "Left out or empty: the invoice note of the project, when every entry is from it",
            ),
          dueDate: z
            .string()
            .optional()
            .describe(
              "YYYY-MM-DD. Left out: from the payment terms of the project or client",
            ),
          dryRun: z.boolean().optional().describe("Preview without creating"),
          idempotencyKey: optionalIdempotencyKey,
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async (
        { clientId, timeEntryIds, notes, dueDate, dryRun, idempotencyKey },
        extra,
      ) => {
        const caller = callerFrom(extra);
        const run = async () => {
          // An empty list (an empty preview) must not mean "everything"
          if (timeEntryIds?.length === 0)
            return fail(
              "timeEntryIds is empty, so there is nothing to invoice. Leave it out to invoice all unbilled billable time.",
            );
          const selected = await selectInvoiceEntries(
            caller.invoices,
            clientId,
            timeEntryIds,
          );
          if (!selected)
            return fail(
              "One or more of the given timeEntryIds cannot be invoiced for this client: not found, already billed, prepaid, non-billable or awaiting approval.",
            );
          if (selected.length === 0)
            return fail(
              "No unbilled billable time entries for this client. Use unbilled_summary to see which clients have billable time.",
            );
          if (dryRun)
            return ok({
              dryRun: true,
              clientId,
              ...previewEntryInvoice(selected),
            });
          return ok(
            await caller.invoices.generateFromTimeEntries({
              clientId,
              timeEntryIds: selected.map((e) => e.id),
              notes,
              dueDate,
            }),
          );
        };
        // A preview creates nothing, so it never claims or replays a key
        return createOnce(
          extra,
          "api.invoices.fromTime",
          dryRun ? undefined : idempotencyKey,
          run,
          (id) => replayedInvoice(() => caller.invoices.getById({ id })),
        );
      },
    );

    server.registerTool(
      "send_invoice",
      {
        title: "Send invoice",
        description:
          "Email an invoice to the client. This is outward-facing and hard to undo. Confirm with the user first. Only draft invoices are sent; pass resend: true to email an invoice again. get_invoice shows the due date before you send, and the answer's dueDate is the one the client got.",
        inputSchema: z.object({
          id: z.string().describe("Invoice id (UUID)"),
          resend: z
            .boolean()
            .optional()
            .describe("Email an invoice that has already been sent"),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
        },
      },
      async ({ id, resend }, extra) => {
        const { userId, organizationId } = identityFrom(extra);
        const { success, invoiceDueDate } = await sendInvoiceFromApi({
          caller: callerFrom(extra),
          userId,
          organizationId,
          id,
          resend,
        });
        return ok({
          success,
          dueDate: invoiceDueDate?.toISOString().slice(0, 10) ?? null,
        });
      },
    );

    // MCP Apps (#1357). Værktøjerne findes altid og svarer med tekst; kun når
    // klienten ikke har sagt nej til UI-udvidelsen, får de `_meta.ui`, og
    // ui://-ressourcerne registreres. Visningernes skrivninger går via
    // tools/call til de samme værktøjer og scope-vagten ovenfor.
    const apps = currentMcpAppsContext();
    const withUi = apps.ui !== false;

    server.registerTool(
      "week_timesheet",
      {
        title: "Week timesheet",
        description:
          "Show the user's own time entries for one week (Monday to Sunday) grouped by day, with totals. Hosts that support MCP Apps render an interactive timesheet where entries can be edited (through update_time_entry); others get a text summary. Use for 'show my week'.",
        inputSchema: z.object({
          week: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
            .optional()
            .describe("Any date in the week, YYYY-MM-DD (default: this week)"),
        }),
        outputSchema: OUTPUT_SCHEMAS.week_timesheet,
        annotations: { readOnlyHint: true, openWorldHint: false },
        ...(withUi ? { _meta: toolUiMeta(VIEW_URIS.timesheet) } : {}),
      },
      async ({ week }, extra) => {
        const { weekStart, weekEnd } = weekRange(week);
        // Grænserne er danske døgn, ligesom grupperingen: en post kl. 00.30
        // mandag dansk tid (23.30Z søndag) hører til den nye uge.
        const bounds = weekInstantBounds(weekStart, weekEnd);
        const result = await callerFrom(extra).time.list({
          startDate: bounds.startDate,
          endBefore: bounds.endBefore,
          onlyOwn: true,
          limit: 1000,
          sortBy: "date",
          sortOrder: "asc",
        });
        const sheet = buildWeekTimesheet(
          result.entries as unknown as WeekEntryInput[],
          weekStart,
          result.hasMore,
        );
        return appResult(
          {
            ...sheet,
            appLink: `${apps.appUrl}/dashboard/time?range=custom&from=${weekStart}&to=${weekEnd}`,
          },
          weekTimesheetSummary(sheet),
        );
      },
    );

    server.registerTool(
      "klippekort_status",
      {
        title: "Klippekort status",
        description:
          "Show prepaid hour packages (klippekort) with remaining hours, a low/critical level and expiry, most urgent first. Hosts that support MCP Apps render gauges with a draft-invoice and top-up action; others get a text summary. Use for 'how much is left on <client>'s klippekort'.",
        inputSchema: z.object({
          clientId: z.string().optional().describe("Only this client (UUID)"),
          includeInactive: z
            .boolean()
            .optional()
            .describe("Include used-up and deactivated packages"),
        }),
        outputSchema: OUTPUT_SCHEMAS.klippekort_status,
        annotations: { readOnlyHint: true, openWorldHint: false },
        ...(withUi ? { _meta: toolUiMeta(VIEW_URIS.klippekort) } : {}),
      },
      async ({ clientId, includeInactive }, extra) => {
        const packages = await callerFrom(extra).prepaid.list({
          clientId,
          activeOnly: !includeInactive,
        });
        const status = buildKlippekortStatus(
          packages as unknown as KlippekortInput[],
        );
        return appResult(
          {
            ...status,
            cards: status.cards.map((c) => ({
              ...c,
              appLink: `${apps.appUrl}/dashboard/klippekort/${c.id}`,
            })),
            appLink: `${apps.appUrl}/dashboard/klippekort`,
          },
          klippekortSummary(status),
        );
      },
    );

    registerResources(server, callerFrom, locale === "da");
    registerPrompts(server, locale === "da");

    if (withUi) {
      for (const view of ["timesheet", "klippekort"] as const) {
        server.registerResource(
          view === "timesheet" ? "Week timesheet view" : "Klippekort view",
          VIEW_URIS[view],
          { mimeType: UI_MIME_TYPE, _meta: VIEW_RESOURCE_META },
          async () => viewResourceContents(view, apps.brandId),
        );
      }
    }
  },
  {
    serverInfo: { name: "timetrack", version: "1.0.0" },
    // Udvidelsen annonceres altid; klienten annoncerer sin side (SEP-1865).
    capabilities: { extensions: { [UI_EXTENSION_ID]: UI_SERVER_CAPABILITY } },
    instructions: SERVER_INSTRUCTIONS,
  },
);

// Efter godkendt token: plan-afvisning (403, re-autorisation hjælper ikke) og
// rate limit pr. nøgle/AI-app og bruger, før selve MCP-protokollen.
async function gatedHandler(req: Request): Promise<Response> {
  const info = (req as Request & { auth?: AuthInfo }).auth;
  const extra = (info?.extra ?? {}) as {
    userId?: unknown;
    locale?: unknown;
    planDenied?: unknown;
    accessDenied?: unknown;
  };
  // planDenied: OAuth-org uden betalt plan. accessDenied: API-nøglens org har
  // slået Public API-modulet fra (account-gate.ts).
  const denied = extra.planDenied ?? extra.accessDenied;
  if (typeof denied === "string") {
    return Response.json(
      { error: "forbidden", error_description: denied },
      { status: 403 },
    );
  }
  const limit = await rateLimiter.check(
    `mcp:${info?.clientId ?? ""}:${String(extra.userId ?? "")}`,
    "mcp",
  );
  if (!limit.allowed) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many requests" },
      {
        status: 429,
        headers: { "Retry-After": String(Math.ceil(limit.resetIn / 1000)) },
      },
    );
  }
  const apps = {
    ...(await mcpAppsContextFor(req)),
    locale: typeof extra.locale === "string" ? extra.locale : undefined,
  };
  const res = await runWithMcpAppsContext(apps, () => baseHandler(req));
  return withNegotiationSession(res, apps);
}

// 401 bærer `WWW-Authenticate: Bearer resource_metadata=…` (RFC 9728), så
// Claude/ChatGPT kan finde autorisationsserveren og starte OAuth-flowet. Den
// peger på den host, klienten kaldte, for ressourcen skal have samme origin. På
// en TimeWren-host er det TimeWrens egen.
const authedHandler = (req: Request) =>
  withMcpAuth(gatedHandler, verifyMcpToken, {
    required: true,
    resourceMetadataPath: MCP_RESOURCE_METADATA_PATH,
    resourceUrl: new URL(
      mcpResourceUrlForHost(
        req.headers.get("host"),
        apiSiteForRequest(req).appUrl.replace(/\/+$/, ""),
      ),
    ).origin,
  })(req);

// Brute-force-loft pr. IP, som REST-nøgleopslaget: alle kald tæller, et
// gyldigt token nulstiller budgettet, så kun fejlede forsøg ophobes.
async function handler(req: Request): Promise<Response> {
  const ipKey = ipRateLimitKey(getClientIp(req.headers), "mcp-auth");
  const ipLimit = await rateLimiter.check(ipKey, "apiAuth");
  if (!ipLimit.allowed) {
    return Response.json(
      { error: "rate_limited", error_description: "Too many requests" },
      {
        status: 429,
        headers: { "Retry-After": String(Math.ceil(ipLimit.resetIn / 1000)) },
      },
    );
  }
  const res = await authedHandler(req);
  if (res.status !== 401) await rateLimiter.reset(ipKey);
  return res;
}

export { handler as GET, handler as POST };
