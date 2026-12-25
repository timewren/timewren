import {
  afterFailure,
  afterStartApplied,
  afterStartConflict,
  afterStartRejected,
  afterStateApplied,
  bindStopToSession,
  type CreateEntryInput,
  classifyError,
  isConfirmGivenUp,
  nextRunnable,
  type PausedTimer,
  type QueueItem,
  type QueueOp,
  type TimerStartPayload,
  type TimerStatePayload,
} from "./queue";

/**
 * Afspilning af offline-køen (#703) mod serveren.
 *
 * Alle skrivninger går gennem de samme atomiske procedurer som resten af
 * timer-synken — aldrig read-then-write på timerStates:
 *  - start: `timerSync.sync` med `clientOpId` (atomisk guard: lander kun på en
 *    række der ikke kører; samme nøgle to gange = én effekt)
 *  - stop: `claimForStop` (version-predikat) → `time.create` med
 *    `clientEntryId` (unikt indeks) → `confirmStop` (claimets stop-id;
 *    versionen, når svaret på claimet gik tabt)
 *  - oprettelse: `time.create` med `clientEntryId`
 *  - ubesvaret bekræftelse: `confirmStop` med stoppets id (rammer kun det stop)
 * Læsningerne her afgør kun, HVILKEN atomisk skrivning vi forsøger.
 */

export interface ServerTimer {
  isRunning: boolean | null;
  startTime: string | null;
  elapsedSeconds: number;
  baseSeconds: number;
  version: number;
  intent: string | null;
  intentFrom: string | null;
  /** Rækkens aktuelle session (timer-sessioner); null på en ryddet række. */
  sessionId?: string | null;
  lastSyncedFrom?: string | null;
}

/** En pause eller genoptagelse, som den sendes til `timerSync.sync`. */
export type SyncStateInput = TimerStatePayload & {
  elapsedSeconds: number;
  sessionId: string;
  isFreshStart: boolean;
  isAdoption: boolean;
};

export type SyncStartResult =
  | {
      success: true;
      version: number;
      deduplicated?: boolean;
      /** Rækkens startTime ved en afspilning (deduplicated). */
      startTime?: string | null;
      /** Server-udstedt id på startens session (#1333). */
      sessionId?: string | null;
    }
  | {
      success: false;
      reason?: string;
      version?: number;
      runningStartTime?: string | null;
      paused?: PausedTimer;
    };

export interface ReplayApi {
  syncStart(
    payload: TimerStartPayload & { clientOpId: string },
  ): Promise<SyncStartResult>;
  syncState(
    input: SyncStateInput,
  ): Promise<{ success: boolean; version?: number; reason?: string }>;
  getTimerState(): Promise<ServerTimer>;
  /** Med `sessionId` lander claimet kun på netop den session (#1333). */
  claimForStop(
    expectedVersion: number,
    sessionId?: string,
  ): Promise<{
    success: boolean;
    version?: number;
    reason?: string;
    sessionId?: string | null;
    /** Claimets id (#1340). */
    stopId?: string;
  }>;
  confirmStop(
    version: number,
    sessionId?: string,
    stopId?: string,
  ): Promise<{ success: boolean; version?: number; reason?: string }>;
  /** Frigiv et claim på netop denne session. */
  cancelStop(
    version: number,
    sessionId: string,
  ): Promise<{ success: boolean; version?: number; reason?: string }>;
  createEntry(entry: CreateEntryInput): Promise<unknown>;
}

export type ReplayOutcome =
  | { kind: "done"; version?: number; sessionId?: string }
  | {
      kind: "start_conflict";
      otherStart: number | null;
      /** Sat, når det var en pause med ugemt tid, der afviste starten. */
      paused?: PausedTimer;
      version?: number;
    }
  | { kind: "stopped_elsewhere" }
  /** Sessionen er genoptaget efter stoppet: tiden står på timeren. */
  | { kind: "stop_superseded" }
  | { kind: "state_superseded" };

/** En forbigående tilstand på serveren — prøv igen senere. */
export class RetryLaterError extends Error {}

/** Som SERVER_AUTO_PAUSE_FROM i lib/timer/sessions (kun til serveren). */
const SERVER_AUTO_PAUSE_FROM = "server_auto_pause";

const SAME_START_TOLERANCE_MS = 1_000;

/** Vores ur mod serverens, plus claimets vej derhen. */
const CLAIM_TIME_TOLERANCE_S = 30;

function toMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function isCleared(server: ServerTimer): boolean {
  return (
    !server.isRunning &&
    !server.elapsedSeconds &&
    !server.baseSeconds &&
    !server.intent
  );
}

/**
 * Bærer rækken en ANDEN server-udstedt session end den, vi stoppede (#1333)?
 * Versionen kan ikke afgøre det: kom fanen online og adopterede den nye
 * session, før stoppet blev gemt, er den kendte version den nyes.
 */
function isOtherSession(
  server: ServerTimer,
  op: Extract<QueueOp, { kind: "timer.stop" }>,
): boolean {
  return (
    !!op.sessionId && !!server.sessionId && server.sessionId !== op.sessionId
  );
}

/** Bærer rækken netop den server-udstedte session, vi stoppede (#1333)? */
function isSameSession(
  server: ServerTimer,
  op: Extract<QueueOp, { kind: "timer.stop" }>,
): boolean {
  return !!op.sessionId && server.sessionId === op.sessionId;
}

/**
 * Er serverens række stadig den session, vi stoppede offline?
 * - en anden session (id) er aldrig vores; samme id altid, også på en pauset
 *   række, som en anden klient har skrevet på siden (fx beskrivelsen)
 * - versionen er uændret siden vi sidst så den → ingen har skrevet, den er vores
 * - eller den kører med samme startTime (en anden enhed har blot sendt
 *   heartbeats på samme session)
 * En ryddet række eller en anden session er ikke vores: den blev stoppet (og
 * gemt) et andet sted, og en post herfra ville tælle tiden to gange.
 */
export function isOurSession(
  server: ServerTimer,
  op: Extract<QueueOp, { kind: "timer.stop" }>,
): boolean {
  if (isCleared(server) || isOtherSession(server, op)) return false;
  if (isSameSession(server, op)) return true;
  if (op.knownVersion !== null && server.version === op.knownVersion) {
    return true;
  }
  const serverStart = toMs(server.startTime);
  return (
    !!server.isRunning &&
    serverStart !== null &&
    op.serverStartTime !== null &&
    Math.abs(serverStart - op.serverStartTime) < SAME_START_TOLERANCE_MS
  );
}

/** Tiden på rækken lige nu, i sekunder (som cron'en parkerer den). */
function trackedSeconds(server: ServerTimer, now: number): number {
  const start = toMs(server.startTime);
  return server.isRunning && start !== null
    ? server.baseSeconds + Math.max(0, (now - start) / 1000)
    : Math.max(server.elapsedSeconds, server.baseSeconds);
}

/**
 * Er sessionen genoptaget siden stoppet eller køens seneste claim (#1333)?
 * Så er der arbejdet videre på den, og et claim ville gemme den gamle
 * varighed og rydde resten. En parkeret række har kun tiden frem til claimet.
 */
function isResumedSinceStop(
  server: ServerTimer,
  op: Extract<QueueOp, { kind: "timer.stop" }>,
): boolean {
  const from = op.claimingFrom;
  if (!from) return false;
  if (typeof from.version === "number") {
    if (server.version === from.version) return false;
    // Serverens egen pause af en tavs timer: ingen har genoptaget den.
    if (
      server.version === from.version + 1 &&
      server.lastSyncedFrom === SERVER_AUTO_PAUSE_FROM
    ) {
      return false;
    }
  }
  if (server.isRunning) {
    // `serverStartTime`: rækken har ikke set, at fanen har sat den på pause
    // eller flyttet sin egen start (fravær fjernet i idle-dialogen). Enhver
    // anden start er en genoptagelse, også en, der ligger før fanens.
    return (
      !sameStart(server.startTime, from.startTime) &&
      !sameStart(server.startTime, op.serverStartTime)
    );
  }
  // Kun en pause, der er læst på rækken selv, kan sammenlignes præcist.
  const exact = from.startTime === null && from.version === undefined;
  const tolerance = exact ? 0 : CLAIM_TIME_TOLERANCE_S;
  return trackedSeconds(server, 0) > from.seconds + tolerance;
}

async function confirmWithRetry(
  api: ReplayApi,
  version: number,
  sessionId: string | undefined,
) {
  let next = version;
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await api.confirmStop(next, sessionId);
    if (result.success) return true;
    // En nyere version må kun prøves med sessionens id: uden id kan den
    // tilhøre en anden sessions stop, og confirm ville rydde den (#1333).
    if (
      result.reason === "version_mismatch" &&
      typeof result.version === "number" &&
      sessionId
    ) {
      next = result.version;
      continue;
    }
    // no_timer / not_stopping: intet tilbage at bekræfte (cron'en har evt.
    // parkeret claimet) — posten er gemt, så stoppet er alligevel færdigt.
    return false;
  }
  return false;
}

export interface ReplayHooks {
  /**
   * Lige FØR claimForStop sendes — markér elementet (overlever tabt svar), og
   * giv det rækkens id, hvis det mangler et, og rækkens start og tid (#1333).
   */
  onClaiming?: (server: ServerTimer) => void;
  /**
   * Claimet er vores — gem versionen og stop-id'et på elementet, og sessionens
   * id, hvis elementet ikke selv havde det (#1333, #1340).
   */
  onClaimed?: (version: number, sessionId?: string, stopId?: string) => void;
}

function sameStart(
  serverStartTime: string | null | undefined,
  startMs: number | null,
): boolean {
  const serverStart = toMs(serverStartTime ?? null);
  return (
    serverStart !== null &&
    startMs !== null &&
    Math.abs(serverStart - startMs) < SAME_START_TOLERANCE_MS
  );
}

/** Gem og bekræft et stop, hvis claim har et server-udstedt id (#1340). */
async function finishClaimedStop(
  api: ReplayApi,
  op: Extract<QueueOp, { kind: "timer.stop" }>,
  version: number,
  stopId: string,
): Promise<ReplayOutcome> {
  await api.createEntry({ ...op.entry, stopId });
  await api.confirmStop(version, op.sessionId ?? undefined, stopId);
  return { kind: "done" };
}

async function replayStop(
  queued: Extract<QueueOp, { kind: "timer.stop" }>,
  api: ReplayApi,
  hooks: ReplayHooks,
): Promise<ReplayOutcome> {
  // Et element med id, men en post uden (fra før #1333), sender id'et med.
  const op = bindStopToSession(queued, queued.sessionId);
  const sessionId = op.sessionId ?? undefined;
  // Sessionen fandtes kun lokalt: gem posten, rør ikke serverens timer.
  if (!op.serverKnown) {
    await api.createEntry(op.entry);
    return { kind: "done" };
  }

  // Vi har claimets id (#1340): serveren afgør, om det stadig er rækkens
  // aktuelle claim. Der er intet at gætte ud fra version eller starttid.
  if (op.claimedVersion !== undefined && op.stopId) {
    return finishClaimedStop(api, op, op.claimedVersion, op.stopId);
  }

  // Claimet er allerede vores (et tidligere forsøg døde efter claim): gør
  // stoppet færdigt. Posten er idempotent via clientEntryId.
  if (op.claimedVersion !== undefined) {
    const server = await api.getTimerState();
    // Kun vores eget claim bekræftes: rækken kan siden bære en anden
    // sessions stop fra en anden webfane (#1333). Uden id afgør den claimede
    // version (ingen har skrevet siden; virker også på en pauset række uden
    // starttid) eller starten, og id'et fra den række, der matchede, binder
    // posten og confirm til den.
    const ours =
      server.intent === "stopping" &&
      server.intentFrom === "web" &&
      (op.sessionId
        ? !isOtherSession(server, op)
        : server.version === op.claimedVersion ||
          sameStart(server.startTime, op.serverStartTime));
    const bound = ours ? bindStopToSession(op, server.sessionId) : op;
    // Gem bindingen på elementet før posten: fejler den, og rydder en anden
    // klient rækken imens, kender næste forsøg ellers ikke sessionen.
    if (bound !== op) {
      hooks.onClaimed?.(op.claimedVersion, bound.sessionId ?? undefined);
    }
    await api.createEntry(bound.entry);
    if (ours) {
      await confirmWithRetry(api, server.version, bound.sessionId ?? undefined);
    }
    return { kind: "done" };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const server = await api.getTimerState();
    // Claimet blev sendt, men svaret gik tabt: rækken står i 'stopping' fra
    // web på vores session. Det er vores eget claim — gør stoppet færdigt i
    // stedet for at kalde det "stoppet et andet sted" og tabe tiden.
    // Kun på en kørende række med vores start: `claiming` beviser kun et
    // forsøg, og id'et kun sessionen. En pauset A i 'stopping' kan være en
    // anden webfanes claim med gemmedialogen åben, så den overtages ikke på
    // id'et alene (den ventes der på nedenfor, #1333).
    // Kender vi versionen i det tabte claim, er rækken på versionen efter også
    // vores: også pauset, og når fanens starttid ikke er serverens.
    if (
      op.claiming &&
      server.intent === "stopping" &&
      server.intentFrom === "web" &&
      (sameStart(server.startTime, op.serverStartTime) ||
        (op.lostClaimVersion !== undefined &&
          server.version === op.lostClaimVersion + 1)) &&
      !isOtherSession(server, op)
    ) {
      const bound = bindStopToSession(op, server.sessionId);
      hooks.onClaimed?.(server.version, bound.sessionId ?? undefined);
      await api.createEntry(bound.entry);
      await confirmWithRetry(api, server.version, bound.sessionId ?? undefined);
      return { kind: "done" };
    }
    if (!isOurSession(server, op)) return { kind: "stopped_elsewhere" };
    if (server.intent === "stopping") {
      // Vores eget claim uden svar eller en anden webfanes: det kan ikke ses
      // på rækken. Behold stoppet med brugerens valg, til sessionen er gemt,
      // afløst eller parkeret af cron'en; så afgør næste forsøg det (#1333).
      if (op.claiming && server.intentFrom === "web") {
        throw new RetryLaterError("Timeren er ved at blive stoppet");
      }
      // En anden klient er midt i at stoppe den: den gemmer tiden.
      return { kind: "stopped_elsewhere" };
    }
    if (isResumedSinceStop(server, op)) return { kind: "stop_superseded" };

    hooks.onClaiming?.(server);
    const claim = await api.claimForStop(server.version, sessionId);
    if (!claim.success || claim.version === undefined) {
      // Versionen flyttede sig mellem læsning og claim — læs igen én gang.
      if (claim.reason === "version_mismatch") continue;
      // Et tidligere claim kan være landet imellem: læs rækken igen.
      if (claim.reason === "already_stopping" && op.claiming) continue;
      return { kind: "stopped_elsewhere" };
    }
    // Claimet ramte rækken, vi læste (versions-prædikat): dens id er vores.
    const bound = bindStopToSession(op, claim.sessionId ?? server.sessionId);
    hooks.onClaimed?.(
      claim.version,
      bound.sessionId ?? undefined,
      claim.stopId,
    );
    if (claim.stopId) {
      return finishClaimedStop(api, bound, claim.version, claim.stopId);
    }
    await api.createEntry(bound.entry);
    await confirmWithRetry(api, claim.version, bound.sessionId ?? undefined);
    return { kind: "done" };
  }
  throw new RetryLaterError("Timeren ændrede sig under stop — prøver igen");
}

async function replayStart(
  op: Extract<QueueOp, { kind: "timer.start" }>,
  api: ReplayApi,
): Promise<ReplayOutcome> {
  const result = await api.syncStart({ ...op.payload, clientOpId: op.opId });
  const ownStart = op.payload.startTime;
  if (result.success) {
    // En afspilning (samme nøgle), men rækken bærer nu en ANDEN session:
    // vores blev stoppet et andet sted, og en ny er startet. Versionen hører
    // til den nye, så den må ikke bruges til at stoppe noget på vores vegne.
    const otherSession =
      result.deduplicated &&
      result.startTime !== undefined &&
      !sameStart(result.startTime, ownStart);
    return otherSession
      ? { kind: "done" }
      : {
          kind: "done",
          version: result.version,
          sessionId: result.sessionId ?? undefined,
        };
  }
  if (result.reason === "already_running") {
    // Rækken kører vores egen session: starten landede online, men svaret
    // gik tabt, før den kom i køen (uden nøgle). Det er ingen konflikt.
    if (sameStart(result.runningStartTime, ownStart)) {
      return { kind: "done", version: result.version };
    }
    return {
      kind: "start_conflict",
      otherStart: toMs(result.runningStartTime ?? null),
    };
  }
  // Serverens genopstandelses-guard: starten ligger inde i en post, der
  // allerede er gemt — sessionen er stoppet og gemt et andet sted. Den må
  // hverken startes eller gemmes igen (og der kører ingen anden timer).
  if (result.reason === "stale_start") {
    return { kind: "stopped_elsewhere" };
  }
  // Serveren holder pauset, ugemt tid. Der kører ingen anden timer, så vores
  // tid overlapper ikke og gemmes uklippet.
  if (result.reason === "paused_session" && result.paused) {
    return {
      kind: "start_conflict",
      otherStart: null,
      paused: result.paused,
      version: result.version,
    };
  }
  // stopping_in_progress m.fl.: et stop på en anden enhed er undervejs.
  throw new RetryLaterError(
    `Timerstart afvist midlertidigt (${result.reason ?? "ukendt"})`,
  );
}

/**
 * Har ingen anden ændret sessionen, siden vi så den? Heartbeats fra andre
 * faner flytter kun versionen. Serverens egen auto-pause tæller ikke: den
 * gætter ud fra sidste livstegn, og brugerens pause er den rigtige.
 */
function isUntouched(
  server: ServerTimer,
  op: Extract<QueueOp, { kind: "timer.state" }>,
): boolean {
  if (op.knownVersion !== null && server.version === op.knownVersion) {
    return true;
  }
  if (server.isRunning) return sameStart(server.startTime, op.serverStartTime);
  return (
    server.lastSyncedFrom === SERVER_AUTO_PAUSE_FROM ||
    (op.payload.isRunning && server.baseSeconds === op.payload.baseSeconds)
  );
}

async function replayState(
  op: Extract<QueueOp, { kind: "timer.state" }>,
  api: ReplayApi,
): Promise<ReplayOutcome> {
  const { payload } = op;
  const server = await api.getTimerState();
  const sessionId =
    op.sessionId ??
    (sameStart(server.startTime, op.serverStartTime) ? server.sessionId : null);
  if (!sessionId || server.sessionId !== sessionId) {
    return { kind: "state_superseded" };
  }
  let released = false;
  if (server.intent === "stopping") {
    // Kun fanens eget ubesvarede claim (se `lostClaimVersion`) frigives;
    // ellers er en anden klient ved at stoppe sessionen.
    const own =
      server.intentFrom === "web" &&
      op.lostClaimVersion !== undefined &&
      server.version === op.lostClaimVersion + 1;
    if (!own) return { kind: "state_superseded" };
    const cancel = await api.cancelStop(server.version, sessionId);
    if (!cancel.success) {
      if (cancel.reason === "already_saved") {
        return { kind: "state_superseded" };
      }
      throw new RetryLaterError(
        `Stoppet kunne ikke frigives (${cancel.reason ?? "ukendt"})`,
      );
    }
    released = true;
  }
  // Et tidligere forsøg landede, men svaret gik tabt.
  const landed =
    !!server.isRunning === payload.isRunning &&
    server.baseSeconds === payload.baseSeconds &&
    (!payload.isRunning || sameStart(server.startTime, payload.startTime));
  if (landed && !released) return { kind: "done", version: server.version };
  if (!released && !isUntouched(server, op))
    return { kind: "state_superseded" };

  const result = await api.syncState({
    ...payload,
    elapsedSeconds: payload.baseSeconds,
    sessionId,
    // En kørende række overtages (også fra extensionen); en pauset genoptages.
    isAdoption: payload.isRunning && !!server.isRunning,
    isFreshStart: payload.isRunning && !server.isRunning,
  });
  if (result.success) return { kind: "done", version: result.version };
  if (
    result.reason === "session_mismatch" ||
    result.reason === "stopping_in_progress"
  ) {
    return { kind: "state_superseded" };
  }
  // Rækken skiftede mellem læsning og skrivning: læs den igen næste gang.
  throw new RetryLaterError(
    `Timeren ændrede sig under afspilningen (${result.reason ?? "ukendt"})`,
  );
}

/** Udfør én operation. Kaster ved fejl (klassificeres af `drainQueue`). */
export async function executeOp(
  op: QueueOp,
  api: ReplayApi,
  hooks: ReplayHooks = {},
): Promise<ReplayOutcome> {
  switch (op.kind) {
    case "timer.start":
      return replayStart(op, api);
    case "timer.stop":
      return replayStop(op, api, hooks);
    case "timer.state":
      return replayState(op, api);
    case "time.create":
      // Markeret som afspilning: en aktivitet der er arkiveret eller ikke
      // længere tilladt imens, droppes på serveren i stedet for at give en
      // permanent afvisning af allerede registreret tid (#1418).
      await api.createEntry({ ...op.entry, offlineReplay: true });
      return { kind: "done" };
    case "timer.confirm":
      // Ethvert svar er endeligt: også et afslag betyder, at stoppet ikke
      // længere er rækkens (allerede bekræftet, ryddet eller afløst).
      await api.confirmStop(op.version, op.sessionId ?? undefined, op.stopId);
      return { kind: "done" };
  }
}

/** Minimal store-flade, så dræningen kan testes uden zustand/localStorage. */
export interface QueueStoreLike {
  discardCancelledStart?(opId: string): boolean;
  getItems(): QueueItem[];
  setItems(items: QueueItem[]): void;
  setInFlight(opId: string | null): void;
}

export interface DrainEvent {
  type:
    | "start_conflict"
    | "stopped_elsewhere"
    | "stop_superseded"
    | "state_superseded"
    | "failed";
  item: QueueItem;
  otherStart?: number | null;
  droppedStops?: number;
  paused?: PausedTimer;
  version?: number;
}

export interface DrainResult {
  succeeded: number;
  failed: number;
  /** Stoppede på en forbigående fejl (sandsynligvis offline igen). */
  stopped: boolean;
  events: DrainEvent[];
  /** Sessionsstarter, som en afspillet start fik etableret på serveren. */
  establishedSessions: number[];
}

function replaceItem(
  items: readonly QueueItem[],
  opId: string,
  patch: (i: QueueItem) => QueueItem,
): QueueItem[] {
  return items.map((i) => (i.opId === opId ? patch(i) : i));
}

/**
 * Afspil køen i rækkefølge. Første forbigående fejl stopper dræningen —
 * elementet får backoff og prøves ved næste online-/vågn-signal. Permanente
 * fejl markeres og springes over, så resten ikke blokeres.
 */
export async function drainQueue(
  store: QueueStoreLike,
  /** Fast API, eller ét pr. element (fx bundet til elementets org). */
  api: ReplayApi | ((item: QueueItem) => ReplayApi),
  now: () => number = Date.now,
): Promise<DrainResult> {
  const result: DrainResult = {
    succeeded: 0,
    failed: 0,
    stopped: false,
    events: [],
    establishedSessions: [],
  };

  // Loft mod uendelige løkker, hvis et element af en eller anden grund ikke
  // forlader køens hoved.
  for (let guard = 0; guard < 500; guard++) {
    const item = nextRunnable(store.getItems(), now());
    if (!item) break;
    if (
      item.kind === "timer.start" &&
      store.discardCancelledStart?.(item.opId)
    ) {
      continue;
    }
    store.setInFlight(item.opId);
    try {
      const patchStop = (
        patch: Partial<Extract<QueueOp, { kind: "timer.stop" }>>,
      ) =>
        store.setItems(
          replaceItem(store.getItems(), item.opId, (i) =>
            i.kind === "timer.stop" ? { ...i, ...patch } : i,
          ),
        );
      const boundStop = (sessionId: string | undefined) => {
        const current = store.getItems().find((i) => i.opId === item.opId);
        return current?.kind === "timer.stop"
          ? bindStopToSession(current, sessionId)
          : {};
      };
      const itemApi = typeof api === "function" ? api(item) : api;
      const outcome = await executeOp(item, itemApi, {
        onClaiming: (server) =>
          patchStop({
            ...boundStop(server.sessionId ?? undefined),
            claiming: true,
            claimingFrom: {
              startTime: server.isRunning ? toMs(server.startTime) : null,
              seconds: trackedSeconds(server, now()),
            },
          }),
        onClaimed: (version, sessionId, stopId) =>
          patchStop({
            ...boundStop(sessionId),
            claimedVersion: version,
            stopId,
          }),
      });
      const remaining = store.getItems().filter((i) => i.opId !== item.opId);
      if (outcome.kind === "done") {
        result.succeeded++;
        if (item.kind === "timer.start" && outcome.version !== undefined) {
          store.setItems(
            afterStartApplied(
              remaining,
              item,
              outcome.version,
              outcome.sessionId,
            ),
          );
          result.establishedSessions.push(item.payload.sessionStartTime);
        } else if (
          item.kind === "timer.state" &&
          outcome.version !== undefined
        ) {
          store.setItems(afterStateApplied(remaining, item, outcome.version));
        } else {
          store.setItems(remaining);
        }
      } else if (
        outcome.kind === "start_conflict" &&
        item.kind === "timer.start"
      ) {
        const resolved = afterStartConflict(
          store.getItems(),
          item,
          outcome.otherStart,
        );
        store.setItems(resolved.items);
        result.events.push({
          type: "start_conflict",
          item,
          otherStart: outcome.otherStart,
          droppedStops: resolved.droppedStops,
          paused: outcome.paused,
          version: outcome.version,
        });
      } else if (
        outcome.kind === "state_superseded" ||
        outcome.kind === "stop_superseded"
      ) {
        store.setItems(remaining);
        result.events.push({ type: outcome.kind, item });
      } else {
        // En start der allerede er gemt et andet sted: dens køede stop må
        // ikke gemme samme session igen.
        store.setItems(
          item.kind === "timer.start"
            ? afterStartRejected(remaining, item).filter(
                (i) =>
                  !(
                    i.kind === "timer.stop" &&
                    i.sessionStartTime === item.payload.sessionStartTime
                  ),
              )
            : remaining,
        );
        result.events.push({ type: "stopped_elsewhere", item });
      }
    } catch (error) {
      // Byg på den AKTUELLE kopi — et claim taget undervejs (claimedVersion)
      // skal overleve fejlen, ellers claimes der forfra ved næste forsøg.
      const current =
        store.getItems().find((i) => i.opId === item.opId) ?? item;
      if (isConfirmGivenUp(current, error, now())) {
        store.setItems(store.getItems().filter((i) => i.opId !== item.opId));
        continue;
      }
      const failedItem = afterFailure(current, error, now());
      let items = replaceItem(store.getItems(), item.opId, () => failedItem);
      if (failedItem.failed && item.kind === "timer.start") {
        items = afterStartRejected(items, item);
      }
      store.setItems(items);
      result.failed++;
      if (failedItem.failed) {
        result.events.push({ type: "failed", item: failedItem });
      }
      if (
        error instanceof RetryLaterError ||
        classifyError(error) === "transient"
      ) {
        result.stopped = true;
        break;
      }
    } finally {
      store.setInFlight(null);
    }
  }
  return result;
}
