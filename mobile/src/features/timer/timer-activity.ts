import type { TimerPersisted } from './timer-logic';
import type { ActivityPicker } from '~/features/activity-types/activity-logic';
import { defaultActivity, isActivityAllowed, withActivity } from '~/features/activity-types/activity-logic';
import { lastUsedActivity, saveLastUsedActivity } from '~/features/activity-types/last-used';
import { getItem, removeItem, setItem } from '~/lib/storage';

/**
 * Aktiviteten på den kørende timer. `timerSync` kender ikke aktiviteter
 * (web holder dem også kun i klienten og sætter dem ved gem), så valget
 * ligger lokalt, bundet til sessionens starttidspunkt. En anden session
 * (startet på web, eller en ny start her) arver det derfor aldrig ved en fejl.
 */
const KEY = 'timer-activity';

type Stored = {
  startTime: string;
  activityTypeId: string | null;
  /** Sat, når værdien er appens forslag, ikke brugerens valg: gælder kun dette projekt. */
  suggestedFor?: { projectId: string | null };
  /** Vælgeren, da værdien sidst blev vist, så et stop uden skærm og net kender de tilladte typer. */
  picker?: ActivityPicker;
};

/** Kun id'er og standardflag; navne hører ikke til på disken. */
function compact({ types, allowedByProject }: ActivityPicker): ActivityPicker {
  return { types: types.map(({ id, isDefault }) => ({ id, name: '', color: null, isDefault })), allowedByProject };
}

export function setTimerActivity(
  startTime: string | null,
  activityTypeId: string | null,
  options: { picker?: ActivityPicker; suggestedFor?: Stored['suggestedFor'] } = {},
): void {
  if (!startTime)
    return;
  const picker = options.picker && compact(options.picker);
  void setItem<Stored>(KEY, { startTime, activityTypeId, suggestedFor: options.suggestedFor, picker });
}

export function clearTimerActivity(): void {
  void removeItem(KEY);
}

/** Aktiviteten for sessionen (se `timerActivityChoice`). */
export function timerActivityFor(state: Pick<TimerPersisted, 'startTime' | 'projectId'>): string | null {
  return timerActivityChoice(state).activityTypeId;
}

/** Det gemte for netop denne session, ellers undefined. */
function storedChoice(state: Pick<TimerPersisted, 'startTime'>): Stored | undefined {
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

/**
 * Sessionens aktivitet: brugerens eget valg, ellers forslaget vist for netop
 * dette projekt, ellers projektets sidst brugte, ellers standardtypen. En
 * type, vælgeren ikke (længere) tillader på projektet, vises og gemmes aldrig.
 * Feltet og stoppet bruger begge denne funktion, så det gemte er det viste.
 */
export function timerActivityChoice(
  state: Pick<TimerPersisted, 'startTime' | 'projectId'>,
  picker?: ActivityPicker,
): TimerActivityChoice {
  const { projectId } = state;
  const stored = storedChoice(state);
  const types = picker ?? stored?.picker;
  const allowed = (id: string | null) => id === null || !types || isActivityAllowed(types, projectId, id);
  if (stored && allowed(stored.activityTypeId)) {
    if (!stored.suggestedFor)
      return { projectId, activityTypeId: stored.activityTypeId, explicit: true };
    // Også «ingen» står fast: det er det, brugeren har set.
    if (stored.suggestedFor.projectId === projectId)
      return { projectId, activityTypeId: stored.activityTypeId, explicit: false };
  }
  const lastUsed = lastUsedActivity(projectId);
  const activityTypeId = lastUsed && allowed(lastUsed) ? lastUsed : defaultActivity(types, projectId);
  return { projectId, activityTypeId, explicit: false };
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
