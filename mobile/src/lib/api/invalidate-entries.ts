import type { QueryClient } from '@tanstack/react-query';

/**
 * Rutere hvis svar bygger på tidsposterne: efter enhver skrivning af tid
 * (gem, slet, timerstop, offline-synk, massehandling) skal de genhentes.
 * `coverage` er med, fordi Overbliks dækningsgrad ellers bliver stående med
 * den gamle procent ved siden af nye timetal.
 *
 * Én liste for alle skriveveje, så en ny afledt visning kun skal tilføjes ét
 * sted. `invalidateQueries` genhenter kun de queries, der faktisk er i brug.
 */
export const ENTRY_DERIVED_ROUTERS = ['time', 'prepaid', 'dashboard', 'timerSync', 'coverage'] as const;

/** tRPC-nøglen er `[[router, procedure], { input }]`; præfikset `[[router]]` rammer alle perioder. */
export function invalidateEntryQueries(client: QueryClient): void {
  for (const router of ENTRY_DERIVED_ROUTERS)
    void client.invalidateQueries({ queryKey: [[router]] });
}
