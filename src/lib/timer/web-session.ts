/**
 * Web-klientens regler for server-udstedte timer-sessioner (fase 1) — rene
 * funktioner, så de kan testes uden React. Se
 * docs/architecture/timer-sessions.md.
 */

/** Sessionens øjebliksbillede fra et vellykket claim (#785). */
export interface ClaimSnapshot {
  sessionId: string | null;
  /** Stoppets id; mangler fra en ældre server under en udrulning (#1340). */
  stopId: string | null;
  projectId: string | null;
  clientId: string | null;
  taskId: string | null;
  description: string;
  /** Sessionens rigtige start (ISO) */
  startedAt: string;
  /** Stoppet slutter ved sidste aktivitet: tiden posten gemmes med */
  stopEnd?: { endAt: string; elapsedSeconds: number };
  /** When the timer was paused (ISO); null if it ran or it is unknown */
  pausedAt: string | null;
}

/**
 * The pause a stop ran into: the timer was paused elsewhere, and this tab still
 * counted. Null if it was not, or if the pause is older than the tab's current
 * run: then the timer was resumed here, and the server has not heard yet.
 * `endTime` is an earlier end picked by the user; the time after it is cut.
 */
export function unseenPause(
  session: { pausedAt?: string | null; pausedSeconds?: number | null },
  runStart: number | null,
  endTime?: number,
): { at: number; seconds: number } | null {
  if (!session.pausedAt || typeof session.pausedSeconds !== "number")
    return null;
  const pausedAt = new Date(session.pausedAt).getTime();
  if (runStart === null || pausedAt < runStart) return null;
  const at = Math.min(pausedAt, endTime ?? pausedAt);
  const cut = Math.round((pausedAt - at) / 1000);
  return { at, seconds: Math.max(0, session.pausedSeconds - cut) };
}

/** Fanens timer: serverens session (hvis kendt) og fanens egen nøgle. */
export interface LocalTimer {
  sessionId: string | null;
  timerKey: string | null;
}

/** Den timer, et stop blev startet for, og claimets id, når det er taget. */
export interface StopTarget extends LocalTimer {
  /** Server-udstedt id på stoppet (#1340); mangler før claimet og offline. */
  stopId?: string | null;
}

/**
 * Er fanens timer stadig den, stoppet blev startet for (#1333, #1340)? Et
 * claim-svar kan lande efter, at afstemningen har adopteret en anden session
 * (B); så må svaret for A hverken skrive A's id og detaljer oven i B eller
 * pause den. Med kendt id afgør id'et. Uden id (tabt svar på starten) afgør
 * fanens egen nøgle, og et id lært imens skal være det, claimet fandt.
 */
export function isStillStopTarget(
  target: LocalTimer,
  local: LocalTimer,
  claimedSessionId?: string | null,
): boolean {
  if (target.sessionId) return local.sessionId === target.sessionId;
  return (
    local.timerKey === target.timerKey &&
    (local.sessionId === null || local.sessionId === claimedSessionId)
  );
}

let stopClaimsInFlight = 0;

/**
 * Markér et stop-claim som undervejs (#1333). Imens kan afstemningen se
 * fanens EGET claim som "stopping", før svaret er her; den må så ikke rydde
 * stopmålets lokale start, for så afviser svaret sin egen session. Kald den
 * returnerede funktion, når svaret er håndteret.
 */
export function beginStopClaim(): () => void {
  stopClaimsInFlight++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    stopClaimsInFlight--;
  };
}

/** Venter fanen på svar på et stop-claim? */
export function isStopClaimInFlight(): boolean {
  return stopClaimsInFlight > 0;
}

/** Et stop-claim, der aldrig fik svar: det kan være landet på serveren. */
export interface LostStopClaim {
  sessionId: string | null;
  /** `expectedVersion` i claimet; et landet claim gav versionen efter. */
  version: number;
}

let lostClaim: LostStopClaim | null = null;

/** Husk (eller glem, med null) claimet, til det er frigivet eller lagt i kø. */
export function setLostStopClaim(claim: LostStopClaim | null): void {
  lostClaim = claim;
}

export function getLostStopClaim(): LostStopClaim | null {
  return lostClaim;
}

/** Versionen i et tabt claim på netop denne session, hvis der er et. */
export function lostClaimVersionFor(
  sessionId: string | null,
): number | undefined {
  return lostClaim?.sessionId === sessionId ? lostClaim.version : undefined;
}

/** Er serverens række i 'stopping' på grund af netop det tabte claim? */
export function isLostClaimLanded(
  claim: LostStopClaim,
  server: {
    intent?: string | null;
    intentFrom?: string | null;
    sessionId?: string | null;
    version?: number;
  },
): boolean {
  return (
    server.intent === "stopping" &&
    server.intentFrom === "web" &&
    server.version === claim.version + 1 &&
    (!claim.sessionId || server.sessionId === claim.sessionId)
  );
}

/** Tolerance for "samme start" (serveren gemmer ms, men ur/afrunding). */
export const OWN_START_TOLERANCE_MS = 1_000;

/**
 * Er serverens kørende session vores EGEN start, der landede selvom svaret
 * gik tabt? Web sender sin lokale starttid ved en ny start, så serverens
 * `startTime` er den samme (±1 s).
 */
export function isOwnLandedStart(
  serverStart: string | number | null | undefined,
  localStart: number | null | undefined,
): boolean {
  if (serverStart === null || serverStart === undefined) return false;
  if (localStart === null || localStart === undefined) return false;
  const s =
    typeof serverStart === "string"
      ? new Date(serverStart).getTime()
      : serverStart;
  if (!Number.isFinite(s)) return false;
  return Math.abs(s - localStart) <= OWN_START_TOLERANCE_MS;
}

/**
 * Svar på en gentaget start (samme clientOpId): kører den session starten
 * oprettede stadig, overtager klienten den ("adopt-own"); ellers er den gemt
 * eller kasseret et andet sted, og den lokale kopi droppes ("drop-local").
 */
export function decideDedupedStart(result: {
  sessionId?: string | null;
  sessionStatus?: string | null;
  sessionCurrent?: boolean;
}): "adopt-own" | "drop-local" {
  const active =
    result.sessionStatus === "running" ||
    result.sessionStatus === "paused" ||
    result.sessionStatus === "stopping";
  return result.sessionId && result.sessionCurrent && active
    ? "adopt-own"
    : "drop-local";
}

/**
 * Review P2-2: en afvisning der siger, at startnøglen aldrig fandt en session
 * (starten nåede ikke serveren). Den lokale tid findes kun hos klienten og må
 * ikke smides væk — den gemmes via offline-stoppet i stedet.
 */
export function startNeverLanded(result: {
  reason?: string;
  startNeverLanded?: boolean;
}): boolean {
  return (
    result.reason === "session_mismatch" && result.startNeverLanded === true
  );
}
