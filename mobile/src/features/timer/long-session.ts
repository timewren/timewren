import type { TimerPersisted } from './timer-logic';
import { computeElapsedSeconds, isSameSession } from './timer-logic';

/**
 * Over denne grænse spørger appen ved stop, om hele tiden skal gemmes (#89).
 *
 * "Jeg glemte at stoppe den" er den hyppigste fejl i tidsregistrering, og en
 * glemt timer natten over ender som en post på 14 t, der kan lande på en
 * faktura eller et klippekort. 8 t er en lang arbejdsdag: under den er en
 * session sandsynligvis rigtig, og ingen skal forstyrres af et ekstra spørgsmål.
 */
export const LONG_SESSION_SECONDS = 8 * 3600;

type SessionTimes = Pick<TimerPersisted, 'startTime' | 'baseSeconds'>;

/** Har den kørende timer passeret grænsen, så stoppet skal spørge først? */
export function isLongSession(state: SessionTimes, now: number = Date.now()): boolean {
  return computeElapsedSeconds(state, now) > LONG_SESSION_SECONDS;
}

function startMillis(state: Pick<TimerPersisted, 'startTime'>): number | null {
  if (!state.startTime)
    return null;
  const ms = new Date(state.startTime).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const MINUTE_MS = 60_000;

/**
 * Det tidligste sluttidspunkt, der kan vælges: første hele minut efter start.
 * Serveren afviser en post, hvis sluttid ikke ligger efter starttiden, så et
 * slut lig start kunne aldrig gemmes.
 */
function earliestEnd(start: number): number {
  return Math.floor(start / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
}

/**
 * Et valgt sluttidspunkt holdt inden for sessionen: efter start (se
 * `earliestEnd`) og aldrig efter nu (tid, der ikke er gået endnu). Et ugyldigt
 * tidspunkt giver `now`, så stoppet altid har et brugbart øjeblik.
 */
export function clampEndAt(state: Pick<TimerPersisted, 'startTime'>, endAt: Date, now: Date): Date {
  const end = endAt.getTime();
  if (!Number.isFinite(end) || startMillis(state) === null)
    return now;
  return new Date(clampToSession(state, end, now.getTime()));
}

/** Sessionens identitet, som den så ud, da spørgsmålet blev stillet. */
export type SessionRef = Pick<TimerPersisted, 'startTime' | 'sessionId'>;

/**
 * Er den kørende timer stadig den session, spørgsmålet gjaldt?
 *
 * Mens arket står åbent, kan web stoppe sessionen og starte en ny, og
 * afstemningen erstatter så den lokale timer. Et svar må kun stoppe den
 * session, det blev givet om. Starttidspunktet er identiteten (som i
 * `isSameSession`); sessions-id'et tæller kun, når begge kender det, for en
 * lokal start får først et id, når serveren har bekræftet den.
 */
export function isSessionRef(ref: SessionRef, state: SessionRef): boolean {
  if (!isSameSession(ref.startTime, state.startTime))
    return false;
  return !ref.sessionId || !state.sessionId || ref.sessionId === state.sessionId;
}

const MINUTE_STEP_MS = 5 * MINUTE_MS;
const HOUR_MS = 3_600_000;

/** Hvad en knap i tidsvælgeren flytter sluttiden med. */
export type EndStep = 'day' | 'hour' | 'minute';

/** Ét tryk i tidsvælgeren: fra hvilket tidspunkt, hvilket trin og hvilken vej. */
export type EndMove = { from: number; step: EndStep; dir: 1 | -1 };

/** Holder et tidspunkt inden for sessionen: efter start, ikke efter `now`. */
function clampToSession(state: Pick<TimerPersisted, 'startTime'>, ms: number, now: number): number {
  const start = startMillis(state);
  const upper = Math.min(ms, now);
  return start === null ? upper : Math.min(now, Math.max(earliestEnd(start), upper));
}

/**
 * Tidsvælgerens udgangspunkt: det øjeblik, arket blev åbnet, rundet ned til
 * hele minutter. Vælgeren arbejder på et rigtigt øjeblik, ikke på en dag plus
 * et klokkeslæt: ved skift til vintertid findes 02:30 to gange, og standarden
 * skal være den forekomst, brugeren faktisk stod i.
 */
export function defaultEndAt(state: Pick<TimerPersisted, 'startTime'>, openedAt: Date): number {
  const opened = openedAt.getTime();
  return clampToSession(state, Math.floor(opened / MINUTE_MS) * MINUTE_MS, opened);
}

/**
 * Flyt sluttiden ét trin frem (`dir` = 1) eller tilbage (-1), holdt inden for
 * sessionen.
 *
 * - `hour`: én rigtig time. Ved skift til vintertid går man derfor gennem
 *   begge forekomster af 02:xx og kan vælge den rigtige.
 * - `minute`: til de næste hele 5 minutter i den retning (09:07 → 09:10 / 09:05).
 * - `day`: samme klokkeslæt dagen før eller efter, så enhver dag i sessionen
 *   kan nås, uanset hvor længe timeren har kørt.
 */
export function stepEndAt(state: Pick<TimerPersisted, 'startTime'>, { from, step, dir }: EndMove, now: Date): number {
  let next: number;
  if (step === 'hour') {
    next = from + dir * HOUR_MS;
  }
  else if (step === 'minute') {
    next = dir > 0
      ? Math.floor(from / MINUTE_STEP_MS) * MINUTE_STEP_MS + MINUTE_STEP_MS
      : Math.ceil(from / MINUTE_STEP_MS) * MINUTE_STEP_MS - MINUTE_STEP_MS;
  }
  else {
    const d = new Date(from);
    d.setDate(d.getDate() + dir);
    next = d.getTime();
  }
  return clampToSession(state, next, now.getTime());
}

/** Kan sluttiden flyttes i den retning, eller står den allerede ved grænsen? */
export function canStepEndAt(state: Pick<TimerPersisted, 'startTime'>, { from, dir }: Omit<EndMove, 'step'>, now: Date): boolean {
  if (dir > 0)
    return from < now.getTime();
  const start = startMillis(state);
  return start === null || from > earliestEnd(start);
}

function sameLocalClock(a: Date, b: Date): boolean {
  return a.getDate() === b.getDate() && a.getHours() === b.getHours() && a.getMinutes() === b.getMinutes();
}

/**
 * Findes det lokale klokkeslæt to gange samme dag (skift til vintertid), og
 * er det her den første eller anden forekomst? `null` for et almindeligt
 * klokkeslæt.
 */
export function clockOccurrence(ms: number): 'first' | 'second' | null {
  const here = new Date(ms);
  if (sameLocalClock(here, new Date(ms + HOUR_MS)))
    return 'first';
  if (sameLocalClock(here, new Date(ms - HOUR_MS)))
    return 'second';
  return null;
}
