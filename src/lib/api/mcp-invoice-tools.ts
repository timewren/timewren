/** MCP tools for single invoices, their lines and period reports */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { compactInvoice, readResult } from "@/lib/api/mcp-format";
import { OUTPUT_SCHEMAS } from "@/lib/api/mcp-output-schemas";
import {
  assertSameTarget,
  DESTRUCTIVE,
  isoDate,
  json,
  once,
  optionalIdempotencyKey,
  READ_ONLY,
  WRITE,
} from "@/lib/api/mcp-tool-helpers";
import type { CallerFrom, McpServer } from "@/lib/api/mcp-types";
import { periodReportConfig } from "@/lib/api/report-config";
import { roundMoney, sumMoney } from "@/lib/format";
import { copenhagenToday } from "@/lib/time/copenhagen";

/** Keeps an export within what an assistant can read in one answer */
const MAX_CSV_CHARS = 100_000;

type Caller = ReturnType<CallerFrom>;

/**
 * Lines are stored with two decimals. Refuse more instead of rounding, which
 * would change the amount or print a line that does not add up.
 */
const twoDecimals = (value: number) => Number(value.toFixed(2)) === value;
const TOO_PRECISE =
  "at most 2 decimals. Use other figures that give the agreed amount, for example quantity 1 and the whole amount as unitPrice";

const lineInput = z.object({
  description: z.string().min(1),
  quantity: z
    .number()
    .positive()
    .refine(twoDecimals, TOO_PRECISE)
    .describe("E.g. hours or pieces, at most 2 decimals"),
  unitPrice: z
    .number()
    .refine(twoDecimals, TOO_PRECISE)
    .describe("Price per unit, excluding VAT, at most 2 decimals"),
});

function lineValues(line: z.infer<typeof lineInput>) {
  return {
    description: line.description,
    quantity: line.quantity.toFixed(2),
    unitPrice: line.unitPrice.toFixed(2),
    amount: roundMoney(line.quantity * line.unitPrice).toFixed(2),
  };
}

/** The invoice with its lines. Checks the member's access to the client. */
async function invoiceWithLines(caller: Caller, id: string) {
  const invoice = await caller.invoices.getById({ id });
  const lines = await caller.invoices.getLines({ invoiceId: id });
  return {
    ...compactInvoice(invoice),
    hoursWithoutRate: invoice.hoursWithoutRate,
    missingPriceLines: invoice.missingPriceLines,
    notes: invoice.notes,
    lines: lines.map((l) => ({
      id: l.id,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      amount: l.amount,
    })),
  };
}

const period = {
  from: isoDate.describe("First day, YYYY-MM-DD"),
  to: isoDate.describe("Last day, YYYY-MM-DD"),
  clientId: z.string().optional(),
  projectId: z.string().optional(),
};

function assertPeriod({ from, to }: { from: string; to: string }) {
  if (from > to) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "from: must be the same day as to, or earlier",
    });
  }
}

export function registerInvoiceTools(
  server: McpServer,
  callerFrom: CallerFrom,
) {
  server.registerTool(
    "get_invoice",
    {
      title: "Get invoice",
      description:
        "One invoice with its lines, status, amount excluding VAT, and due and paid dates. hoursWithoutRate is the hours that count as 0 because no hourly rate was found. missingPriceLines are the lines that need a price before it can be sent.",
      inputSchema: z.object({ id: z.string().describe("Invoice id (UUID)") }),
      outputSchema: OUTPUT_SCHEMAS.get_invoice,
      annotations: READ_ONLY,
    },
    async ({ id }, extra) =>
      readResult(await invoiceWithLines(callerFrom(extra), id), {
        compact: true,
      }),
  );

  server.registerTool(
    "create_invoice",
    {
      title: "Create draft invoice",
      description:
        "Create a draft invoice with your own lines, for example a fixed price or a klippekort sale. For tracked time use invoice_from_time_entries instead, which marks the entries as billed. The draft is not sent. Prices exclude VAT.",
      inputSchema: z.object({
        clientId: z.string().describe("Client id (UUID)"),
        lines: z.array(lineInput).min(1).max(50),
        issueDate: isoDate.optional().describe("Default today"),
        dueDate: isoDate
          .optional()
          .describe("Default: the client's payment terms"),
        notes: z.string().optional(),
        idempotencyKey: optionalIdempotencyKey,
      }),
      annotations: WRITE,
    },
    async (
      { clientId, lines, issueDate, dueDate, notes, idempotencyKey },
      extra,
    ) => {
      const caller = callerFrom(extra);
      // invoices.create does not check a member's access to the client
      await caller.clients.getById({ id: clientId });
      const values = lines.map(lineValues);
      return json(
        await once(
          extra,
          "mcp.create_invoice",
          idempotencyKey,
          async () => {
            const invoice = await caller.invoices.create({
              clientId,
              amount: sumMoney(values.map((l) => l.amount)).toFixed(2),
              status: "draft",
              issueDate: issueDate ?? copenhagenToday(),
              dueDate,
              notes,
            });
            try {
              await caller.invoices.saveLines({
                invoiceId: invoice.id,
                lines: values.map((l, sortOrder) => ({ ...l, sortOrder })),
              });
            } catch (error) {
              // Never leave a draft without its lines behind
              await caller.invoices.delete({ id: invoice.id });
              throw error;
            }
            return invoiceWithLines(caller, invoice.id);
          },
          (id) => invoiceWithLines(caller, id),
        ),
      );
    },
  );

  server.registerTool(
    "add_invoice_line",
    {
      title: "Add invoice line",
      description:
        "Add a line to a draft invoice, for example an expense or a discount (negative unitPrice). The total follows the lines, but the due date (dueDate in the answer) does not change. Prices exclude VAT.",
      inputSchema: lineInput.extend({
        invoiceId: z.string().describe("Invoice id (UUID)"),
        idempotencyKey: optionalIdempotencyKey,
      }),
      annotations: WRITE,
    },
    async ({ invoiceId, idempotencyKey, ...line }, extra) => {
      const caller = callerFrom(extra);
      const invoice = await invoiceWithLines(caller, invoiceId);
      const add = async () => {
        // The total is recalculated from the lines, so an amount entered without
        // lines would silently be replaced by this one line.
        if (invoice.lines.length === 0 && Number(invoice.amount) > 0) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This invoice has an amount but no lines, so a line would replace the amount. Edit it in the app.",
          });
        }
        await caller.invoices.createLine({
          invoiceId,
          ...lineValues(line),
          sortOrder: invoice.lines.length,
        });
        return invoiceWithLines(caller, invoiceId);
      };
      return json(
        await once(extra, "mcp.add_invoice_line", idempotencyKey, add, (id) => {
          assertSameTarget(id, invoiceId);
          return invoiceWithLines(caller, id);
        }),
      );
    },
  );

  server.registerTool(
    "remove_invoice_line",
    {
      title: "Remove invoice line",
      description:
        "Remove a line from a draft invoice. A time entry behind the line can be invoiced again. The due date (dueDate in the answer) does not change. Get the line id from get_invoice, and confirm with the user first.",
      inputSchema: z.object({
        invoiceId: z.string().describe("Invoice id (UUID)"),
        lineId: z.string().describe("Line id (UUID)"),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ invoiceId, lineId }, extra) => {
      const caller = callerFrom(extra);
      const invoice = await invoiceWithLines(caller, invoiceId);
      if (!invoice.lines.some((l) => l.id === lineId)) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "lineId: the invoice has no such line",
        });
      }
      await caller.invoices.deleteLine({ id: lineId });
      return json(await invoiceWithLines(caller, invoiceId));
    },
  );

  server.registerTool(
    "set_missing_prices",
    {
      title: "Set missing prices",
      description:
        "An invoice with a line without a price is not sent (INVOICE_PRICE_MISSING; get_invoice lists the lines in missingPriceLines). Give each line an hourly price excluding VAT, or confirmZero: true when the time is free. Ask the user for every price, and never choose 0 yourself. A price can only be set on a draft.",
      inputSchema: z.object({
        invoiceId: z.string().describe("Invoice id (UUID)"),
        lines: z
          .array(
            z.object({
              lineId: z.string().optional().describe("Line id (UUID)"),
              timeEntryId: z
                .string()
                .optional()
                .describe("Time entry id, when the line has no lineId"),
              unitPrice: z
                .number()
                .positive()
                .refine(twoDecimals, "at most 2 decimals")
                .optional(),
              confirmZero: z.literal(true).optional(),
            }),
          )
          .min(1),
      }),
      annotations: WRITE,
    },
    async ({ invoiceId, lines }, extra) => {
      const caller = callerFrom(extra);
      await caller.invoices.setMissingPrices({
        id: invoiceId,
        lines: lines.map((line) => ({
          ...line,
          unitPrice: line.unitPrice?.toFixed(2),
        })),
      });
      return json(await invoiceWithLines(caller, invoiceId));
    },
  );

  server.registerTool(
    "mark_invoice_paid",
    {
      title: "Mark invoice as paid",
      description:
        "Register that a sent or overdue invoice has been paid. This is final: a paid invoice cannot be changed back. Confirm invoice and date with the user first.",
      inputSchema: z.object({
        id: z.string().describe("Invoice id (UUID)"),
        paidDate: isoDate.optional().describe("Default today"),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ id, paidDate }, extra) => {
      const caller = callerFrom(extra);
      // Also checks the member's access to the client, which update does not
      await caller.invoices.getById({ id });
      await caller.invoices.update({ id, status: "paid", paidDate });
      return json(await invoiceWithLines(caller, id));
    },
  );

  server.registerTool(
    "period_report",
    {
      title: "Period report",
      description:
        "Hours and revenue for a period, in total and per client or project. Use it for 'how much did I work in November' or 'which client brought in the most'. For one week per day use week_timesheet.",
      inputSchema: z.object({
        ...period,
        groupBy: z.enum(["client", "project"]).optional(),
      }),
      outputSchema: OUTPUT_SCHEMAS.period_report,
      annotations: READ_ONLY,
    },
    async ({ groupBy = "client", ...input }, extra) => {
      assertPeriod(input);
      const { aggregates, period: range } = await callerFrom(
        extra,
      ).reports.getReportData({
        config: periodReportConfig({ ...input, grouping: groupBy }),
      });
      const s = aggregates.summary;
      return readResult(
        {
          from: range.start,
          to: range.end,
          totalHours: s.totalHours.toFixed(2),
          totalRevenue: s.totalRevenue.toFixed(2),
          billedHours: s.billedHours.toFixed(2),
          unbilledHours: s.unbilledHours.toFixed(2),
          unbilledRevenue: s.unbilledRevenue.toFixed(2),
          entryCount: s.entriesCount,
          groupBy,
          groups: aggregates.groups.map((g) => ({
            id: g.key,
            name: g.label,
            hours: g.hours.toFixed(2),
            revenue: g.revenue.toFixed(2),
          })),
        },
        { compact: true },
      );
    },
  );

  server.registerTool(
    "export_time_report",
    {
      title: "Export time report (CSV)",
      description:
        "The time entries of a period as CSV text, for a spreadsheet or a file. For totals use period_report, which is much shorter.",
      inputSchema: z.object({ ...period }),
      outputSchema: OUTPUT_SCHEMAS.export_time_report,
      annotations: READ_ONLY,
    },
    async (input, extra) => {
      assertPeriod(input);
      const result = await callerFrom(extra).reports.exportReport({
        config: {
          ...periodReportConfig({ ...input, grouping: "none" }),
          sortDir: "asc",
          columns: [
            "date",
            "client",
            "project",
            "description",
            "hours",
            "value",
          ],
        },
        format: "csv",
      });
      const csv = result.format === "csv" ? result.data : "";
      if (csv.length > MAX_CSV_CHARS) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "The export is too large for a chat. Choose a shorter period or one client, or export it under Reports in the app.",
        });
      }
      return {
        content: [{ type: "text" as const, text: csv }],
        structuredContent: { csv },
      };
    },
  );
}
