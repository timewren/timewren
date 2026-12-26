import type { ActivityPicker } from './activity-logic';
import { trpc } from '~/lib/api';

/**
 * Organisationens aktive aktivitetstyper og projekternes tilladt-lister.
 * Fejler kaldet (offline, ældre selvhostet server uden routeren), er
 * `picker` undefined, og feltet skjules: posten gemmes da uden aktivitet,
 * præcis som før funktionen fandtes.
 */
export function useActivityPicker(): { picker: ActivityPicker | undefined; hasTypes: boolean } {
  const query = trpc.activityTypes.picker.useQuery(undefined, {
    staleTime: 10 * 60_000,
    retry: false,
  });
  const picker = query.data;
  return { picker, hasTypes: (picker?.types.length ?? 0) > 0 };
}
