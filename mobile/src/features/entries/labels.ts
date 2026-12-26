import type { FormErrorKey } from './form-state';
import { formatDecimalInput } from '~/lib/format';
import { translate } from '~/lib/i18n';

type Named = { name: string } | null | undefined;

export type EntryLike = {
  description?: string | null;
  project?: ({ name: string; client?: Named } | null);
  client?: Named;
  task?: { title: string } | null;
  tags?: readonly { name: string }[];
  /** Aktivitetstype (web #1418), hvis serveren sender den. */
  activityType?: Named;
};

/** Kundenavn: direkte på posten eller via projektet. */
export function entryClientName(entry: EntryLike): string | null {
  return entry.client?.name ?? entry.project?.client?.name ?? null;
}

/** "Projekt · Kunde" / "Kunde" / "Intern tid" — med aktivitet og tag-navne bagved. */
export function entryContextLabel(entry: EntryLike): string {
  const parts = [entry.project?.name, entryClientName(entry)].filter(Boolean) as string[];
  const tags = [entry.activityType?.name, ...(entry.tags ?? []).map(t => t.name)].filter(Boolean);
  if (parts.length === 0)
    return tags.length ? `${translate('entries.internal')} · ${tags.join(', ')}` : translate('entries.internal');
  // Undgå "Kunde · Kunde" når projektet hedder det samme som kunden
  const context = Array.from(new Set(parts)).join(' · ');
  return tags.length ? `${context} · ${tags.join(', ')}` : context;
}

/** Formularfejlens tekst med taleksempler i brugerens talformat — ens ved feltet og i beskeden øverst. */
export function entryErrorText(key: FormErrorKey): string {
  return translate(key, { example: formatDecimalInput(1.5), min: formatDecimalInput(0.01) });
}

/** Beskrivelsen, ellers konteksten — så en række aldrig er tom. */
export function entryTitle(entry: EntryLike): string {
  const text = entry.description?.trim();
  return text && text.length > 0 ? text : entryContextLabel(entry);
}
