/**
 * Planernes kapacitetstal uden afhængigheder. Bor her og ikke i plan-gate.ts,
 * fordi config.ts og marketingsidernes klientkomponenter læser dem: plan-gate
 * importerer shared-text og dermed alle sprogs tekstkataloger, som så kom med
 * i marketingforsidens JS (#1293). plan-gate.ts re-eksporterer tallene.
 * Må ikke importere noget (vagt: scripts/perf/client-graph.mjs).
 */

/**
 * Antal brugere (medlemmer + gyldige afventende invitationer) på Gratis.
 * Eneste kilde til tallet — markedsføring, invitationstjek, nedgradering og
 * adgangsvagten læser alle herfra (Mads 1/10-2026: 1 → 3 brugere).
 */
export const FREE_MAX_SEATS = 3;

/** Aktive (ikke-arkiverede) kunder på Gratis-tieren. */
export const FREE_MAX_ACTIVE_CLIENTS = 3;

/**
 * Aktive (ikke-arkiverede) kunder på Privat. Selvstændig, Team og Virksomhed
 * har ingen grænse. Det er kapacitet, ikke en låst funktion (#1012).
 */
export const PRIVAT_MAX_ACTIVE_CLIENTS = 10;
