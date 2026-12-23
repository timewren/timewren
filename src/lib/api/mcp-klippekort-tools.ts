/** MCP tools for prepaid hour packages (klippekort) */
import { z } from "zod";
import { readResult } from "@/lib/api/mcp-format";
import { OUTPUT_SCHEMAS } from "@/lib/api/mcp-output-schemas";
import {
  assertSameTarget,
  day,
  isoDate,
  json,
  once,
  optionalIdempotencyKey,
  READ_ONLY,
  requiredIdempotencyKey,
  WRITE,
  WRITE_IDEMPOTENT,
} from "@/lib/api/mcp-tool-helpers";
import type { CallerFrom, McpServer } from "@/lib/api/mcp-types";
import { forecastPrepaid } from "@/lib/prepaid/forecast";
import {
  sortUsageByDisplayDate,
  usageDisplayDate,
} from "@/lib/prepaid/usage-view";
import { copenhagenToday } from "@/lib/time/copenhagen";

const MAX_USAGE_ROWS = 100;

function compactPackage(p: {
  id: string;
  name: string;
  clientId: string;
  totalHours: string | null;
  usedHours: string | null;
  remainingHours: string | null;
  hourlyRate: string | null;
  purchaseDate: Date | null;
  expiryDate: Date | null;
  isActive: boolean | null;
}) {
  return {
    id: p.id,
    name: p.name,
    clientId: p.clientId,
    totalHours: p.totalHours,
    usedHours: p.usedHours,
    remainingHours: p.remainingHours,
    hourlyRate: p.hourlyRate,
    purchaseDate: day(p.purchaseDate),
    expiryDate: day(p.expiryDate),
    isActive: p.isActive,
  };
}

const round = (hours: number) => Math.round(hours * 100) / 100;

export function registerKlippekortTools(
  server: McpServer,
  callerFrom: CallerFrom,
) {
  server.registerTool(
    "klippekort_usage",
    {
      title: "Klippekort usage and forecast",
      description:
        "One klippekort in detail: balance, the latest time entries drawn from it, the average use per week over the last 30 days, and the date it is expected to run out. Get the id from klippekort_status.",
      inputSchema: z.object({
        id: z.string().describe("Klippekort id (UUID)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_USAGE_ROWS)
          .optional()
          .describe("Number of usage rows (default 20)"),
      }),
      outputSchema: OUTPUT_SCHEMAS.klippekort_usage,
      annotations: READ_ONLY,
    },
    async ({ id, limit = 20 }, extra) => {
      const pkg = await callerFrom(extra).prepaid.getById({ id });
      const forecast = forecastPrepaid({
        createdAt: pkg.createdAt ?? pkg.purchaseDate,
        remainingHours: Number(pkg.remainingHours ?? 0),
        usage: pkg.usageHistory,
        now: new Date(),
        isActive: pkg.isActive ?? undefined,
        expiryDate: pkg.expiryDate,
      });
      return readResult(
        {
          ...compactPackage(pkg),
          clientName: pkg.client?.name ?? null,
          forecast: {
            hoursPerWeek: round(forecast.hoursPerWeek),
            // null: too little use to say anything
            expectedEmptyDate: forecast.exhaustionDate,
            expiresBeforeEmpty: forecast.expiresBeforeExhaustion,
          },
          usageCount: pkg.usageHistory.length,
          usage: sortUsageByDisplayDate(pkg.usageHistory)
            .slice(0, limit)
            .map((u) => ({
              date: day(usageDisplayDate(u)),
              hours: u.hoursUsed,
              description: u.timeEntry?.description ?? u.description ?? null,
              projectName: u.timeEntry?.project?.name ?? null,
            })),
        },
        { compact: true },
      );
    },
  );

  server.registerTool(
    "create_prepaid_package",
    {
      title: "Create klippekort",
      description:
        "Create a prepaid hour package (klippekort) for a client. It does not create an invoice for the sale. Confirm client, hours and rate with the user first.",
      inputSchema: z.object({
        clientId: z.string().describe("Client id (UUID)"),
        name: z.string().min(2),
        totalHours: z.number().positive(),
        hourlyRate: z.number().min(0),
        purchaseDate: isoDate.optional().describe("Default today"),
        expiryDate: isoDate.optional(),
        idempotencyKey: optionalIdempotencyKey,
      }),
      annotations: WRITE,
    },
    async ({ idempotencyKey, purchaseDate, ...input }, extra) => {
      const caller = callerFrom(extra);
      // prepaid.create does not check a member's access to the client
      await caller.clients.getById({ id: input.clientId });
      return json(
        await once(
          extra,
          "mcp.create_klippekort",
          idempotencyKey,
          async () =>
            compactPackage(
              await caller.prepaid.create({
                ...input,
                purchaseDate: purchaseDate ?? copenhagenToday(),
              }),
            ),
          async (id) => compactPackage(await caller.prepaid.getById({ id })),
        ),
      );
    },
  );

  server.registerTool(
    "top_up_prepaid_package",
    {
      title: "Top up klippekort",
      description:
        "Add hours to an existing klippekort at its current rate. It does not create an invoice for the hours. Confirm with the user first, and always reuse the idempotencyKey when you retry, so the hours are only added once.",
      inputSchema: z.object({
        id: z.string().describe("Klippekort id (UUID)"),
        hours: z.number().min(0.01),
        idempotencyKey: requiredIdempotencyKey,
      }),
      // Safe to repeat, because the key is required
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ id, hours, idempotencyKey }, extra) => {
      const caller = callerFrom(extra);
      // Also checks the member's access to the client, which topUp does not
      await caller.prepaid.getById({ id });
      return json(
        await once(
          extra,
          "mcp.top_up_klippekort",
          idempotencyKey,
          async () =>
            compactPackage(
              await caller.prepaid.topUp({ packageId: id, hours }),
            ),
          async (packageId) => {
            assertSameTarget(packageId, id);
            return compactPackage(await caller.prepaid.getById({ id }));
          },
        ),
      );
    },
  );
}
