import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "@/lib/trpc/routers";

/**
 * Offline-kø (#703) — ren logik, ingen React og ingen I/O.
 *
 * Timerstart, timerstop og oprettelse af tidsposter, der sker under et kort
 * netudfald, lægges i en persistent kø og afspilles i rækkefølge, når nettet
 * er tilbage. Hver operation har en klient-genereret idempotensnøgle (`opId`),
 * som serveren bruger til at genkende en afspilning: samme operation to gange
 * giver én effekt.
 *
 * Designet står i docs/offline-koe.md.
 */

/** Event der fortæller timer-synken, at køen er tømt og den må tage over. */
export const OFFLINE_QUEUE_DRAINED_EVENT = "offline-queue-drained";

export type CreateEntryInput = inferRouterInputs<AppRouter>["time"]["create"];

/** Øjebliksbillede af timeren, da den blev startet uden net. */
export interface TimerStartPayload {
  startTime: number;
  sessionStartTime: number;
  elapsedSeconds: number;
  baseSeconds: number;
  projectId: string | null;
  clientId: string | null;
  taskId: string | null;
  description: string;
  /**
   * Må starten ikke erstatte en pause på serveren? Falsk, når den genoptager
   * en ældre pause uden id. Mangler på elementer lagt i køen før.
   */
  refusePaused?: boolean;
  /** Pauset session, brugeren kasserede før starten: den må erstattes. */
  discardsSessionId?: string;
}

/** Pausen på serveren, som en start blev afvist af (`paused_session`). */
export interface PausedTimer {
  sessionId: string | null;
  seconds: number;
  projectId: string | null;
  clientId: string | null;
  taskId: string | null;
  description: string;
}

/**
 * Sessionen, som brugeren satte den uden net: pauset (startTime null) eller
 * genoptaget. Kun den seneste tilstand betyder noget for serveren, så der er
 * højst ét ventende element pr. session.
 */
export interface TimerStatePayload {
  isRunning: boolean;
  /** Tidspunktet for genoptagelsen; null på pause. */
  startTime: number | null;
  sessionStartTime: number;
  /** Optjent tid før `startTime` (hele tiden på en pause). */
  baseSeconds: number;
  projectId: string | null;
  clientId: string | null;
  taskId: string | null;
  description: string;
  /** Detaljerne er dem, serveren sidst viste: behold rækkens nyere. */
  keepDetails: boolean;
}

export interface StopOrigin {
  startTime: number | null;
  seconds: number;
  /**
   * Rækkens version, som fanen kendte den ved stoppet. Er den uændret, har
   * ingen genoptaget timeren, uanset om serveren har set fanens egen start
   * eller pause. Mangler, når rækken er læst lige før køens claim.
   */
  version?: number | null;
}

export type QueueOp =
  | {
      kind: "timer.state";
      opId: string;
      sessionId: string | null;
      /** Rækkens start og version, som vi så dem før ændringen. */
      serverStartTime: number | null;
      knownVersion: number | null;
      /** Som på `timer.stop`: et ubesvaret claim, der kan være landet. */
      lostClaimVersion?: number;
      payload: TimerStatePayload;
    }
  | {
      kind: "timer.start";
      opId: string;
      payload: TimerStartPayload;
    }
  | {
      kind: "timer.stop";
      opId: string;
      /** Sessionens oprindelige start — binder stoppet til sin start i køen. */
      sessionStartTime: number | null;
      /** Rækkens `startTime`, som serveren sidst fik den fra os. */
      serverStartTime: number | null;
      /**
       * Server-udstedt id på den stoppede session (#1333). Claim og confirm
       * lander kun på netop den. Mangler på elementer lagt i køen før.
       */
      sessionId?: string | null;
      /** Rækkens version, som vi sidst så den (før nettet forsvandt). */
      knownVersion: number | null;
      /**
       * Kender serveren sessionen? Nej, når starten selv ligger i køen: så
       * gemmes posten direkte, og serverens timer røres ikke (den kan tilhøre
       * en anden enhed).
       */
      serverKnown: boolean;
      /** Sat lige før claimet sendes — et tabt svar efterlader os ellers blinde. */
      claiming?: boolean;
      /**
       * Versionen i et online-claim, der aldrig fik svar. Landede det, står
       * rækken i 'stopping' på netop versionen efter, og claimet er vores.
       */
      lostClaimVersion?: number;
      /**
       * Timeren, som den stod, da brugeren stoppede den, og siden rækken, som
       * den stod, da køen sendte sit claim: starten (null på pause) og tiden
       * på den. Har den siden fået mere tid, er sessionen genoptaget, og
       * stoppet gælder ikke længere. Mangler på elementer fra før.
       */
      claimingFrom?: StopOrigin;
      /** Sat når claimet er taget — beviset på, at retten til at gemme er vores. */
      claimedVersion?: number;
      /**
       * Claimets server-udstedte id (#1340): gem og confirm gælder netop det.
       * Mangler på elementer claimet før, og når svaret på claimet gik tabt.
       */
      stopId?: string;
      /** Posten, der gemmes. `clientEntryId` er altid `opId`. */
      entry: CreateEntryInput;
    }
  | {
      kind: "time.create";
      opId: string;
      entry: CreateEntryInput;
    }
  | {
      /** Posten er gemt; serveren har endnu ikke svaret på `confirmStop`. */
      kind: "timer.confirm";
      /** Stoppets id: et stop bekræftes højst ét sted i køen. */
      opId: string;
      stopId: string;
      sessionId: string | null;
      version: number;
    };

export type QueueItem = QueueOp & {
  /** Epoch-ms for enqueue. */
  createdAt: number;
  attempts: number;
  /** Første mislykkede forsøg (epoch-ms). Mangler på ældre elementer. */
  firstFailedAt?: number;
  /** Sidste forsøg blev afvist, fordi login er udløbet. */
  loginRequired?: boolean;
  lastError: string | null;
  /** Prøv ikke igen før (epoch-ms). */
  nextAttemptAt: number;
  /** Permanent afvist — springes over, kræver brugerens valg. */
  failed: boolean;
  /**
   * Den org, brugeren var i, da operationen blev lagt i køen. Afspilningen
   * sker i den org, også efter et orgskift. Mangler på ældre elementer
   * (afspilles så i den aktive org som før).
   */
  orgId?: string | null;
};

const BASE_DELAY_MS = 2_000;
export const MAX_DELAY_MS = 5 * 60_000;
/** Så længe må et element fejle, før brugeren får "Prøv igen" / "Kassér". */
export const STUCK_AFTER_MS = 60 * 60_000;
/** Så længe har fanens eget `confirmStop` til at få svar, før køen sender det. */
export const CONFIRM_REPLY_MS = 10_000;
/** Ældre versioner opgav forbigående fejl efter så mange forsøg. */
const LEGACY_MAX_ATTEMPTS = 8;

/** Eksponentiel backoff: 2 s, 4 s, 8 s … (loft 5 min). */
export function backoffDelay(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(BASE_DELAY_MS * 2 ** (attempts - 1), MAX_DELAY_MS);
}

function withKey(op: QueueOp): QueueOp {
  // Posten bærer altid operationens nøgle, så serveren kan genkende den.
  if (op.kind !== "timer.stop" && op.kind !== "time.create") return op;
  return { ...op, entry: { ...op.entry, clientEntryId: op.opId } };
}

/** Stoppets øjebliksbillede, når rækken i mellemtiden har fået `version`. */
function withOriginVersion(
  stop: Extract<QueueOp, { kind: "timer.stop" }>,
  version: number | null,
): Pick<typeof stop, "claimingFrom"> {
  return stop.claimingFrom
    ? { claimingFrom: { ...stop.claimingFrom, version } }
    : {};
}

function isSameLocalSession(
  a: QueueOp,
  b: Extract<QueueOp, { kind: "timer.state" | "timer.stop" }>,
): boolean {
  if (a.kind !== "timer.state" && a.kind !== "timer.stop") return false;
  if (a.sessionId && b.sessionId) return a.sessionId === b.sessionId;
  const start = (op: typeof a) =>
    op.kind === "timer.state"
      ? op.payload.sessionStartTime
      : op.sessionStartTime;
  return start(a) !== null && start(a) === start(b);
}

/** Hører elementet til sessionen, denne start begyndte? */
function isStateOf(
  item: QueueOp,
  start: Extract<QueueOp, { kind: "timer.start" }>,
): item is Extract<QueueOp, { kind: "timer.state" }> {
  return (
    item.kind === "timer.state" &&
    item.payload.sessionStartTime === start.payload.sessionStartTime
  );
}

/**
 * Læg en operation i køen.
 *
 * - samme `opId` to gange → ingen ændring
 * - en start for en session, der allerede har en start i køen → ingen ændring
 * - et stop, hvis start stadig ligger i køen (og ikke er undervejs til
 *   serveren) → starten fjernes, og stoppet gemmer kun posten. Serveren har
 *   aldrig set sessionen, så der er ingen timer at stoppe — og en afspillet
 *   start efterfulgt af et stop ville bare blinke en timer frem på de andre
 *   enheder.
 * - en pause eller genoptagelse oven på en, der venter → den nye erstatter den,
 *   og et stop fjerner den: posten har allerede den rigtige tid
 */
export function enqueueOp(
  items: readonly QueueItem[],
  op: QueueOp,
  now: number,
  inFlightOpId: string | null = null,
  orgId: string | null = null,
): QueueItem[] {
  if (items.some((i) => i.opId === op.opId)) return [...items];

  let next = [...items];
  let toAdd = withKey(op);

  if (toAdd.kind === "timer.start") {
    const sessionStart = toAdd.payload.sessionStartTime;
    if (
      next.some(
        (i) =>
          i.kind === "timer.start" &&
          i.payload.sessionStartTime === sessionStart,
      )
    ) {
      return next;
    }
  }

  if (toAdd.kind === "timer.state") {
    const added = toAdd;
    const waiting = next.find(
      (i) =>
        i.kind === "timer.state" &&
        !i.failed &&
        i.opId !== inFlightOpId &&
        isSameLocalSession(i, added),
    );
    if (waiting) {
      return next.map((i) =>
        i === waiting && i.kind === "timer.state"
          ? {
              ...i,
              payload: added.payload,
              lostClaimVersion: added.lostClaimVersion ?? i.lostClaimVersion,
              nextAttemptAt: 0,
            }
          : i,
      );
    }
  }

  if (toAdd.kind === "timer.stop") {
    const stop = toAdd;
    const waiting = next.find(
      (i) =>
        i.kind === "timer.state" &&
        i.opId !== inFlightOpId &&
        isSameLocalSession(i, stop),
    );
    if (waiting?.kind === "timer.state") {
      next = next.filter((i) => i !== waiting);
      // Serveren har aldrig set pausen: den kender stadig starten fra før
      toAdd = {
        ...stop,
        serverStartTime: waiting.serverStartTime ?? stop.serverStartTime,
        knownVersion: waiting.knownVersion ?? stop.knownVersion,
        ...withOriginVersion(stop, waiting.knownVersion ?? stop.knownVersion),
        // Efter en genindlæsning kender kun pausen det ubesvarede claim
        ...(stop.lostClaimVersion === undefined &&
          waiting.lostClaimVersion !== undefined && {
            claiming: true,
            lostClaimVersion: waiting.lostClaimVersion,
          }),
      };
    }
  }

  if (toAdd.kind === "timer.stop" && toAdd.sessionStartTime !== null) {
    const sessionStart = toAdd.sessionStartTime;
    const pendingStart = next.find(
      (i) =>
        i.kind === "timer.start" &&
        !i.failed &&
        i.opId !== inFlightOpId &&
        i.payload.sessionStartTime === sessionStart,
    );
    if (pendingStart) {
      next = next.filter((i) => i.opId !== pendingStart.opId);
      toAdd = { ...toAdd, serverKnown: false };
    }
  }

  next.push({
    ...toAdd,
    createdAt: now,
    attempts: 0,
    lastError: null,
    nextAttemptAt: toAdd.kind === "timer.confirm" ? now + CONFIRM_REPLY_MS : 0,
    failed: false,
    orgId,
  });
  return next;
}

/**
 * Næste element, der må køre nu — strengt i rækkefølge.
 *
 * Et element i backoff blokerer resten: et stop må aldrig overhale sin start,
 * og en post må ikke overhale den timer, den kom fra. Permanent fejlede
 * elementer springes over (de venter på brugeren og må ikke låse køen).
 */
export function nextRunnable(
  items: readonly QueueItem[],
  now: number,
): QueueItem | null {
  const head = items.find((i) => !i.failed);
  if (!head) return null;
  return head.nextAttemptAt <= now ? head : null;
}

/** Hvornår skal køen vågne igen (første ventende element i backoff)? */
export function nextWakeupAt(
  items: readonly QueueItem[],
  now: number,
): number | null {
  const head = items.find((i) => !i.failed);
  if (!head || head.nextAttemptAt <= now) return null;
  return head.nextAttemptAt;
}

export function pendingCount(items: readonly QueueItem[]): number {
  return items.filter((i) => !i.failed).length;
}

export function failedCount(items: readonly QueueItem[]): number {
  return items.filter((i) => i.failed).length;
}

/** Venter fanens første `confirmStop` stadig på svar? Det vises ikke. */
export function isAwaitingFirstReply(item: QueueItem): boolean {
  return item.kind === "timer.confirm" && item.attempts === 0;
}

/**
 * Har elementet fejlet i over en time? Det prøves stadig igen. En bekræftelse
 * kan ikke kasseres af brugeren: tiden er gemt (se `isConfirmGivenUp`).
 */
export function isStuck(item: QueueItem, now: number): boolean {
  return (
    item.kind !== "timer.confirm" &&
    !item.failed &&
    item.firstFailedAt !== undefined &&
    now - item.firstFailedAt >= STUCK_AFTER_MS
  );
}

export type ErrorKind = "permanent" | "transient";

const PERMANENT_CODES = new Set([
  "BAD_REQUEST",
  "FORBIDDEN",
  "NOT_FOUND",
  "UNPROCESSABLE_CONTENT",
  "PARSE_ERROR",
  "CONFLICT",
  "PRECONDITION_FAILED",
]);

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const data = (error as { data?: { code?: unknown } }).data;
  return typeof data?.code === "string" ? data.code : undefined;
}

/**
 * Permanent = serveren afviste indholdet (validering, adgang, låst periode).
 * Alt andet — netværk, 5xx, udløbet session — er forbigående og prøves igen.
 */
export function classifyError(error: unknown): ErrorKind {
  const code = errorCode(error);
  return code && PERMANENT_CODES.has(code) ? "permanent" : "transient";
}

/**
 * Døde kaldet, fordi forbindelsen var væk (og ikke fordi serveren svarede)?
 * Kun de kald må lægges i køen i stedet for at vise en fejl.
 */
export function isNetworkError(error: unknown): boolean {
  if (errorCode(error)) return false;
  const message =
    error instanceof Error
      ? `${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}`
      : String(error);
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|err_internet_disconnected|offline/i.test(
    message,
  );
}

/**
 * Fik kaldet intet svar fra vores server? Forbindelsen døde, eller en proxy
 * svarede i stedet (fx mens serveren genstarter). Kaldet kan være landet.
 */
export function gotNoServerReply(error: unknown): boolean {
  if (isNetworkError(error)) return true;
  return (
    error instanceof Error &&
    error.name === "TRPCClientError" &&
    !errorCode(error)
  );
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

/** Ny tilstand for et element efter et mislykket forsøg. */
export function afterFailure(
  item: QueueItem,
  error: unknown,
  now: number,
): QueueItem {
  const attempts = item.attempts + 1;
  // Kun en afvisning af indholdet er endelig. Alt andet prøves igen, til det
  // lykkes: et langt udfald må ikke koste brugeren tiden.
  const failed = classifyError(error) === "permanent";
  return {
    ...item,
    attempts,
    firstFailedAt: item.firstFailedAt ?? now,
    loginRequired: errorCode(error) === "UNAUTHORIZED",
    lastError: describeError(error),
    failed,
    nextAttemptAt: failed
      ? Number.MAX_SAFE_INTEGER
      : now + backoffDelay(attempts),
  };
}

/**
 * Skal en bekræftelse opgives? Ja, når serveren har svaret, at den ikke vil
 * have den, eller har svaret med fejl i en time. Oprydnings-cron'en har da
 * ryddet rækken, og køen må ikke stå og vente. Udløbet login og intet svar
 * tæller ikke.
 */
export function isConfirmGivenUp(
  item: QueueItem,
  error: unknown,
  now: number,
): boolean {
  const code = errorCode(error);
  if (item.kind !== "timer.confirm" || !code || code === "UNAUTHORIZED") {
    return false;
  }
  return (
    classifyError(error) === "permanent" ||
    now - (item.firstFailedAt ?? now) >= STUCK_AFTER_MS
  );
}

/** "Prøv igen" på et fejlet element: nulstil, behold pladsen i køen. */
export function resetForRetry(item: QueueItem): QueueItem {
  return {
    ...item,
    attempts: 0,
    firstFailedAt: undefined,
    loginRequired: false,
    lastError: null,
    failed: false,
    nextAttemptAt: 0,
  };
}

/**
 * Forbindelsen eller login er tilbage: glem ventetiden. Elementer, en ældre
 * version opgav på en forbigående fejl, kommer med igen.
 */
export function retryNow(items: readonly QueueItem[]): QueueItem[] {
  return items.map((i) => {
    if (!i.failed) return i.nextAttemptAt > 0 ? { ...i, nextAttemptAt: 0 } : i;
    const givenUp =
      i.firstFailedAt === undefined && i.attempts >= LEGACY_MAX_ATTEMPTS;
    return givenUp ? resetForRetry(i) : i;
  });
}

/**
 * "Kassér": fjern det, der er afvist eller har siddet fast i over en time.
 * Elementer, der blot venter bag det, bliver.
 */
export function discardUnsendable(
  items: readonly QueueItem[],
  now: number,
): QueueItem[] {
  const gone = items.filter((i) => i.failed || isStuck(i, now));
  let next = items.filter((i) => !gone.includes(i));
  for (const item of gone) {
    if (item.kind === "timer.start") next = afterStartRejected(next, item);
  }
  return next;
}

/**
 * Starten er landet: et stop for samme session, der blev lagt i køen mens
 * starten var undervejs, skal claime den version, starten gav — ellers
 * kan det ikke genkende rækken som sin egen. Det får også sessionens id, så
 * claim og confirm kun lander på netop den (#1333).
 */
export function afterStartApplied(
  items: readonly QueueItem[],
  start: Extract<QueueOp, { kind: "timer.start" }>,
  version: number,
  sessionId?: string,
): QueueItem[] {
  return items.map((i) =>
    isStateOf(i, start)
      ? {
          ...i,
          sessionId: i.sessionId ?? sessionId ?? null,
          serverStartTime: start.payload.startTime,
          knownVersion: version,
        }
      : i.kind === "timer.stop" &&
          i.sessionStartTime === start.payload.sessionStartTime
        ? bindStopToSession(
            {
              ...i,
              ...withOriginVersion(i, version),
              knownVersion: version,
              serverStartTime: start.payload.startTime,
              serverKnown: true,
            },
            sessionId,
          )
        : i,
  );
}

/**
 * Pausen eller genoptagelsen er landet: det, der blev lagt i køen for samme
 * session imens, skal kende rækken, som den ser ud nu.
 */
export function afterStateApplied(
  items: readonly QueueItem[],
  applied: Extract<QueueOp, { kind: "timer.state" }>,
  version: number,
): QueueItem[] {
  return items.map((i) =>
    (i.kind === "timer.state" || i.kind === "timer.stop") &&
    isSameLocalSession(i, applied)
      ? {
          ...i,
          ...(i.kind === "timer.stop" && withOriginVersion(i, version)),
          knownVersion: version,
          serverStartTime: applied.payload.startTime,
        }
      : i,
  );
}

/**
 * Giv et stop uden id sessionens server-udstedte id (#1333): claim og
 * confirm lander så kun på den, og posten bærer det også, så et nyt forsøg
 * efter en fejl finder posten, hvis en anden klient har gemt sessionen
 * imens (time.create slår op på sessionen). Et id, stoppet har, beholdes —
 * og gives også til en post, der mangler det (elementer fra før #1333).
 */
export function bindStopToSession<
  T extends Extract<QueueOp, { kind: "timer.stop" }>,
>(stop: T, sessionId: string | null | undefined): T {
  const bound = stop.sessionId ?? sessionId;
  if (!bound || (stop.sessionId && stop.entry.timerSessionId)) return stop;
  return {
    ...stop,
    sessionId: bound,
    entry: stop.entry.timerSessionId
      ? stop.entry
      : { ...stop.entry, timerSessionId: bound },
  };
}

/**
 * Starten kom aldrig ind (permanent afvist): et stop for samme session må så
 * ikke lede efter den på serveren — det ville erklære den "stoppet et andet
 * sted" og tabe tiden. Stoppet gemmer i stedet kun posten.
 */
export function afterStartRejected(
  items: readonly QueueItem[],
  start: Extract<QueueOp, { kind: "timer.start" }>,
): QueueItem[] {
  return items
    .filter((i) => !isStateOf(i, start))
    .map((i) =>
      i.kind === "timer.stop" &&
      i.sessionStartTime === start.payload.sessionStartTime
        ? { ...i, serverKnown: false }
        : i,
    );
}

/**
 * Klip en post, så den slutter `clipAt` (epoch-ms). Bruges ved konflikt: en
 * offline-session, der overlapper en timer startet på en anden enhed, må kun
 * tælle tiden FØR den anden timer startede — én kørende timer pr. bruger.
 * Returnerer null, når der ikke er noget tilbage.
 */
export function clipEntry(
  entry: CreateEntryInput,
  sessionStart: number,
  clipAt: number,
): CreateEntryInput | null {
  const available = (clipAt - sessionStart) / 3_600_000;
  if (!(available > 0)) return null;
  const hours = Math.max(
    0.01,
    Math.round(Math.min(entry.hours, available) * 100) / 100,
  );
  const endTime = entry.endTime
    ? new Date(
        Math.min(new Date(entry.endTime).getTime(), clipAt),
      ).toISOString()
    : entry.endTime;
  return { ...entry, hours, endTime };
}

/**
 * Konflikt på en køet start: en anden enhed fik en timer i gang, mens vi var
 * offline. Efter timer-sync-arkitekturen vinder den kørende timer på serveren.
 * Vores session tabes ikke, men den må ikke overlappe: et stop for samme
 * session i køen bliver til en ren oprettelse, klippet til det øjeblik den
 * anden timer startede. Er der intet tilbage, fjernes stoppet.
 */
export function afterStartConflict(
  items: readonly QueueItem[],
  start: Extract<QueueOp, { kind: "timer.start" }>,
  otherStart: number | null,
): { items: QueueItem[]; droppedStops: number } {
  const sessionStart = start.payload.sessionStartTime;
  let droppedStops = 0;
  const next: QueueItem[] = [];
  for (const item of items) {
    if (item.opId === start.opId || isStateOf(item, start)) continue;
    if (item.kind === "timer.stop" && item.sessionStartTime === sessionStart) {
      const clipped =
        otherStart === null
          ? item.entry
          : clipEntry(item.entry, sessionStart, otherStart);
      if (!clipped) {
        droppedStops++;
        continue;
      }
      next.push({ ...item, serverKnown: false, entry: clipped });
      continue;
    }
    next.push(item);
  }
  return { items: next, droppedStops };
}

export interface StatusInput {
  online: boolean;
  pending: number;
  failed: number;
  /** Heraf ventende, der har fejlet i over en time. */
  stuck?: number;
  loginRequired?: boolean;
  syncing: boolean;
  /** Er der netop synkroniseret (vises kort)? */
  justSynced: boolean;
}

export type StatusTone = "offline" | "pending" | "error" | "ok";

export type StatusKind =
  | "offline"
  | "offlinePending"
  | "failed"
  | "loginRequired"
  | "syncing"
  | "stuck"
  | "waiting"
  | "synced";

/** Status-chippens slags og tone — null betyder: vis ingenting. */
export function queueStatus(
  input: StatusInput,
): { kind: StatusKind; tone: StatusTone } | null {
  if (!input.online) {
    return {
      kind: input.pending > 0 ? "offlinePending" : "offline",
      tone: "offline",
    };
  }
  if (input.failed > 0) return { kind: "failed", tone: "error" };
  if (input.pending > 0) {
    if (input.syncing) return { kind: "syncing", tone: "pending" };
    if (input.loginRequired) return { kind: "loginRequired", tone: "error" };
    return input.stuck
      ? { kind: "stuck", tone: "error" }
      : { kind: "waiting", tone: "pending" };
  }
  return input.justSynced ? { kind: "synced", tone: "ok" } : null;
}
