/**
 * How MCP tools present data and errors to an agent.
 */
import { TRPCError } from "@trpc/server";
import { missingPriceLinesOf } from "@/lib/trpc/app-code";

interface Issue {
  path: PropertyKey[];
  message: string;
  code?: string;
  format?: string;
}

function issuesOf(error: unknown): Issue[] | null {
  const issues = (error as { issues?: unknown } | null)?.issues;
  return Array.isArray(issues) ? (issues as Issue[]) : null;
}

/** "field: problem" per failing field. Never the validator's patterns. */
function issueText(issue: Issue): string {
  const problem =
    issue.code === "invalid_format" && issue.format
      ? `not a valid ${issue.format === "regex" ? "value" : issue.format}`
      : issue.message;
  const field = issue.path.map(String).join(".");
  return field ? `${field}: ${problem}` : problem;
}

/** One readable line for anything a procedure or validator threw */
export function errorText(error: unknown): string {
  const issues =
    issuesOf(error) ??
    (error instanceof TRPCError ? issuesOf(error.cause) : null);
  if (issues?.length) return issues.map(issueText).join("; ");
  const missing = missingPriceLinesOf(error);
  if (missing && error instanceof TRPCError) {
    return `INVOICE_PRICE_MISSING: ${error.message} Ask the user for the prices, then use set_missing_prices. Lines: ${JSON.stringify(missing)}`;
  }
  if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
    return error.message;
  }
  return "Unexpected error. Try again, and report it if it keeps happening.";
}

// --- Compact rows ---

export const INTERNAL_TIME_NOTE =
  "Saved as internal time: it has no client or project, so it is never invoiced.";

type Named = { name: string } | null | undefined;

export function compactClient(c: {
  id: string;
  name: string;
  company: string | null;
  defaultHourlyRate: string | null;
  isArchived: boolean | null;
}) {
  return {
    id: c.id,
    name: c.name,
    company: c.company,
    defaultHourlyRate: c.defaultHourlyRate,
    isArchived: c.isArchived,
  };
}

export function compactTimeEntry(e: {
  id: string;
  date: Date;
  hours: string | null;
  description: string | null;
  clientId: string | null;
  projectId: string | null;
  client?: Named;
  project?: (Named & { client?: Named }) | null;
  billableRate: string | null;
  isBillable: boolean | null;
  isBilled: boolean | null;
  isPrepaid: boolean | null;
}) {
  return {
    id: e.id,
    date: e.date.toISOString().slice(0, 10),
    hours: e.hours,
    description: e.description,
    clientId: e.clientId,
    clientName: e.client?.name ?? e.project?.client?.name ?? null,
    projectId: e.projectId,
    projectName: e.project?.name ?? null,
    rate: e.billableRate,
    billable: e.isBillable,
    billed: e.isBilled,
    ...(e.isPrepaid ? { klippekort: true } : {}),
  };
}

export function compactInvoice(i: {
  id: string;
  invoiceNumber: string;
  status: string | null;
  amount: string | null;
  clientId: string;
  client?: Named;
  issueDate: Date | null;
  dueDate: Date | null;
  paidDate: Date | null;
}) {
  const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
  return {
    id: i.id,
    invoiceNumber: i.invoiceNumber,
    status: i.status,
    amount: i.amount,
    clientId: i.clientId,
    clientName: i.client?.name ?? null,
    issueDate: day(i.issueDate),
    dueDate: day(i.dueDate),
    paidDate: day(i.paidDate),
  };
}

// --- Results with an output schema ---

/**
 * A read tool's answer: JSON text as before, plus the same data as
 * `structuredContent` (always an object, so a list is wrapped under `key`).
 */
export function readResult(
  data: unknown,
  options: { key?: string; hint?: string | null; compact?: boolean } = {},
) {
  const { key, hint, compact } = options;
  const json = JSON.stringify(data, null, compact ? undefined : 2);
  const content = [{ type: "text" as const, text: json }];
  if (hint) content.push({ type: "text" as const, text: hint });
  const plain: unknown = JSON.parse(json);
  return {
    content,
    structuredContent: {
      ...(key ? { [key]: plain } : (plain as Record<string, unknown>)),
      ...(hint ? { note: hint } : {}),
    },
  };
}
