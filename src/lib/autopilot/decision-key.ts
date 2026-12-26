/**
 * Beslutningsnøglen pr. organisation (#1406). Indekset er unikt på
 * (bruger, nøgle), så organisationen lægges ind i selve nøglen; det kræver
 * ingen migration, og ældre kode kan stadig skrive til samme tabel.
 *
 * Kalendernøgler er uændrede: begivenhedens id hører allerede til én
 * organisation. Aktivitetsnøgler (domæne/app + start) er ens på tværs.
 */
import { createHash } from "node:crypto";

/** Kolonnens længde (time_suggestion_decisions.source_key) */
const MAX_LENGTH = 200;

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isCalendarKey(sourceKey: string): boolean {
  return sourceKey.startsWith("calendar:");
}

export function storedSourceKey(
  orgId: string | null,
  sourceKey: string,
): string {
  if (!orgId || isCalendarKey(sourceKey)) return sourceKey;
  const prefix = `o:${sha(orgId).slice(0, 16)}|`;
  const scoped = prefix + sourceKey;
  return scoped.length <= MAX_LENGTH ? scoped : `${prefix}#${sha(sourceKey)}`;
}

/**
 * Hvilke af dagens forslag er besluttet i denne organisation? Rækker fra før
 * #1406 har den rå nøgle og gælder i den organisation, de blev truffet i.
 */
export function decidedKeys(
  orgId: string | null,
  candidates: string[],
  rows: { sourceKey: string; organizationId: string | null }[],
): Set<string> {
  const decided = new Set<string>();
  for (const key of candidates) {
    const stored = storedSourceKey(orgId, key);
    const hit = rows.some(
      (r) =>
        (stored !== key && r.sourceKey === stored) ||
        (r.sourceKey === key &&
          (isCalendarKey(key) ||
            r.organizationId === null ||
            r.organizationId === orgId)),
    );
    if (hit) decided.add(key);
  }
  return decided;
}
