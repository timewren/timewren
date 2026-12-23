import { toast } from "sonner";
import { create } from "zustand";
import { toIntlLocale } from "@/i18n/format-locale";
import { sharedT } from "@/i18n/shared-text";
import { currentSyncLocale } from "@/i18n/sync-text";
import { localSessionEntry } from "@/lib/offline/local-session-entry";
import type { PausedTimer } from "@/lib/offline/queue";
import { newOpId, useOfflineQueueStore } from "./offlineQueueStore";
import {
  activityResetForRemoteProject,
  newTimerKey,
  type TimerStartResult,
  useTimerStore,
} from "./timerStore";

/** En start, der venter på brugerens valg om den pausede tid. */
export interface PendingStart {
  start: () => TimerStartResult;
  onStarted?: () => void;
}

interface PausedStartState {
  pending: PendingStart | null;
  /** Er dialogen monteret? Uden timerbjælken er den ikke. */
  hasDialog: boolean;
  setPending: (pending: PendingStart | null) => void;
}

/** Vises af PausedStartDialog, som TimeTrackingBar monterer. */
export const usePausedStartStore = create<PausedStartState>()((set) => ({
  pending: null,
  hasDialog: false,
  setPending: (pending) => set({ pending }),
}));

/** Spørg i dialogen, eller sig, hvorfor intet startede, hvor den mangler. */
function askAboutPause(pending: PendingStart) {
  const { hasDialog, setPending } = usePausedStartStore.getState();
  if (hasDialog) {
    setPending(pending);
    return;
  }
  toast.warning(
    sharedT("sharedLabels", "hooks.timerStart.paused", {
      time: formatClock(useTimerStore.getState().elapsedTime),
    }),
    {
      duration: 12_000,
      action: {
        label: sharedT("sharedLabels", "hooks.timerStart.openTime"),
        onClick: () => window.location.assign("/dashboard/time"),
      },
    },
  );
}

/** TT:MM:SS */
function formatClock(seconds: number): string {
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => String(Math.floor(part)).padStart(2, "0"))
    .join(":");
}

/**
 * Start en timer fra en knap eller et link. `onStarted` (toast, notifikation)
 * kaldes kun, hvis timeren faktisk startede. Er der pauset, ugemt tid,
 * spørges brugeren først; kører en timer allerede, siges det.
 */
export function requestTimerStart(
  start: PendingStart["start"],
  onStarted?: PendingStart["onStarted"],
): TimerStartResult {
  const result = start();
  if (result === "started") {
    onStarted?.();
  } else if (result === "paused") {
    askAboutPause({ start, onStarted });
  } else {
    const name = useTimerStore.getState().description.trim();
    toast.info(
      name
        ? sharedT("sharedLabels", "hooks.timerStart.runningNamed", { name })
        : sharedT("sharedLabels", "hooks.timerStart.running"),
    );
  }
  return result;
}

function isExampleTimer(timer: {
  exampleProjectId: string | null;
  projectId: string | null;
}): boolean {
  return !!timer.exampleProjectId && timer.exampleProjectId === timer.projectId;
}

/** Kortere end dette er en afvist start et klik, ikke arbejde at gemme. */
const KEEP_REFUSED_SECONDS = 60;

/**
 * Serveren afviste fanens nye timer, fordi den holder pauset, ugemt tid fra
 * en anden enhed. Vis pausen, og spørg. Har den afviste timer nået at tælle,
 * gemmes dens tid som en post, så den heller ikke går tabt.
 */
export function yieldToPausedTimer(paused: PausedTimer, version?: number) {
  const refused = useTimerStore.getState();
  const from = refused.sessionStartTime;
  // Eksempeltid kasseres ved stop og skal heller ikke blive en post her.
  const keep =
    from !== null &&
    !isExampleTimer(refused) &&
    refused.elapsedTime >= KEEP_REFUSED_SECONDS;
  if (keep) {
    useOfflineQueueStore.getState().enqueue({
      kind: "time.create",
      opId: newOpId(),
      entry: localSessionEntry(refused, from),
    });
  }
  useTimerStore.setState({
    ...activityResetForRemoteProject(paused.projectId),
    isRunning: false,
    startTime: null,
    sessionStartTime: Date.now() - paused.seconds * 1000,
    elapsedTime: paused.seconds,
    baseTime: paused.seconds,
    projectId: paused.projectId,
    clientId: paused.clientId,
    taskId: paused.taskId,
    description: paused.description,
    continuingEntryId: null,
    continuingEntryHours: 0,
    resumeEntryId: null,
    sessionId: paused.sessionId,
    startOpId: null,
    // Pausen er en anden timer end den afviste (#1340).
    timerKey: newTimerKey(),
    legacyPauseVersion: paused.sessionId ? null : (version ?? null),
  });
  if (keep) {
    const clock = (ms: number) =>
      new Date(ms).toLocaleTimeString(toIntlLocale(currentSyncLocale()), {
        hour: "2-digit",
        minute: "2-digit",
      });
    toast.warning(
      sharedT("sharedLabels", "offlineSync.pausedSaved", {
        from: clock(from),
        to: clock(Date.now()),
      }),
      { duration: 12_000 },
    );
  }
  askAboutPause({
    start: () => restart(refused),
    onStarted: () =>
      toast.success(sharedT("sharedLabels", "hooks.timerKeys.started")),
  });
}

/** Start den afviste timer igen fra 0 med samme valg. */
function restart(
  refused: ReturnType<typeof useTimerStore.getState>,
): TimerStartResult {
  const store = useTimerStore.getState();
  const target = {
    projectId: refused.projectId ?? undefined,
    clientId: refused.clientId ?? undefined,
    description: refused.description,
  };
  if (refused.continuingEntryId) {
    return store.continueEntry({
      ...target,
      entryId: refused.continuingEntryId,
      hours: refused.continuingEntryHours,
      activityTypeId: refused.activityTypeId,
    });
  }
  if (refused.resumeEntryId) {
    return store.resumeAsSegment({
      ...target,
      entryId: refused.resumeEntryId,
      taskId: refused.taskId ?? undefined,
    });
  }
  return store.startTimer({
    ...target,
    taskId: refused.taskId,
    example: isExampleTimer(refused),
    ...(refused.activityChosen
      ? { activityTypeId: refused.activityTypeId }
      : {}),
  });
}
