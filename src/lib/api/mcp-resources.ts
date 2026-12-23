/**
 * MCP resources (context a user can attach to a chat) and prompts (ready-made
 * requests). Resources read through the same procedures and scopes as the tools.
 */
import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  buildWeekTimesheet,
  type WeekEntryInput,
  weekInstantBounds,
  weekRange,
} from "@/lib/api/mcp-apps/week-timesheet";
import { compactClient } from "@/lib/api/mcp-format";
import type { CallerFrom, McpServer, ToolContext } from "@/lib/api/mcp-types";
import { hasScope, type Resource } from "@/lib/api/scopes";
import { copenhagenToday } from "@/lib/time/copenhagen";
import { timerStatus } from "@/lib/timer/api-timer";

const JSON_TYPE = "application/json";

export const RESOURCE_URIS = {
  today: "timetrack://overview/today",
  week: "timetrack://overview/week",
  client: "timetrack://clients/{id}",
} as const;

const can = (ctx: ToolContext, resource: Resource) =>
  hasScope(ctx.http?.authInfo?.scopes ?? [], resource, "read");

function requireRead(ctx: ToolContext, resource: Resource) {
  if (can(ctx, resource)) return;
  throw new ProtocolError(
    ProtocolErrorCode.InvalidRequest,
    `Forbidden: missing required scope ${resource}:read.`,
  );
}

const jsonContents = (uri: URL, data: unknown) => ({
  contents: [
    { uri: uri.href, mimeType: JSON_TYPE, text: JSON.stringify(data) },
  ],
});

async function ownWeek(caller: ReturnType<CallerFrom>) {
  const { weekStart, weekEnd } = weekRange(undefined);
  const bounds = weekInstantBounds(weekStart, weekEnd);
  const result = await caller.time.list({
    startDate: bounds.startDate,
    endBefore: bounds.endBefore,
    onlyOwn: true,
    limit: 1000,
    sortBy: "date",
    sortOrder: "asc",
  });
  return buildWeekTimesheet(
    result.entries as unknown as WeekEntryInput[],
    weekStart,
    result.hasMore,
  );
}

export function registerResources(
  server: McpServer,
  callerFrom: CallerFrom,
  danish: boolean,
) {
  server.registerResource(
    "today",
    RESOURCE_URIS.today,
    {
      title: danish ? "Dagens overblik" : "Today",
      description: danish
        ? "Dagens tidsposter og timeren."
        : "Today's time entries and the timer.",
      mimeType: JSON_TYPE,
    },
    async (uri, ctx) => {
      requireRead(ctx, "time");
      const caller = callerFrom(ctx);
      const [week, timer] = await Promise.all([
        ownWeek(caller),
        timerStatus(caller),
      ]);
      const today = copenhagenToday();
      return jsonContents(uri, {
        ...week.days.find((d) => d.date === today),
        date: today,
        timer,
      });
    },
  );

  server.registerResource(
    "week",
    RESOURCE_URIS.week,
    {
      title: danish ? "Ugens overblik" : "This week",
      description: danish
        ? "Ugens tidsposter dag for dag."
        : "This week's time entries per day.",
      mimeType: JSON_TYPE,
    },
    async (uri, ctx) => {
      requireRead(ctx, "time");
      return jsonContents(uri, await ownWeek(callerFrom(ctx)));
    },
  );

  server.registerResource(
    "client",
    new ResourceTemplate(RESOURCE_URIS.client, { list: undefined }),
    {
      title: danish ? "Kunde" : "Client",
      description: danish
        ? "En kunde med projekter, klippekort og ufaktureret tid."
        : "A client with projects, klippekort and unbilled time.",
      mimeType: JSON_TYPE,
    },
    async (uri, variables, ctx) => {
      requireRead(ctx, "clients");
      const id = String(variables.id);
      const caller = callerFrom(ctx);
      const client = await caller.clients.getById({ id });
      // The rest only as far as the connection's own scopes go
      const [projects, packages, unbilled] = await Promise.all([
        can(ctx, "projects")
          ? caller.projects.getByClient({ clientId: id })
          : [],
        can(ctx, "prepaid")
          ? caller.prepaid.list({ clientId: id, activeOnly: true })
          : [],
        can(ctx, "reports") ? caller.time.unbilledByClient() : [],
      ]);
      const open = unbilled.find((g) => g.clientId === id);
      return jsonContents(uri, {
        ...compactClient(client),
        ...(can(ctx, "projects") && {
          projects: projects.map((p) => ({
            id: p.id,
            name: p.name,
            status: p.status,
          })),
        }),
        ...(can(ctx, "prepaid") && {
          klippekort: packages.map((p) => ({
            id: p.id,
            name: p.name,
            totalHours: p.totalHours,
            remainingHours: p.remainingHours,
            expiryDate: p.expiryDate?.toISOString().slice(0, 10) ?? null,
          })),
        }),
        ...(can(ctx, "reports") && {
          unbilled: {
            hours: (open?.hours ?? 0).toFixed(2),
            amount: (open?.value ?? 0).toFixed(2),
          },
        }),
      });
    },
  );
}

const userMessage = (text: string) => ({
  messages: [
    { role: "user" as const, content: { type: "text" as const, text } },
  ],
});

export function registerPrompts(server: McpServer, danish: boolean) {
  server.registerPrompt(
    "weekly_timesheet",
    {
      title: danish ? "Lav ugens timeseddel" : "Prepare my weekly timesheet",
      description: danish
        ? "Gennemgå ugen dag for dag, og find huller."
        : "Go through the week day by day and find gaps.",
      argsSchema: z.object({
        week: z
          .string()
          .optional()
          .describe(
            danish
              ? "En dato i ugen, ÅÅÅÅ-MM-DD (udelad for denne uge)"
              : "Any date in the week, YYYY-MM-DD (leave out for this week)",
          ),
      }),
    },
    ({ week }) =>
      userMessage(
        danish
          ? `Lav min timeseddel for ${week ? `ugen med ${week}` : "denne uge"}. Hent ugen med week_timesheet. Vis timer pr. dag og pr. kunde, og peg på hverdage uden tid og poster uden kunde eller beskrivelse. Spørg mig, hvad der mangler. Vis mig de nye poster samlet, før du opretter dem med create_time_entries.`
          : `Prepare my timesheet for ${week ? `the week of ${week}` : "this week"}. Get it with week_timesheet. Show hours per day and per client, and point out weekdays without time and entries without a client or description. Ask me what is missing. Show me the new entries together before you create them with create_time_entries.`,
      ),
  );

  server.registerPrompt(
    "unbilled_review",
    {
      title: danish
        ? "Hvad mangler at blive faktureret?"
        : "What has not been invoiced yet?",
      description: danish
        ? "Ufaktureret tid pr. kunde og forslag til fakturaer."
        : "Unbilled time per client and suggested invoices.",
    },
    () =>
      userMessage(
        danish
          ? "Hvad mangler jeg at fakturere? Brug unbilled_summary, og vis timer og beløb pr. kunde med det største beløb først. Vis linjerne med preview_invoice for den kunde, jeg vælger. Opret først en kladde, når jeg har sagt ja, og send aldrig en faktura uden at spørge."
          : "What have I not invoiced yet? Use unbilled_summary and show hours and amount per client, largest amount first. Show the lines with preview_invoice for the client I pick. Only create a draft once I have agreed, and never send an invoice without asking.",
      ),
  );

  server.registerPrompt(
    "clean_up_today",
    {
      title: danish ? "Ryd op i dagens tid" : "Clean up today's time",
      description: danish
        ? "Find dubletter, huller og manglende oplysninger i dag."
        : "Find duplicates, gaps and missing details today.",
    },
    () =>
      userMessage(
        danish
          ? "Ryd op i min tid for i dag. Find dags dato med whoami, og hent dagens poster med list_time_entries og timeren med timer_status. Find dubletter, overlap, huller og poster uden kunde eller beskrivelse. Foreslå rettelserne samlet, og ret eller slet først noget, når jeg har sagt ja."
          : "Clean up my time for today. Get today's date with whoami, today's entries with list_time_entries and the timer with timer_status. Find duplicates, overlaps, gaps and entries without a client or description. Suggest the corrections together, and only change or delete anything once I have agreed.",
      ),
  );
}
