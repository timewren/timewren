/**
 * Aktivitetstyper (web #1418): faste opgavetyper som "Møder" eller "Bogføring",
 * defineret én gang pr. organisation og valgt på tid. Ren logik uden React,
 * så reglerne kan testes i Jest.
 *
 * Reglerne følger web og serveren:
 * - Et projekt uden tilladt-liste tillader alle aktive typer.
 * - Et projekt med en liste tillader kun dem; serveren afviser resten.
 * - Den sidst brugte type pr. projekt forvælges, ellers organisationens standardtype.
 */

export type ActivityType = { id: string; name: string; color: string | null; isDefault?: boolean };

export type ActivityPicker = {
  types: ActivityType[];
  /** projectId → tilladte id'er; et projekt uden nøgle tillader alle. */
  allowedByProject: Record<string, string[]>;
};

/** Nøglen for "intet projekt" i sidst brugt-tabellen. */
export const NO_PROJECT_KEY = '__none__';

export function projectKey(projectId: string | null | undefined): string {
  return projectId ?? NO_PROJECT_KEY;
}

/** De typer, der må vælges på tid for dette projekt. */
export function allowedActivityTypes(picker: ActivityPicker | null | undefined, projectId: string | null): ActivityType[] {
  if (!picker)
    return [];
  const allowed = projectId ? picker.allowedByProject[projectId] : undefined;
  if (!allowed || allowed.length === 0)
    return picker.types;
  const set = new Set(allowed);
  return picker.types.filter(t => set.has(t.id));
}

/** Er typen tilladt på projektet? Ukendte (fx arkiverede) typer er ikke. */
export function isActivityAllowed(picker: ActivityPicker | null | undefined, projectId: string | null, activityTypeId: string): boolean {
  return allowedActivityTypes(picker, projectId).some(t => t.id === activityTypeId);
}

/**
 * Aktiviteten efter et projektskift: behold den, hvis den stadig er tilladt;
 * ellers den sidst brugte på det nye projekt (hvis tilladt); ellers
 * standardtypen (`useDefault`, ikke ved redigering af en gemt post); ellers ingen.
 * Uden hentede typer (offline, ældre server) røres valget ikke.
 */
export function activityAfterProjectChange(params: {
  picker: ActivityPicker | null | undefined;
  projectId: string | null;
  current: string | null;
  lastUsed: string | null;
  useDefault?: boolean;
}): string | null {
  const { picker, projectId, current, lastUsed, useDefault } = params;
  if (!picker)
    return current;
  if (current && isActivityAllowed(picker, projectId, current))
    return current;
  if (lastUsed && isActivityAllowed(picker, projectId, lastUsed))
    return lastUsed;
  return (useDefault && defaultActivity(picker, projectId)) || null;
}

/** Organisationens standardtype, når projektet tillader den. */
export function defaultActivity(picker: ActivityPicker | null | undefined, projectId: string | null): string | null {
  return allowedActivityTypes(picker, projectId).find(t => t.isDefault)?.id ?? null;
}

/**
 * Sæt aktiviteten på et `time.create`-input. `undefined` lader posten være
 * uden aktivitet — og et input til en ældre server uden feltet er uændret.
 */
export function withActivity<T extends object>(input: T, activityTypeId: string | null | undefined): T & { activityTypeId?: string } {
  if (!activityTypeId)
    return input;
  return { ...input, activityTypeId };
}

export type LastUsedMap = Record<string, string>;

/** Ny tabel med `activityTypeId` som sidst brugt på projektet (null fjerner). */
export function rememberActivity(map: LastUsedMap, projectId: string | null, activityTypeId: string | null): LastUsedMap {
  const key = projectKey(projectId);
  const next = { ...map };
  if (activityTypeId)
    next[key] = activityTypeId;
  else
    delete next[key];
  return next;
}
