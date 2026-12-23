import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useActivityPreferencesStore } from "./activityPreferencesStore";

/**
 * En session fra en post eller opgave starter uden aktivitet (#1418). Glem
 * forslaget fra den stoppede timer, så sessionen får sit eget forslag i
 * stedet for at arve et "ingen", der aldrig blev valgt for den.
 */
function forgetTimerActivitySuggestion() {
  useActivityPreferencesStore.getState().markTimerSuggested(null);
}

/**
 * Udfaldet af en startaktion. Ved "running" og "paused" er tilstanden urørt:
 * en kørende timer erstattes ikke, og pauset tid er endnu ikke gemt.
 */
export type TimerStartResult = "started" | "running" | "paused";

/** Ny identitet til fanens timer, se `timerKey`. */
export function newTimerKey(): string {
  return crypto.randomUUID();
}

interface LastPause {
  at: number;
  elapsedTime: number;
  sessionStartTime: number | null;
}

interface TimerState {
  isRunning: boolean;
  startTime: number | null; // Current session start (resets on pause/resume)
  sessionStartTime: number | null; // Original session start (when work actually began)
  elapsedTime: number; // in seconds - total displayed time
  baseTime: number; // in seconds - accumulated time before current session (pause + bonus)
  projectId: string | null;
  // Retain the identity across reloads while client data is still loading.
  exampleProjectId: string | null;
  clientId: string | null;
  taskId: string | null; // Link to task for time blocking feature
  // Aktivitetstype (#1418), valgfri. Kun lokalt: synkes ikke til andre
  // enheder; gem-dialogen forvælger den og kan ændre den.
  activityTypeId: string | null;
  // Har brugeren selv valgt aktiviteten (også "ingen")? Så forvælger hverken
  // timeren eller gem-dialogen en anden. Et forslag tæller ikke som valg.
  activityChosen: boolean;
  description: string;
  continuingEntryId: string | null; // ID of existing entry being continued
  // Timer der allerede står på den fortsatte postering. Bæres SEPARAT fra
  // sessionens elapsed/base: sessionen starter på 0 og synkes uden base, så
  // andre klienter ikke ser et tidsspring og ikke kan gemme gammel+ny tid som
  // en ny post. Ved gem: postens timer = continuingEntryHours + sessionen.
  continuingEntryHours: number;
  resumeEntryId: string | null; // ID of existing entry to add a new segment to
  // Server-udstedt session (docs/architecture/timer-sessions.md). Sat ud fra
  // serverens svar; null for en start serveren endnu ikke har bekræftet.
  // Sendes med på alle skrivninger, så en forældet kopi aldrig kan ramme en
  // anden session (eller genoplive en afsluttet).
  sessionId: string | null;
  // Idempotensnøglen på en NY start, indtil serveren har svaret på den. Går
  // svaret tabt, er det den eneste identitet sessionen har: genforsøget og
  // alle skrivninger til sessionen bærer den, indtil id'et kendes (#786).
  // Persisteret, så en genindlæsning ikke glemmer den.
  startOpId: string | null;
  // Fanens egen identitet for timeren (#1340): ny ved hver start, nulstilling
  // og adoption af en anden session. Den skifter ikke, når id'et læres, så et
  // stop kan kende sin timer, før serveren har givet den et id. Kun lokal.
  timerKey: string | null;
  // Versionen ved gendannelse af en ældre pause uden sessions-id.
  legacyPauseVersion: number | null;
  // Den session brugeren senest har kasseret, til serveren har ryddet eller
  // erstattet den. Følger med næste start, så den må afløse netop den pause.
  // Overlever resetTimer med vilje.
  discardedSessionId: string | null;
  // The latest known pause: made in this browser, or told by the server at a
  // stop. Read it with `timerPausedAt`: it may belong to an earlier pause.
  lastPause: LastPause | null;

  startTimer: (opts?: {
    example?: boolean;
    clientId?: string | null;
    projectId?: string | null;
    description?: string;
    taskId?: string | null;
    activityTypeId?: string | null;
    /**
     * Kun afstemningen: serverens kørende timer overtages, også når fanen
     * står på pause (den er genoptaget på en anden enhed).
     */
    adoptServerTimer?: boolean;
  }) => TimerStartResult;
  stopTimer: () => {
    duration: number;
    startTime: number; // Original session start (ISO timestamp)
    endTime: number; // When timer was stopped (ISO timestamp)
    taskId: string | null; // Task that was being tracked
    description: string; // Description at time of stop
    resumeEntryId: string | null; // Entry to append a new segment to (if any)
    activityTypeId: string | null; // Activity at time of stop (#1418)
  } | null;
  pauseTimer: () => void;
  resumeTimer: () => void;
  resetTimer: () => void;
  setSessionId: (sessionId: string | null) => void;
  setStartOpId: (startOpId: string | null) => void;
  setDiscardedSessionId: (sessionId: string | null) => void;
  updateDescription: (description: string) => void;
  updateProject: (projectId: string, clientId: string) => void;
  updateTask: (taskId: string | null) => void;
  /** `chosen` false = et forslag, ikke brugerens eget valg */
  setActivityType: (
    activityTypeId: string | null,
    options?: { chosen?: boolean },
  ) => void;
  addMinutes: (minutes: number) => void;
  tick: () => void;
  resumeFromEntry: (entry: {
    projectId?: string;
    clientId?: string;
    description: string;
    taskId?: string;
  }) => TimerStartResult;
  startTimerFromTask: (task: {
    id: string;
    title: string;
    projectId?: string | null;
    clientId?: string | null;
  }) => TimerStartResult;
  continueEntry: (entry: {
    entryId: string;
    projectId?: string;
    clientId?: string;
    description: string;
    hours: number;
    // Postens egen aktivitet (#1418); "Fortsæt" ændrer den ikke
    activityTypeId?: string | null;
  }) => TimerStartResult;
  resumeAsSegment: (entry: {
    entryId: string;
    projectId?: string;
    clientId?: string;
    description: string;
    taskId?: string;
  }) => TimerStartResult;
}

/**
 * Ægte pause = brugeren har selv sat timeren på pause og har uafsluttet tid
 * på den kunde timeren står på. En pauset tid må aldrig følge med over på
 * en anden kunde (kunde A 7/9: "1 time på intern tid blev lagt oven på
 * næste registrering"). Parkerede rester uden sessionStartTime er IKKE en
 * pause — de er allerede gemt på en anden enhed.
 */
export function isGenuinePause(state: {
  isRunning: boolean;
  elapsedTime: number;
  baseTime: number;
  sessionStartTime: number | null;
}): boolean {
  return (
    !state.isRunning &&
    (state.elapsedTime > 0 || state.baseTime > 0) &&
    state.sessionStartTime !== null
  );
}

/** Hvorfor en ny timer ikke må starte nu; null når den må. */
function startBlockedBy(
  state: Parameters<typeof isGenuinePause>[0],
): Exclude<TimerStartResult, "started"> | null {
  if (state.isRunning) return "running";
  return isGenuinePause(state) ? "paused" : null;
}

/**
 * When the paused timer was paused, or null if that is unknown (paused on
 * another device, and the server has not said when). The recorded pause only
 * counts while the timer still shows the same time in the same session.
 */
export function timerPausedAt(
  state: Pick<
    TimerState,
    "isRunning" | "elapsedTime" | "sessionStartTime" | "lastPause"
  >,
): number | null {
  const pause = state.lastPause;
  return !state.isRunning &&
    pause &&
    pause.elapsedTime === state.elapsedTime &&
    pause.sessionStartTime === state.sessionStartTime
    ? pause.at
    : null;
}

export const useTimerStore = create<TimerState>()(
  persist(
    (set, get) => ({
      isRunning: false,
      startTime: null,
      sessionStartTime: null, // Tracks when work session originally began
      elapsedTime: 0,
      baseTime: 0, // accumulated time from pauses and added minutes
      projectId: null,
      exampleProjectId: null,
      clientId: null,
      taskId: null, // Link to task for time blocking feature
      activityTypeId: null,
      activityChosen: false,
      description: "",
      continuingEntryId: null,
      continuingEntryHours: 0,
      resumeEntryId: null,
      sessionId: null,
      startOpId: null,
      timerKey: null,
      legacyPauseVersion: null,
      discardedSessionId: null,
      lastPause: null,

      startTimer: (opts = {}) => {
        const prev = get();
        const blocked = startBlockedBy(prev);
        if (blocked && !(blocked === "paused" && opts.adoptServerTimer)) {
          return blocked;
        }
        const {
          clientId = null,
          projectId = null,
          description = "",
          taskId = null,
        } = opts;
        // Aktivitet (#1418): udeladt = den, der er valgt på den stoppede timer,
        // hvis starten er på samme projekt (vælgeren i topbjælken/widgetten
        // før start), også om det var brugerens eget valg. Et andet projekt
        // starter uden; en angivet aktivitet (også null) er et valg.
        const explicit = opts.activityTypeId !== undefined;
        const carried =
          !explicit && (projectId || null) === (prev.projectId || null);
        const activityTypeId = explicit
          ? opts.activityTypeId
          : carried
            ? prev.activityTypeId
            : null;
        const activityChosen = explicit || (carried && prev.activityChosen);
        const now = Date.now();
        set({
          isRunning: true,
          startTime: now,
          sessionStartTime: now, // Record original start time
          elapsedTime: 0,
          baseTime: 0,
          projectId: projectId || null,
          exampleProjectId: opts.example ? projectId : null,
          clientId: clientId || null,
          taskId: taskId || null,
          activityTypeId: activityTypeId || null,
          activityChosen,
          description,
          continuingEntryId: null,
          continuingEntryHours: 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
        return "started";
      },

      stopTimer: () => {
        const state = get();
        if (!state.sessionStartTime) return null;

        const duration = state.elapsedTime; // in seconds
        const startTime = state.sessionStartTime; // Original session start
        const endTime = Date.now(); // When timer was stopped
        const taskId = state.taskId;
        const description = state.description; // Capture before clearing
        const resumeEntryId = state.resumeEntryId; // Capture before clearing
        const activityTypeId = state.activityTypeId;

        set({
          isRunning: false,
          startTime: null,
          sessionStartTime: null,
          elapsedTime: 0,
          baseTime: 0,
          projectId: null,
          exampleProjectId: null,
          clientId: null,
          taskId: null,
          activityTypeId: null,
          activityChosen: false,
          description: "",
          continuingEntryId: null,
          continuingEntryHours: 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });

        return {
          duration,
          startTime,
          endTime,
          taskId,
          description,
          resumeEntryId,
          activityTypeId,
        };
      },

      pauseTimer: () => {
        const state = get();
        // Save current elapsed time as base time for when we resume
        // Keep sessionStartTime to preserve original start
        set({
          isRunning: false,
          baseTime: state.elapsedTime,
          ...(state.isRunning && {
            lastPause: {
              at: Date.now(),
              elapsedTime: state.elapsedTime,
              sessionStartTime: state.sessionStartTime,
            },
          }),
        });
      },

      resumeTimer: () => {
        const state = get();
        // Only genuine paused sessions may resume: a state with elapsed time
        // but NO sessionStartTime is a parked copy of a stop that completed
        // (and was saved) on another client — resuming it would ride the old
        // time into the next entry. Guarded here so every call site (and any
        // future one) inherits the rule.
        // Kører timeren allerede (genoptaget eller adopteret imens), ville en
        // ny starttid kaste den kørende tid væk.
        if (!state.sessionStartTime || state.isRunning) return;
        if (state.elapsedTime > 0 || state.baseTime > 0) {
          // Start a new timing session, keeping baseTime
          // Keep sessionStartTime (don't reset on resume)
          set({
            isRunning: true,
            startTime: Date.now(),
          });
        }
      },

      resetTimer: () => {
        set({
          isRunning: false,
          startTime: null,
          sessionStartTime: null,
          elapsedTime: 0,
          baseTime: 0,
          projectId: null,
          exampleProjectId: null,
          clientId: null,
          taskId: null,
          activityTypeId: null,
          activityChosen: false,
          description: "",
          continuingEntryId: null,
          continuingEntryHours: 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
      },

      setSessionId: (sessionId) => {
        set({ sessionId });
      },

      setStartOpId: (startOpId) => {
        set({ startOpId });
      },

      setDiscardedSessionId: (discardedSessionId) => {
        set({ discardedSessionId });
      },

      updateDescription: (description) => {
        set({ description });
      },

      updateProject: (projectId, clientId) => {
        set((state) => {
          const nextClientId = clientId || null;
          const clientChanged = nextClientId !== (state.clientId || null);
          // Aktiviteten er valgt for projektet. Skifter det, gælder valget ikke
          // længere: på den stoppede timer fjernes aktiviteten (forslaget
          // gælder det nye projekt); på en kørende står den som forslag.
          const projectChanged =
            (projectId || null) !== (state.projectId || null);
          const activityReset = !projectChanged
            ? {}
            : !state.sessionStartTime
              ? { activityTypeId: null, activityChosen: false }
              : { activityChosen: false };
          // Skifter kunden midt i en fortsat postering (eller et segment),
          // hører den løbende tid ikke længere til den oprindelige postering.
          // Uden dette blev postering A opdateret med kunde B's data ved stop
          // — kunde A's registrerede tid blev altså byttet ud (kunde A 28/8).
          return clientChanged
            ? {
                projectId,
                clientId,
                continuingEntryId: null,
                continuingEntryHours: 0,
                resumeEntryId: null,
                ...activityReset,
              }
            : { projectId, clientId, ...activityReset };
        });
      },

      updateTask: (taskId) => {
        set({ taskId });
      },

      setActivityType: (activityTypeId, options) => {
        set({ activityTypeId, activityChosen: options?.chosen ?? true });
      },

      addMinutes: (minutes) => {
        set((state) => ({
          // Add to baseTime so it persists through ticks
          baseTime: state.baseTime + minutes * 60,
          elapsedTime: state.elapsedTime + minutes * 60,
          // Time added during a pause does not move the pause
          ...(state.lastPause &&
            timerPausedAt(state) !== null && {
              lastPause: {
                ...state.lastPause,
                elapsedTime: state.elapsedTime + minutes * 60,
              },
            }),
        }));
      },

      tick: () => {
        const state = get();
        if (state.isRunning && state.startTime) {
          // Elapsed = base time + time since current session started
          const currentSessionTime = Math.floor(
            (Date.now() - state.startTime) / 1000,
          );
          // Safety: cap at 24 hours (86400 seconds) per session
          // If startTime is corrupted/very old, this prevents huge values
          // A start adopted from a device whose clock is ahead counts as 0
          const safeSessionTime = Math.max(
            0,
            Math.min(currentSessionTime, 86400),
          );
          const newElapsed = state.baseTime + safeSessionTime;
          // Cap total at 999 hours
          set({ elapsedTime: Math.min(newElapsed, 3596400) });
        }
      },

      resumeFromEntry: (entry) => {
        const blocked = startBlockedBy(get());
        if (blocked) return blocked;
        forgetTimerActivitySuggestion();
        const now = Date.now();
        set({
          isRunning: true,
          startTime: now,
          sessionStartTime: now, // Record original start time for new session
          elapsedTime: 0,
          baseTime: 0,
          projectId: entry.projectId || null,
          clientId: entry.clientId || null,
          taskId: entry.taskId || null,
          activityTypeId: null,
          activityChosen: false,
          description: entry.description,
          continuingEntryId: null,
          continuingEntryHours: 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
        return "started";
      },

      startTimerFromTask: (task) => {
        const blocked = startBlockedBy(get());
        if (blocked) return blocked;
        forgetTimerActivitySuggestion();
        const now = Date.now();
        set({
          isRunning: true,
          startTime: now,
          sessionStartTime: now,
          elapsedTime: 0,
          baseTime: 0,
          projectId: task.projectId || null,
          clientId: task.clientId || null,
          taskId: task.id,
          activityTypeId: null,
          activityChosen: false,
          description: task.title, // Use task title as description
          continuingEntryId: null,
          continuingEntryHours: 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
        return "started";
      },

      continueEntry: (entry) => {
        const blocked = startBlockedBy(get());
        if (blocked) return blocked;
        const now = Date.now();
        // Den nye session starter på 0. Postens eksisterende timer lægges
        // først til ved gem — postens starttid og dato røres ikke (kunde A:
        // "Fortsæt" flyttede starttiden, så den ikke passede med ankomst).
        set({
          isRunning: true,
          startTime: now,
          sessionStartTime: now,
          elapsedTime: 0,
          baseTime: 0,
          projectId: entry.projectId || null,
          clientId: entry.clientId || null,
          taskId: null,
          activityTypeId: entry.activityTypeId ?? null,
          activityChosen: true,
          description: entry.description,
          continuingEntryId: entry.entryId,
          continuingEntryHours: Number.isFinite(entry.hours)
            ? Math.max(0, entry.hours)
            : 0,
          resumeEntryId: null,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
        return "started";
      },

      resumeAsSegment: (entry) => {
        const blocked = startBlockedBy(get());
        if (blocked) return blocked;
        forgetTimerActivitySuggestion();
        const now = Date.now();
        set({
          isRunning: true,
          startTime: now,
          sessionStartTime: now,
          elapsedTime: 0,
          baseTime: 0,
          projectId: entry.projectId || null,
          clientId: entry.clientId || null,
          taskId: entry.taskId || null,
          activityTypeId: null,
          activityChosen: false,
          description: entry.description,
          resumeEntryId: entry.entryId,
          continuingEntryId: null,
          continuingEntryHours: 0,
          sessionId: null,
          startOpId: null,
          timerKey: newTimerKey(),
          legacyPauseVersion: null,
        });
        return "started";
      },
    }),
    {
      name: "timer-storage",
    },
  ),
);

/**
 * Aktiviteten, når serveren (en anden enhed, en adopteret eller genfundet
 * session) sætter et andet projekt på timeren (#1418): valget hørte til det
 * gamle projekt, så aktiviteten fjernes, og forslaget gælder det nye.
 * Spredes ind i et `setState` sammen med det nye projekt.
 */
export function activityResetForRemoteProject(
  nextProjectId: string | null | undefined,
): Partial<Pick<TimerState, "activityTypeId" | "activityChosen">> {
  const current = useTimerStore.getState().projectId;
  return (nextProjectId || null) !== (current || null)
    ? { activityTypeId: null, activityChosen: false }
    : {};
}
