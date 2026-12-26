import type { LastUsedMap } from './activity-logic';
import { getItem, setItem } from '~/lib/storage';
import { projectKey, rememberActivity } from './activity-logic';

/**
 * Sidst brugte aktivitet pr. projekt, lokalt på enheden (MMKV). Kun id'er,
 * ingen navne. Web husker det samme pr. browser; serveren er ikke involveret.
 */
const KEY = 'activity-last-used';

function read(): LastUsedMap {
  const value = getItem<LastUsedMap>(KEY);
  return value && typeof value === 'object' ? value : {};
}

export function lastUsedActivity(projectId: string | null | undefined): string | null {
  return read()[projectKey(projectId)] ?? null;
}

export function saveLastUsedActivity(projectId: string | null | undefined, activityTypeId: string | null | undefined): void {
  void setItem(KEY, rememberActivity(read(), projectId ?? null, activityTypeId ?? null));
}
