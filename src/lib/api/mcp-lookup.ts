/**
 * `list_projects` and `find`: turn words like "Acme, the website" into ids,
 * with the hourly rate a new entry would get today.
 */
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import { db } from "@/lib/db";
import { buildRateLookupCache, getRateFromCache } from "@/lib/rates/resolve";
import { copenhagenToday } from "@/lib/time/copenhagen";
import {
  allowedTypos,
  levenshtein,
  normalizeName,
} from "@/lib/time/freetext-parser";
import type { appRouter } from "@/lib/trpc/routers/index";

type Caller = ReturnType<typeof appRouter.createCaller>;

export const MAX_FIND_MATCHES = 10;

interface Identity {
  userId: string;
  organizationId: string | undefined;
}

export interface ProjectRow {
  id: string;
  name: string;
  clientId: string | null;
  clientName: string | null;
  status: string | null;
  rate: string | null;
}

export async function listProjectRows(
  caller: Caller,
  identity: Identity,
  filter: {
    clientId?: string;
    search?: string;
    includeArchived?: boolean;
  } = {},
): Promise<ProjectRow[]> {
  const search = filter.search?.trim().toLowerCase();
  const visible = (await caller.projects.list()).filter(
    (p) =>
      (filter.includeArchived || p.status !== "archived") &&
      (!filter.clientId || p.clientId === filter.clientId) &&
      (!search ||
        `${p.name} ${p.client?.name ?? ""}`.toLowerCase().includes(search)),
  );
  const orgId =
    identity.organizationId ??
    (await resolvePrimaryOrgId({ db, userId: identity.userId }));
  const cache = await buildRateLookupCache(
    db,
    identity.userId,
    orgId,
    visible.map((p) => ({ projectId: p.id, clientId: p.clientId })),
  );
  const today = copenhagenToday();
  return visible.map((p) => ({
    id: p.id,
    name: p.name,
    clientId: p.clientId,
    clientName: p.client?.name ?? null,
    status: p.status,
    rate: getRateFromCache(cache, p.id, p.clientId, today),
  }));
}

async function allClients(caller: Caller) {
  const page = 500;
  const clients = [];
  for (let offset = 0; offset < 20 * page; offset += page) {
    const result = await caller.clients.listPage({ limit: page, offset });
    clients.push(...result.clients);
    if (clients.length >= result.total) break;
  }
  return clients;
}

/** Words of at least two characters, without punctuation */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);
}

/** 2: the word is in the text, 1: it is there with a typo, 0: it is not */
function wordMatch(word: string, text: string): 0 | 1 | 2 {
  if (text.toLowerCase().includes(word)) return 2;
  const wanted = normalizeName(word);
  if (!wanted) return 0;
  const normalized = normalizeName(text);
  if (normalized.includes(wanted)) return 2;
  const names = normalized.split(" ");
  // Danish genitive: "Bageriets" is Bageriet
  const forms = wanted.endsWith("s") ? [wanted, wanted.slice(0, -1)] : [wanted];
  if (forms.some((form) => names.includes(form))) return 2;
  const typo = forms.some((form) =>
    names.some(
      (name) =>
        levenshtein(form, name) <=
        allowedTypos(Math.min(form.length, name.length)),
    ),
  );
  return typo ? 1 : 0;
}

/**
 * How well the query's words fit. A word in the name beats one in the context,
 * and a word spelled right beats a typo.
 */
function score(query: string[], name: string, context: string): number {
  return query.reduce(
    (sum, word) =>
      sum +
      ([0, 1, 4][wordMatch(word, name)] ||
        [0, 0.5, 2][wordMatch(word, context)]),
    0,
  );
}

export async function findClientsAndProjects(
  caller: Caller,
  identity: Identity,
  query: string,
) {
  const wanted = words(query);
  const [clients, projects] = await Promise.all([
    allClients(caller),
    listProjectRows(caller, identity),
  ]);
  const candidates = [
    ...projects.map((p) => ({
      score: score(wanted, p.name, p.clientName ?? ""),
      match: {
        type: "project" as const,
        id: p.id,
        name: p.name,
        clientId: p.clientId,
        clientName: p.clientName,
        rate: p.rate,
      },
    })),
    ...clients.map((c) => ({
      score: score(wanted, c.name, c.company ?? ""),
      match: {
        type: "client" as const,
        id: c.id,
        name: c.name,
        clientId: c.id,
        clientName: c.name,
        rate: c.defaultHourlyRate,
      },
    })),
  ];
  return {
    matches: candidates
      .filter((c) => c.score > 0)
      .sort(
        (a, b) => b.score - a.score || a.match.name.localeCompare(b.match.name),
      )
      .slice(0, MAX_FIND_MATCHES)
      .map((c) => c.match),
  };
}
