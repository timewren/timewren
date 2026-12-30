/**
 * Start, read and stop-and-save for the public API and MCP. Goes through the
 * same procedures as the clients: the start cannot replace another timer, and a
 * stop uses the claim, save, confirm protocol (docs/architecture/timer-sessions.md).
 */
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { resolveAutoPrepaidPackageId } from "@/lib/api/prepaid-auto";
import { toCopenhagenDateStr } from "@/lib/time/copenhagen";
import type { appRouter } from "@/lib/trpc/routers/index";
import { stoppedTimerStart } from "./entry-span";

type Caller = ReturnType<typeof appRouter.createCaller>;
type State = Awaited<ReturnType<Caller["timerSync"]["getStateWithVersion"]>>;

/** Used when a timer without a description is saved */
const FALLBACK_DESCRIPTION = "Timer";

function trackedSeconds(state: State, now: number): number {
  if (state.isRunning && state.startTime) {
    const segment = Math.floor((now - Date.parse(state.startTime)) / 1000);
    return (state.baseSeconds || 0) + Math.max(0, segment);
  }
  return Math.max(state.elapsedSeconds || 0, state.baseSeconds || 0);
}

const toHours = (seconds: number) => Math.round(seconds / 36) / 100;

export async function timerStatus(caller: Caller) {
  const state = await caller.timerSync.getStateWithVersion();
  const seconds = trackedSeconds(state, Date.now());
  return {
    running: state.isRunning,
    paused: !state.isRunning && seconds > 0,
    elapsedHours: toHours(seconds),
    startedAt: state.startTime,
    clientId: state.clientId,
    clientName: state.client?.name ?? null,
    projectId: state.projectId,
    projectName: state.project?.name ?? null,
    description: state.description,
  };
}

export async function startTimer(
  caller: Caller,
  input: { clientId?: string; projectId?: string; description?: string },
) {
  const current = await timerStatus(caller);
  if (current.running || current.paused) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `A timer is already ${current.running ? "running" : "paused"}; stop it first. Current timer: ${JSON.stringify(current)}`,
    });
  }
  let { clientId } = input;
  if (input.projectId) {
    const project = await caller.projects.getById({ id: input.projectId });
    clientId ??= project.clientId ?? undefined;
  }
  // Refuses a client the user may not see, before any time is tracked on it
  if (clientId) await caller.clients.getById({ id: clientId });

  const now = Date.now();
  const result = await caller.timerSync.sync({
    isRunning: true,
    startTime: now,
    sessionStartTime: now,
    elapsedSeconds: 0,
    baseSeconds: 0,
    clientId: clientId ?? null,
    projectId: input.projectId ?? null,
    taskId: null,
    description: input.description ?? "",
    source: "web",
    isFreshStart: true,
    // Makes the write land only when no timer is running or being stopped
    clientOpId: randomUUID(),
  });
  if (!result.success) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The timer changed while starting. Check the timer status and try again.",
    });
  }
  return timerStatus(caller);
}

export async function stopAndSaveTimer(
  caller: Caller,
  input: { description?: string } = {},
) {
  const state = await caller.timerSync.getStateWithVersion();
  const now = new Date();
  const seconds = trackedSeconds(state, now.getTime());
  if (!state.isRunning && seconds === 0) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No timer is running." });
  }
  const hours = toHours(seconds);
  if (hours < 0.01) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The timer has only just started, so there is nothing to save yet.",
    });
  }

  const claim = await caller.timerSync.claimForStop({
    expectedVersion: state.version,
    source: "web",
    sessionId: state.sessionId ?? undefined,
  });
  if (!claim.success) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The timer changed while stopping, perhaps because it was stopped elsewhere. Check the timer status and try again.",
    });
  }
  const stop = {
    source: "web" as const,
    sessionId: claim.sessionId ?? undefined,
  };

  let entry: Awaited<ReturnType<Caller["time"]["create"]>>;
  try {
    const clientId = claim.session.clientId ?? undefined;
    const projectId = claim.session.projectId ?? undefined;
    const choice = claim.prepaidChoice;
    // A paused timer ended at its pause, as in the web app
    const end = claim.session.pausedAt ? new Date(claim.session.pausedAt) : now;
    const start = stoppedTimerStart(
      new Date(claim.session.startedAt),
      end,
      seconds,
    );
    entry = await caller.time.create({
      clientId,
      projectId,
      taskId: claim.session.taskId ?? undefined,
      description:
        input.description || claim.session.description || FALLBACK_DESCRIPTION,
      hours,
      date: toCopenhagenDateStr(start),
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      fromTimer: true,
      timerSessionId: stop.sessionId,
      stopId: claim.stopId,
      // Same klippekort rule as a stop in the web app
      ...(choice?.mode === "none"
        ? { noPrepaid: true }
        : {
            prepaidPackageId:
              choice?.mode === "package"
                ? choice.packageId
                : await resolveAutoPrepaidPackageId(caller, {
                    clientId,
                    projectId,
                  }).then((id) => id ?? undefined),
          }),
    });
  } catch (error) {
    // Nothing was saved: release the claim so the time stays on the timer
    await caller.timerSync.cancelStop({ ...stop, version: claim.version });
    throw error;
  }

  const confirmed = await caller.timerSync.confirmStop({
    ...stop,
    version: claim.version,
  });
  if (!confirmed.success && confirmed.reason === "version_mismatch") {
    await caller.timerSync.confirmStop({
      ...stop,
      version: confirmed.version ?? claim.version,
    });
  }
  return entry;
}

type TimerStatus = Awaited<ReturnType<typeof timerStatus>>;

/** The timer's session, which every write below is bound to. */
async function requireSession(caller: Caller) {
  const state = await caller.timerSync.getStateWithVersion();
  const seconds = trackedSeconds(state, Date.now());
  if (!state.isRunning && seconds === 0) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No timer is running." });
  }
  if (!state.sessionId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "This timer was started by an old app version. Use that app.",
    });
  }
  return { state, seconds, sessionId: state.sessionId };
}

const changedElsewhere = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "The timer changed at the same time, perhaps on another device. Check the timer status and try again.",
  });

/**
 * Pause and resume are the web app's own writes: they only land on the session
 * that was read, never in the middle of a stop, and leave the client, project,
 * task and description on the server's row alone (`keepDetails`).
 */
export async function pauseTimer(caller: Caller): Promise<TimerStatus> {
  const { state, seconds, sessionId } = await requireSession(caller);
  if (!state.isRunning) return timerStatus(caller);
  const result = await caller.timerSync.sync({
    isRunning: false,
    startTime: null,
    sessionStartTime: null,
    // A pause without any time would clear the timer
    elapsedSeconds: Math.max(1, seconds),
    baseSeconds: Math.max(1, seconds),
    projectId: null,
    clientId: null,
    taskId: null,
    description: "",
    source: "web",
    sessionId,
    keepDetails: true,
  });
  if (!result.success) throw changedElsewhere();
  return timerStatus(caller);
}

export async function resumeTimer(caller: Caller): Promise<TimerStatus> {
  const { state, seconds, sessionId } = await requireSession(caller);
  if (state.isRunning) return timerStatus(caller);
  const now = Date.now();
  const result = await caller.timerSync.sync({
    isRunning: true,
    startTime: now,
    sessionStartTime: now - seconds * 1000,
    elapsedSeconds: seconds,
    baseSeconds: seconds,
    projectId: null,
    clientId: null,
    taskId: null,
    description: "",
    source: "web",
    isFreshStart: true,
    sessionId,
    keepDetails: true,
  });
  if (!result.success) throw changedElsewhere();
  return timerStatus(caller);
}

/**
 * Save the current timer and start the next one. The new target is checked
 * first, so a wrong id cannot leave the user without a timer.
 */
export async function switchTimer(
  caller: Caller,
  input: { clientId?: string; projectId?: string; description?: string },
) {
  if (input.projectId) await caller.projects.getById({ id: input.projectId });
  if (input.clientId) await caller.clients.getById({ id: input.clientId });
  const saved = await stopAndSaveTimer(caller);
  try {
    return { saved, timer: await startTimer(caller, input) };
  } catch (error) {
    // The time is saved, so the answer must say so instead of failing
    return {
      saved,
      timer: null,
      startError:
        error instanceof TRPCError ? error.message : "The timer did not start.",
    };
  }
}
