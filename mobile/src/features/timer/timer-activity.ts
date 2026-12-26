import type { TimerPersisted } from './timer-logic';
import { withActivity } from '~/features/activity-types/activity-logic';
import { lastUsedActivity, saveLastUsedActivity } from '~/features/activity-types/last-used';
import { getItem, removeItem, setItem } from '~/lib/storage';

/**
 * Aktiviteten på den kørende timer. `timerSync` kender ikke aktiviteter
 * (web holder dem også kun i klienten og sætter dem ved gem), så valget
 * ligger lokalt, bundet til sessionens starttidspunkt. En anden session
 * (startet på web, eller en ny start her) arver det derfor aldrig ved en fejl.
 */
const KEY = 'timer-activity';

type Stored = { startTime: string; activityTypeId: string | null };

export function setTimerActivity(startTime: string | null, activityTypeId: string | null): void {
  if (!startTime)
    return;
  void setItem<Stored>(KEY, { startTime, activityTypeId });
}

export function clearTimerActivity(): void {
  void removeItem(KEY);
}

/**
 * Aktiviteten for sessionen: det eksplicitte valg, hvis det hører til netop
 * denne start, ellers den sidst brugte på projektet (som web forvælger).
 * Serveren dropper selv en type, projektet ikke (længere) tillader, når
 * posten kommer fra timeren, så et gammelt valg kan aldrig spærre et gem.
 */
export function timerActivityFor(state: Pick<TimerPersisted, 'startTime' | 'projectId'>): string | null {
  return timerActivityChoice(state).activityTypeId;
}

/** Brugerens eget valg for netop denne session (også «Ingen aktivitet»), ellers undefined. */
function explicitChoice(state: Pick<TimerPersisted, 'startTime'>): Stored | undefined {
  const stored = getItem<Stored>(KEY);
  return stored && state.startTime && stored.startTime === state.startTime ? stored : undefined;
}

/**
 * Sessionens aktivitet, fastholdt i det øjeblik posten bygges. Samme valg
 * bruges til posten og til «sidst brugt», så et valg, brugeren ændrer, mens
 * `time.create` venter, aldrig bliver husket for en post, det ikke kom med i.
 */
export type TimerActivityChoice = {
  projectId: TimerPersisted['projectId'];
  activityTypeId: string | null;
  /** Brugerens eget valg for sessionen (også «Ingen aktivitet»). */
  explicit: boolean;
};

export function timerActivityChoice(state: Pick<TimerPersisted, 'startTime' | 'projectId'>): TimerActivityChoice {
  const explicit = explicitChoice(state);
  return {
    projectId: state.projectId,
    activityTypeId: explicit ? explicit.activityTypeId : lastUsedActivity(state.projectId),
    explicit: explicit !== undefined,
  };
}

/**
 * Tidspostens input med sessionens aktivitet. Rører ikke «sidst brugt»: det
 * gør `rememberTimerActivity`, når posten faktisk er gemt eller lagt i køen.
 */
export function withTimerActivity<T extends object>(input: T, choice: TimerActivityChoice): T & { activityTypeId?: string } {
  return withActivity(input, choice.activityTypeId);
}

/**
 * Valget for en post, et tidligere stop allerede gemte: postens egen
 * aktivitet, ikke det valg, timeren viser nu. Brugeren kan have skiftet
 * aktivitet, efter posten blev oprettet, og det valg kom aldrig med i posten.
 *
 * Er posten siden flyttet til et andet projekt (fx på web), huskes intet:
 * web kan have ryddet en type, det nye projekt ikke tillader, og det må ikke
 * slette timerprojektets forvalg.
 */
export function savedEntryChoice(
  choice: TimerActivityChoice,
  entry: { projectId?: string | null; activityTypeId?: string | null },
): TimerActivityChoice {
  if ((entry.projectId ?? null) !== choice.projectId)
    return { ...choice, activityTypeId: null, explicit: false };
  return { ...choice, activityTypeId: entry.activityTypeId ?? null };
}

/**
 * Husk sessionens aktivitet som sidst brugt på projektet. Kaldes først, når
 * posten er oprettet eller køet: afviser serveren oprettelsen, og brugeren
 * kasserer timeren, må et «Ingen aktivitet» ikke have slettet projektets
 * forrige valg uden en post at vise for det.
 *
 * Et udtrykkeligt «Ingen aktivitet» huskes også (som ved manuel
 * registrering), ellers bliver den forrige aktivitet forvalgt igen næste gang.
 */
export function rememberTimerActivity(choice: TimerActivityChoice): void {
  if (choice.explicit || choice.activityTypeId)
    saveLastUsedActivity(choice.projectId, choice.activityTypeId);
}
