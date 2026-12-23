import { z } from "zod";
import { compactTimeEntry, readResult } from "@/lib/api/mcp-format";
import { OUTPUT_SCHEMAS } from "@/lib/api/mcp-output-schemas";
import {
  json,
  READ_ONLY,
  WRITE,
  WRITE_IDEMPOTENT,
} from "@/lib/api/mcp-tool-helpers";
import type { CallerFrom, McpServer } from "@/lib/api/mcp-types";
import {
  pauseTimer,
  resumeTimer,
  startTimer,
  stopAndSaveTimer,
  switchTimer,
  timerStatus,
} from "@/lib/timer/api-timer";

export function registerTimerTools(server: McpServer, callerFrom: CallerFrom) {
  server.registerTool(
    "timer_status",
    {
      title: "Timer status",
      description:
        "The user's own timer: whether it is running or paused, the hours tracked so far, and its client, project and description.",
      inputSchema: z.object({}),
      outputSchema: OUTPUT_SCHEMAS.timer_status,
      annotations: READ_ONLY,
    },
    async (_args, extra) =>
      readResult(await timerStatus(callerFrom(extra)), { compact: true }),
  );

  server.registerTool(
    "start_timer",
    {
      title: "Start timer",
      description:
        "Start the user's timer for a client or project. Refuses, and returns the current timer, when one is already running or paused.",
      inputSchema: z.object({
        clientId: z.string().optional(),
        projectId: z.string().optional(),
        description: z.string().optional(),
      }),
      annotations: WRITE,
    },
    async (args, extra) => json(await startTimer(callerFrom(extra), args)),
  );

  server.registerTool(
    "stop_timer",
    {
      title: "Stop timer and save",
      description:
        "Stop the user's timer and save the tracked time as a time entry. A klippekort is drawn from as when stopping in the app. A description replaces the timer's own.",
      inputSchema: z.object({ description: z.string().optional() }),
      annotations: WRITE,
    },
    async (args, extra) => {
      const entry = await stopAndSaveTimer(callerFrom(extra), args);
      return json(compactTimeEntry(entry));
    },
  );

  server.registerTool(
    "pause_timer",
    {
      title: "Pause timer",
      description:
        "Pause the user's running timer and keep its time. Nothing is saved as a time entry; use stop_timer for that. A paused timer stays paused.",
      inputSchema: z.object({}),
      annotations: WRITE_IDEMPOTENT,
    },
    async (_args, extra) => json(await pauseTimer(callerFrom(extra))),
  );

  server.registerTool(
    "resume_timer",
    {
      title: "Resume timer",
      description:
        "Continue the user's paused timer from the time it already has. A running timer keeps running.",
      inputSchema: z.object({}),
      annotations: WRITE_IDEMPOTENT,
    },
    async (_args, extra) => json(await resumeTimer(callerFrom(extra))),
  );

  server.registerTool(
    "switch_timer",
    {
      title: "Switch timer",
      description:
        "Save the current timer as a time entry and start a new timer for another client or project, in one step. Needs a running or paused timer with at least a minute on it; otherwise use start_timer.",
      inputSchema: z.object({
        clientId: z.string().optional(),
        projectId: z.string().optional(),
        description: z
          .string()
          .optional()
          .describe("Description of the new timer"),
      }),
      annotations: WRITE,
    },
    async (args, extra) => {
      const { saved, ...rest } = await switchTimer(callerFrom(extra), args);
      return json({ saved: compactTimeEntry(saved), ...rest });
    },
  );
}
