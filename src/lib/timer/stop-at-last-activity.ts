/**
 * "Gem til sidste aktivitet" (web): en timer, der har kørt videre uden en
 * åben fane, gemmes ellers med hele tiden. Fanens inaktivitets-pause
 * (TimerEnhancements) virker kun, mens fanen er åben — en timer startet kl.
 * 04:52 og glemt med fanen lukket stod 55 timer senere stadig og talte.
 *
 * Serverens auto-pause (server-auto-pause.ts) tager de forladte timere, den
 * selv når. Tilbuddet her dækker resten: en timer, serveren (endnu) ikke har
 * pauset, fx fordi cron'en ikke kører, eller fordi mobilens kørsel har 16 t.
 * Ved et langt stop kan brugeren så slutte posten ved sidste aktivitet.
 *
 * Sidste aktivitet er rækkens `lastSyncedAt` FØR denne fane begyndte at sende
 * heartbeats. Fanen kan kun bevise stilhed ud fra det, den selv har set: når
 * en afstemning kl. t viser `lastSyncedAt = s`, har ingen skrevet til timeren
 * i [s, t]. De beviste stilheder gemmes pr. session (SessionRef: det
 * server-udstedte id og segmentets start) i localStorage, så de overlever
 * fanens egne heartbeats
 * (som flytter `lastSyncedAt` til nu), en genindlæsning og et stop fra en
 * anden fane. Sker der noget efter stilheden (ændrede detaljer, en skrivning
 * fra en anden klient end web), eller holder web timeren i live i mere end
 * MAX_ALIVE_AFTER_MS, ryddes sporet (noteServerSync).
 *
 * Begrænsning: klienter, der kun LÆSER timeren (extension og desktop uden at
 * ændre noget, mobilen der viser den), flytter ikke `lastSyncedAt`, og en
 * anden web-fane eller -browser kan ikke skelnes fra fanens egne heartbeats.
 * Derfor er det et tilbud med to valg og aldrig en automatik.
 *
 * Modulet er bevidst frit for React og tRPC.
 */

import { normalizeDetails } from "./heartbeat-version";
import { LONG_TIMER_SECONDS } from "./long-timer-reminder";
import {
  isOwnLandedStart,
  isStillStopTarget,
  type LocalTimer,
} from "./web-session";

export interface Silence {
  /** Serverens `lastSyncedAt` (ms) — sidste kendte skrivning */
  fromMs: number;
  /** Fanens ur, da afstemningen stadig så `fromMs` som seneste skrivning */
  untilMs: number;
}

/**
 * En session, som serveren eller fanen kender den. Fanen kan mangle id'et
 * (ældre række, tabt svar på starten), mens serveren har det; så er segmentets
 * start det fælles kendetegn. En genoptagelse flytter starten.
 */
export interface SessionRef {
  sessionId: string | null;
  startMs: number | null;
}

interface SilenceRecord extends SessionRef {
  silences: Silence[];
  /** Timerens detaljer (projekt, kunde, opgave, tekst), da sporet sidst sås */
  details?: string;
}

type SilenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const SILENCE_STORAGE_KEY = "timetrack:timer-silence";
/** Laveste tilladte autoPauseAfterMinutes — kortere stilhed gemmes ikke */
export const MIN_SILENCE_MS = 15 * 60_000;
/**
 * Så længe må web holde timeren i live efter en stilhed, før stilheden ikke
 * længere er "sidste aktivitet". Der er plads til at åbne fanen, opdage den
 * glemte timer og stoppe den; har fanen været åben længere, kan der være
 * arbejdet, og tilbuddet ville skære den tid fra.
 */
export const MAX_ALIVE_AFTER_MS = 15 * 60_000;
const MAX_SILENCES = 5;

function readRecord(storage: SilenceStorage): SilenceRecord | null {
  try {
    const raw = storage.getItem(SILENCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SilenceRecord;
    if (!Array.isArray(parsed?.silences)) return null;
    return {
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
      startMs: Number.isFinite(parsed.startMs) ? parsed.startMs : null,
      silences: parsed.silences.filter(
        (s) => Number.isFinite(s?.fromMs) && Number.isFinite(s?.untilMs),
      ),
      details: typeof parsed.details === "string" ? parsed.details : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * De beviste stilheder for netop denne session. Kender begge sider id'et,
 * afgør det; ellers starten (±1 s, fanens ur kan være afrundet). Det er kun
 * et opslag til tilbuddet: claimet bindes strengere (bindStop).
 */
export function readSilences(
  storage: SilenceStorage,
  session: SessionRef,
): Silence[] {
  const record = readRecord(storage);
  if (!record) return [];
  const same =
    record.sessionId && session.sessionId
      ? record.sessionId === session.sessionId
      : isOwnLandedStart(record.startMs, session.startMs);
  return same ? record.silences : [];
}

/**
 * En afstemning så serverens timer. Kører den, og er seneste skrivning mindst
 * MIN_SILENCE_MS gammel, gemmes stilheden (samme `fromMs` forlænges). Står
 * timeren ikke og kører (pauset, stoppet, ved at blive stoppet), ryddes
 * sporet: en genoptagelse er en ny grænse, og tiden før den er talt med.
 *
 * Er der sket noget efter en gemt stilhed, er den ikke længere sidste
 * aktivitet, og sporet ryddes: timerens detaljer er ændret (projekt, kunde,
 * opgave, tekst — fra en hvilken som helst klient), eller en anden klient
 * end web har skrevet senere (`lastSyncedFrom`). Fanens egne heartbeats
 * (web, uændrede detaljer) rydder først, når de har holdt timeren i live i
 * mere end MAX_ALIVE_AFTER_MS efter stilheden.
 */
export function noteServerSync(
  storage: SilenceStorage,
  input: {
    session: SessionRef;
    isRunning: boolean;
    lastSyncedAtMs: number | null;
    nowMs: number;
    /** Fingeraftryk af timerens detaljer (projekt, kunde, opgave, tekst) */
    details?: string;
    /** Klienten bag seneste skrivning (web, desktop, mobile, extension) */
    lastSyncedFrom?: string | null;
  },
): void {
  const { sessionId, startMs } = input.session;
  try {
    if (!input.isRunning || (!sessionId && startMs === null)) {
      if (storage.getItem(SILENCE_STORAGE_KEY)) {
        storage.removeItem(SILENCE_STORAGE_KEY);
      }
      return;
    }
    const record = readRecord(storage);
    // En række uden id, der siden har fået et (dovent, sessions.ts), er samme
    // session, når starten er uændret: sporet følger med over på id'et.
    const ours =
      !!record &&
      (record.sessionId && sessionId
        ? record.sessionId === sessionId
        : record.startMs !== null && record.startMs === startMs);
    // Tid før segmentets start (en genoptagelse siden) er allerede talt med
    let silences = ours
      ? record.silences.filter((s) => startMs === null || s.fromMs >= startMs)
      : [];
    const latestFrom = silences.reduce((m, s) => Math.max(m, s.fromMs), 0);
    const detailsChanged =
      silences.length > 0 &&
      input.details !== undefined &&
      record?.details !== undefined &&
      record.details !== input.details;
    const otherClientWrote =
      silences.length > 0 &&
      !!input.lastSyncedFrom &&
      input.lastSyncedFrom !== "web" &&
      input.lastSyncedAtMs !== null &&
      input.lastSyncedAtMs > latestFrom;
    if (detailsChanged || otherClientWrote) silences = [];
    const aliveUntil = input.lastSyncedAtMs ?? 0;
    silences = silences.filter(
      (s) => aliveUntil - s.untilMs <= MAX_ALIVE_AFTER_MS,
    );

    const save = (kept: Silence[]) =>
      storage.setItem(
        SILENCE_STORAGE_KEY,
        JSON.stringify({
          sessionId,
          startMs,
          silences: kept,
          details: input.details ?? (ours ? record.details : undefined),
        } satisfies SilenceRecord),
      );

    const old =
      input.lastSyncedAtMs !== null &&
      input.nowMs - input.lastSyncedAtMs >= MIN_SILENCE_MS;
    if (!old) {
      if (silences.length > 0) save(silences);
      else if (record) storage.removeItem(SILENCE_STORAGE_KEY);
      return;
    }
    const lastSyncedAtMs = input.lastSyncedAtMs as number;
    const same = silences.find((s) => s.fromMs === lastSyncedAtMs);
    if (same) {
      same.untilMs = Math.max(same.untilMs, input.nowMs);
    } else {
      silences.push({ fromMs: lastSyncedAtMs, untilMs: input.nowMs });
    }
    silences.sort((a, b) => a.fromMs - b.fromMs);
    save(silences.slice(-MAX_SILENCES));
  } catch {
    // Uden localStorage tilbydes valget bare ikke (som før).
  }
}

/** Serverens timer, som afstemningen og stoppets friske læsning ser den */
export interface ServerTimerView {
  sessionId?: string | null;
  startTime?: string | number | Date | null;
  isRunning?: boolean | null;
  lastSyncedAt?: string | number | Date | null;
  lastSyncedFrom?: string | null;
  intent?: string | null;
  projectId?: string | null;
  clientId?: string | null;
  taskId?: string | null;
  description?: string | null;
}

function toMs(v: string | number | Date | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const ms = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Serverrækkens session (id + segmentets start) */
function serverSession(server: ServerTimerView): SessionRef {
  return {
    sessionId: server.sessionId ?? null,
    startMs: toMs(server.startTime),
  };
}

/**
 * En serverlæsning noteret i sporet (afstemningen og stoppets kontrol).
 * Midt i et stop noteres intet.
 */
export function noteServerTimer(
  storage: SilenceStorage,
  server: ServerTimerView,
  nowMs: number,
): void {
  if (server.intent === "stopping") return;
  noteServerSync(storage, {
    session: serverSession(server),
    isRunning: !!server.isRunning,
    lastSyncedAtMs: toMs(server.lastSyncedAt),
    nowMs,
    details: JSON.stringify(normalizeDetails(server)),
    lastSyncedFrom: server.lastSyncedFrom ?? null,
  });
}

/**
 * Stoppets sidste kontrol på serverens friske tilstand lige før claimet: er
 * det valgte sluttidspunkt stadig sidste aktivitet i den session, serveren
 * står med? Er der sket noget siden sporet blev læst (projektskift, en
 * skrivning fra desktop/mobil, en ny session, web har holdt timeren i live
 * længe), har noteServerTimer ryddet sporet. At sessionen er brugerens, afgør bindStop. Claimets versionstjek
 * dækker resten frem til selve skrivningen.
 */
export function confirmLastActivity(
  storage: SilenceStorage | null,
  server: ServerTimerView | null | undefined,
  endAtMs: number,
  nowMs: number,
): boolean {
  if (!storage || !server?.isRunning || server.intent === "stopping") {
    return false;
  }
  noteServerTimer(storage, server, nowMs);
  return hasSilenceFrom(storage, serverSession(server), endAtMs);
}

/** Står tidspunktet stadig som en bevist stilhed i sessionens spor? */
export function hasSilenceFrom(
  storage: SilenceStorage | null,
  session: SessionRef,
  fromMs: number,
): boolean {
  if (!storage) return false;
  return readSilences(storage, session).some((s) => s.fromMs === fromMs);
}

export type StopEndDecision =
  | { ask: false }
  | {
      ask: true;
      /** Sidste aktivitet (ms): det foreslåede sluttidspunkt */
      lastActivityMs: number;
    };

/**
 * Skal stoppet tilbyde "Gem til sidste aktivitet"? Kun når sessionen er
 * længere end LONG_TIMER_SECONDS, og fanen har set en stilhed på mere end
 * brugerens `autoPauseAfterMinutes` (null/0 = slået fra). Er der flere, er
 * det den seneste lange stilhed, der tæller.
 */
export function decideStopEnd(input: {
  isRunning: boolean;
  /** Sessionens tid; fanens er højst 24 t (MAX_ELAPSED_SECONDS) */
  elapsedSeconds: number;
  /** Det løbende segments start (seneste genoptagelse) */
  startMs: number | null;
  autoPauseAfterMinutes: number | null;
  silences: readonly Silence[];
  nowMs: number;
}): StopEndDecision {
  if (!input.isRunning) return { ask: false };
  const limit = input.autoPauseAfterMinutes;
  if (!limit || limit <= 0) return { ask: false };
  if (input.elapsedSeconds <= LONG_TIMER_SECONDS) return { ask: false };
  const limitMs = limit * 60_000;
  const latest = input.silences
    .filter((s) => s.untilMs - s.fromMs > limitMs)
    .reduce<Silence | null>(
      (best, s) => (!best || s.fromMs > best.fromMs ? s : best),
      null,
    );
  if (!latest) return { ask: false };
  if (input.nowMs - latest.fromMs <= limitMs) return { ask: false };
  // Sluttidspunktet kan ikke ligge før segmentets start (validateStopEnd)
  if (input.startMs === null || latest.fromMs < input.startMs) {
    return { ask: false };
  }
  return { ask: true, lastActivityMs: latest.fromMs };
}

/** Afviste serveren sluttidspunktet (appCode STOP_END_REJECTED)? */
export function isStopEndRejected(error: unknown): boolean {
  const data = (error as { data?: { appCode?: unknown } | null } | null)?.data;
  return data?.appCode === "STOP_END_REJECTED";
}

interface LocalTimerView extends LocalTimer {
  startTime: number | null;
  baseTime: number;
  startOpId: string | null;
}

/** Fanens session, som sporet slås op med */
export function localSession(
  local: Pick<LocalTimerView, "sessionId" | "startTime">,
): SessionRef {
  return { sessionId: local.sessionId, startMs: local.startTime };
}

/**
 * Den session brugeren trykkede stop på, læst ved klikket. Ud over fanens
 * egen identitet (#1333, #1340) bærer den beviserne, claimet kan bindes med:
 * afstemningen kan lære fanen et id undervejs ud fra en start, der blot
 * ligger tæt på (±1 s), så et id lært efter klikket er ikke et bevis.
 */
export interface StopRequest extends LocalTimer {
  startTime: number | null;
  startOpId: string | null;
}

export function stopRequestOf(
  local: Omit<LocalTimerView, "baseTime">,
): StopRequest {
  return {
    sessionId: local.sessionId,
    timerKey: local.timerKey,
    startTime: local.startTime,
    startOpId: local.startOpId,
  };
}

/** Står fanen stadig med den session, brugeren stoppede? */
export function isStopRequestCurrent(
  request: StopRequest,
  local: LocalTimer,
): boolean {
  return isStillStopTarget(request, local, local.sessionId);
}

/**
 * Hvad skal claimet bindes til, så det kun kan ramme den session, brugeren
 * stoppede? Fælles for bjælken og widgeten. `null` = stop intet.
 *
 * - Kendt id: serveren binder claimet til det.
 * - Ellers startnøglen: serveren finder selv sessionen, starten oprettede.
 * - Ellers (ældre række) skal den friske række bevise det. Dens id er kun
 *   vores, når den kører med præcis vores start: er den pauset, eller er
 *   starten blot tæt på, kan det være en anden session (desktop stoppede A,
 *   startede B og pausede den måske). En fejlet læsning beviser intet.
 * - Har rækken heller intet id, er den fra før sessions-id'erne; hver ny
 *   session får sit ved starten, så den kan ikke være en nyere.
 */
export function bindStop(
  request: StopRequest,
  local: LocalTimer,
  fresh: ServerTimerView | null | undefined,
): { sessionId?: string; sessionOpId?: string } | null {
  if (!isStopRequestCurrent(request, local)) return null;
  if (request.sessionId) return { sessionId: request.sessionId };
  if (request.startOpId) return { sessionOpId: request.startOpId };
  if (!fresh) return null;
  const startMs = toMs(fresh.startTime);
  if (fresh.sessionId) {
    return fresh.isRunning && startMs !== null && startMs === request.startTime
      ? { sessionId: fresh.sessionId }
      : null;
  }
  if (fresh.isRunning && !isOwnLandedStart(startMs, request.startTime)) {
    return null;
  }
  return {};
}

/**
 * Sessionens tid, hvis den slutter `endAtMs`, som serveren regner den
 * (validateStopEnd): tiden før segmentet plus segmentet frem til dér. Ikke ud
 * fra elapsedTime, som højst er 24 t.
 */
export function elapsedUntil(
  local: Pick<LocalTimerView, "startTime" | "baseTime">,
  endAtMs: number,
): number {
  if (local.startTime === null) return local.baseTime;
  return (
    local.baseTime + Math.max(0, Math.floor((endAtMs - local.startTime) / 1000))
  );
}

/** localStorage, når den kan bruges (aldrig på serveren). */
export function browserSilenceStorage(): SilenceStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
