/** MCP tools for tasks and projects */
import { z } from "zod";
import { moreResultsHint } from "@/lib/api/list-query";
import { readResult } from "@/lib/api/mcp-format";
import { OUTPUT_SCHEMAS } from "@/lib/api/mcp-output-schemas";
import {
  DESTRUCTIVE,
  day,
  isoDate,
  json,
  once,
  optionalIdempotencyKey,
  READ_ONLY,
  WRITE,
  WRITE_IDEMPOTENT,
} from "@/lib/api/mcp-tool-helpers";
import type { CallerFrom, McpServer } from "@/lib/api/mcp-types";
import { mergeProjectPatch } from "@/lib/api/resource-patch";
import { deleteTaskFromApi } from "@/lib/api/task-delete";

const TASK_STATUSES = ["backlog", "todo", "in_progress", "done"] as const;
const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
const PROJECT_STATUSES = [
  "active",
  "completed",
  "on_hold",
  "archived",
] as const;

function compactTask(t: {
  id: string;
  title: string;
  status: string | null;
  priority: string | null;
  deadline: Date | null;
  clientId: string | null;
  projectId: string | null;
  estimatedMinutes: number | null;
  client?: { name: string } | null;
  project?: { name: string } | null;
  trackedMinutes?: number;
}) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    deadline: day(t.deadline),
    clientId: t.clientId,
    clientName: t.client?.name ?? null,
    projectId: t.projectId,
    projectName: t.project?.name ?? null,
    estimatedMinutes: t.estimatedMinutes,
    ...(t.trackedMinutes === undefined
      ? {}
      : { trackedMinutes: t.trackedMinutes }),
  };
}

function compactProject(p: {
  id: string;
  name: string;
  clientId: string | null;
  status: string | null;
  hourlyRate: string | null;
  fixedPrice: string | null;
  budgetHours: string | null;
  paymentTermsDays: number | null;
  invoiceNote: string | null;
}) {
  return {
    id: p.id,
    name: p.name,
    clientId: p.clientId,
    status: p.status,
    hourlyRate: p.hourlyRate,
    fixedPrice: p.fixedPrice,
    budgetHours: p.budgetHours,
    paymentTermsDays: p.paymentTermsDays,
    invoiceNote: p.invoiceNote,
  };
}

const definedOnly = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );

const deadlineDate = (value: string | null | undefined) =>
  value ? new Date(value) : value === null ? null : undefined;

export function registerTaskTools(server: McpServer, callerFrom: CallerFrom) {
  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description:
        "List tasks (to-dos), newest first, with status, priority, deadline and tracked time. Filter by client, project, status or priority.",
      inputSchema: z.object({
        clientId: z.string().optional(),
        projectId: z.string().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.enum(PRIORITIES).optional(),
        search: z.string().optional().describe("Words in the title"),
        page: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      outputSchema: OUTPUT_SCHEMAS.list_tasks,
      annotations: READ_ONLY,
    },
    async ({ page = 1, limit = 50, ...filters }, extra) => {
      const { rows, total } = await callerFrom(extra).tasks.list({
        ...filters,
        omitNotes: true,
        restPage: { page, limit, sort: "createdAt", order: "desc" },
      });
      return readResult(rows.map(compactTask), {
        key: "tasks",
        compact: true,
        hint: moreResultsHint("tasks", page, limit, rows.length, total ?? 0),
      });
    },
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description:
        "Create a task (to-do), optionally for a client or project. This does not log time; use create_time_entry for that.",
      inputSchema: z.object({
        title: z.string().min(1).max(255),
        description: z.string().optional(),
        clientId: z.string().optional(),
        projectId: z.string().optional(),
        status: z.enum(TASK_STATUSES).optional().describe("Default backlog"),
        priority: z.enum(PRIORITIES).optional().describe("Default medium"),
        deadline: isoDate.optional(),
        estimatedMinutes: z.number().int().positive().optional(),
        idempotencyKey: optionalIdempotencyKey,
      }),
      annotations: WRITE,
    },
    async ({ idempotencyKey, deadline, ...task }, extra) => {
      const caller = callerFrom(extra);
      return json(
        await once(
          extra,
          "mcp.create_task",
          idempotencyKey,
          async () =>
            compactTask(
              await caller.tasks.create({
                ...task,
                deadline: deadlineDate(deadline),
              }),
            ),
          async (id) => compactTask(await caller.tasks.getById({ id })),
        ),
      );
    },
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Change a task: title, status, priority, deadline, client or project. Only the fields you send change; null removes the deadline, client or project.",
      inputSchema: z.object({
        id: z.string().describe("Task id (UUID)"),
        title: z.string().min(1).max(255).optional(),
        description: z.string().nullable().optional(),
        clientId: z.string().nullable().optional(),
        projectId: z.string().nullable().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.enum(PRIORITIES).optional(),
        deadline: isoDate.nullable().optional(),
        estimatedMinutes: z.number().int().positive().nullable().optional(),
      }),
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ id, deadline, ...changes }, extra) =>
      json(
        compactTask(
          await callerFrom(extra).tasks.update({
            id,
            ...definedOnly({ ...changes, deadline: deadlineDate(deadline) }),
          }),
        ),
      ),
  );

  server.registerTool(
    "complete_task",
    {
      title: "Complete task",
      description:
        "Mark a task as done. A task that is already done is left as it is.",
      inputSchema: z.object({ id: z.string().describe("Task id (UUID)") }),
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ id }, extra) => {
      const caller = callerFrom(extra);
      const task = await caller.tasks.getById({ id });
      return json(
        compactTask(
          task.status === "done" ? task : await caller.tasks.markDone({ id }),
        ),
      );
    },
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete task",
      description:
        "Delete a task for good, with its subtasks, comments and attachments. This cannot be undone. Refused unless confirm is true: ask the user first, and only pass confirm: true when they have said yes to deleting this task. Use complete_task for a task that is done.",
      inputSchema: z.object({
        id: z.string().describe("Task id (UUID)"),
        confirm: z
          .boolean()
          .optional()
          .describe("Must be true. Only after the user has confirmed"),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ id, confirm = false }, extra) => {
      await deleteTaskFromApi({ caller: callerFrom(extra), id, confirm });
      return json({ id, deleted: true });
    },
  );

  const projectFields = {
    description: z.string().optional(),
    hourlyRate: z
      .string()
      .optional()
      .describe('Decimal as string, e.g. "850". Overrides the client\'s rate'),
    fixedPrice: z.string().optional().describe("Decimal as string"),
    budgetHours: z.string().optional().describe("Total hours, as string"),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    paymentTermsDays: z
      .number()
      .int()
      .min(0)
      .max(365)
      .nullable()
      .optional()
      .describe(
        "Days until due when every entry on an invoice is from this project. null = the terms of the client",
      ),
    invoiceNote: z
      .string()
      .max(2000)
      .nullable()
      .optional()
      .describe(
        "Invoice notes used when every entry is from this project and no notes are given. null clears it",
      ),
  };

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description:
        "Create a project for a client. Look the client up with find first. Without hourlyRate the client's rate applies.",
      inputSchema: z.object({
        name: z.string().min(2).max(255),
        clientId: z.string().describe("Client id (UUID)"),
        ...projectFields,
        idempotencyKey: optionalIdempotencyKey,
      }),
      annotations: WRITE,
    },
    async ({ idempotencyKey, ...project }, extra) => {
      const caller = callerFrom(extra);
      // projects.create does not check a member's access to the client
      await caller.clients.getById({ id: project.clientId });
      return json(
        await once(
          extra,
          "mcp.create_project",
          idempotencyKey,
          async () => compactProject(await caller.projects.create(project)),
          async (id) => compactProject(await caller.projects.getById({ id })),
        ),
      );
    },
  );

  server.registerTool(
    "update_project",
    {
      title: "Update project",
      description:
        "Change a project's name, rate, budget, dates, invoice terms and text or status (archived hides it). Only the fields you send change. A new rate applies to new time entries, not to existing ones.",
      inputSchema: z.object({
        id: z.string().describe("Project id (UUID)"),
        name: z.string().min(2).max(255).optional(),
        status: z.enum(PROJECT_STATUSES).optional(),
        ...projectFields,
      }),
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ id, ...changes }, extra) => {
      const caller = callerFrom(extra);
      // projects.update replaces every field, so merge with the stored ones
      const existing = await caller.projects.getById({ id });
      const data = mergeProjectPatch(existing, definedOnly(changes));
      return json(
        compactProject(
          await caller.projects.update({
            id,
            data: data as Parameters<typeof caller.projects.update>[0]["data"],
          }),
        ),
      );
    },
  );
}
