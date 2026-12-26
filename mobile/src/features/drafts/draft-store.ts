import superjson from 'superjson';
import { encryptedStorage } from '~/lib/encrypted-storage';

/** Hvem en kladde tilhører. Kunder og projekter findes kun i én organisation, så den er med. */
export type DraftOwner = { user: string; server: string; org: string | null };

export type Draft<T> = {
  values: T;
  /** De felter, brugeren selv har ændret. */
  changed: (keyof T)[];
  /** Hvad de ændrede felter stod til, da brugeren rettede dem (kun redigering). */
  base?: Partial<T>;
  /** Det, formularen blev åbnet fra (fx kundens id), eller tom. */
  context: string;
};

/**
 * Kladder kan rumme kunders navne og adresser, så de ligger i en krypteret fil.
 * Kan den ikke åbnes, lever de i hukommelsen: det rækker til et nyt login.
 */
const disk = encryptedStorage('form-drafts-v1', 'form-drafts-key-v1');
const memory = new Map<string, string>();

const userPrefix = (user: string) => `${JSON.stringify([user]).slice(0, -1)},`;
const draftKey = ({ user, server, org }: DraftOwner, form: string) => JSON.stringify([user, server, org, form]);

export function readDraft<T>(owner: DraftOwner, form: string): Draft<T> | null {
  const key = draftKey(owner, form);
  try {
    const text = memory.get(key) ?? disk.open(false)?.getString(key);
    return text ? superjson.parse<Draft<T>>(text) : null;
  }
  catch {
    return null;
  }
}

export function saveDraft<T>(owner: DraftOwner, form: string, draft: Draft<T>) {
  const key = draftKey(owner, form);
  const text = superjson.stringify(draft);
  memory.set(key, text);
  try {
    disk.open(true)?.set(key, text);
  }
  catch {
    // En fuld disk må ikke forstyrre indtastningen; hukommelsen har kladden.
  }
}

function removeKeys(match: (key: string) => boolean) {
  for (const key of [...memory.keys()].filter(match))
    memory.delete(key);
  try {
    const database = disk.open(false);
    for (const key of database?.getAllKeys().filter(match) ?? [])
      database?.remove(key);
  }
  catch {
    disk.invalidate();
  }
}

export function removeDraft(owner: DraftOwner, form: string) {
  const target = draftKey(owner, form);
  removeKeys(key => key === target);
}

/** Som `removeDraft`, men når organisationen ikke er kendt lige nu. Kun til formularer med et unikt id i navnet. */
export function removeDraftInAnyOrg(user: string, form: string) {
  removeKeys(key => key.startsWith(userPrefix(user)) && key.endsWith(`,${JSON.stringify(form)}]`));
}

/** Brugeren har selv logget ud, så kladderne må ikke blive på telefonen. */
export function removeDraftsOf(user: string) {
  removeKeys(key => key.startsWith(userPrefix(user)));
}
