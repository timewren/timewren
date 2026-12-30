import { asc, eq, sql } from "drizzle-orm";
import {
  assertCanAddActiveClient,
  countActiveClients,
  displayedMaxActiveClients,
} from "@/lib/billing/plan-limits";
import { upgradeUrl } from "@/lib/billing/upgrade-url";
import type { db as DbHandle } from "@/lib/db";
import { clients } from "@/lib/db/schema";
import type { ImportClient } from "./client-groups";

/**
 * The client limit for every importer in the web app that can create clients.
 * The numbers and the error come from billing/plan-limits.ts; this file only
 * decides which clients in a file are new, and creates them all or not at all.
 */

type Db = typeof DbHandle;
type NewClient = typeof clients.$inferInsert;

export interface ImportScope {
  planTier: string | null | undefined;
  orgId: string | null | undefined;
  userId: string;
}

/** Room for new clients. `limit` and `remaining` are null without a limit. */
export interface ClientCapacity {
  limit: number | null;
  active: number;
  remaining: number | null;
  upgradeUrl: string | null;
}

export interface ImportClientPreview {
  newClients: ImportClient[];
  /** Clients in the file that are already in the organisation. */
  existingClients: number;
  capacity: ClientCapacity;
  /** Rows in the file that cannot be read. A client with no other rows is not counted. */
  errors?: string[];
}

/** The fields that can identify a client that is already there. */
export type ClientIdentity = Pick<
  NewClient,
  "name" | "cvrNumber" | "billyId" | "dineroId" | "economicCustomerNumber"
>;

export interface ImportCandidate {
  client: ImportClient;
  values: Omit<NewClient, "userId" | "organizationId">;
  /** Why the row cannot be read. It is matched like the others, but never saved. */
  error?: Error;
}

export interface MatchOptions {
  /** Two clients are the same when they share one of these values. */
  identify: (client: ClientIdentity) => Array<string | false | null>;
  /** Also match clients in the file with each other (default true). */
  withinFile?: boolean;
}

export const byName: MatchOptions = { identify: (c) => [c.name] };

/** The importers follow the limit on the free plan. Paid plans are as before. */
const limitScope = (scope: ImportScope) => ({
  ...scope,
  planTier: scope.planTier === "free" ? "free" : null,
});

const isLimited = (scope: ImportScope) =>
  displayedMaxActiveClients(limitScope(scope).planTier) !== null;

export async function clientCapacity(
  db: Db,
  scope: ImportScope,
): Promise<ClientCapacity> {
  const limit = displayedMaxActiveClients(limitScope(scope).planTier);
  const active = await countActiveClients(db, scope.orgId, scope.userId);
  if (limit === null) {
    return { limit, active, remaining: null, upgradeUrl: null };
  }
  return {
    limit,
    active,
    remaining: Math.max(0, limit - active),
    upgradeUrl: await upgradeUrl(),
  };
}

/**
 * Refuse with PLAN_LIMIT_REACHED unless there is room for `adding` clients.
 * Zero is always fine, so an organisation over the limit can keep importing
 * for the clients it has.
 */
export const assertRoomForClients = (
  db: Db,
  scope: ImportScope,
  adding: number,
) => assertCanAddActiveClient(db, limitScope(scope), adding);

/**
 * One transaction at a time may count and add clients in the organisation,
 * until it ends. Otherwise two of them could both see the last place. Only the
 * free plan takes the lock.
 */
export async function lockClientCapacity(
  tx: Pick<Db, "execute">,
  scope: ImportScope,
): Promise<void> {
  if (!isLimited(scope)) return;
  const key = `active-clients:${scope.orgId ?? scope.userId}`;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
}

/**
 * Create one client by hand, if the plan has room for it. On the
 * free plan `write` shares the importers' lock, in its transaction. On other
 * plans it runs straight on `db`, with no extra queries.
 */
export async function addActiveClient<T>(
  db: Db,
  scope: ImportScope,
  write: (db: Db) => Promise<T>,
): Promise<T> {
  if (!isLimited(scope)) {
    await assertCanAddActiveClient(db, scope);
    return write(db);
  }
  return db.transaction(async (tx) => {
    const handle = tx as unknown as Db;
    await lockClientCapacity(handle, scope);
    await assertCanAddActiveClient(handle, scope);
    return write(handle);
  });
}

async function matchClients(
  db: Db,
  scope: ImportScope,
  candidates: ImportCandidate[],
  { identify, withinFile = true }: MatchOptions,
) {
  const rows = await db
    .select({
      id: clients.id,
      name: clients.name,
      cvrNumber: clients.cvrNumber,
      billyId: clients.billyId,
      dineroId: clients.dineroId,
      economicCustomerNumber: clients.economicCustomerNumber,
    })
    .from(clients)
    .where(
      scope.orgId
        ? eq(clients.organizationId, scope.orgId)
        : eq(clients.userId, scope.userId),
    )
    // The active one wins when two clients share a name
    .orderBy(asc(clients.isArchived), asc(clients.createdAt));

  const keysOf = (c: ClientIdentity) =>
    identify(c).filter((k): k is string => !!k);
  const known = new Map<string, string>();
  for (const row of rows) {
    for (const k of keysOf(row)) if (!known.has(k)) known.set(k, row.id);
  }

  const existing = new Map<string, string>();
  /** The rows of each client that is new in this file. */
  const fresh: Array<[ImportCandidate, ...ImportCandidate[]]> = [];
  const inFile = new Map<string, ImportCandidate[]>();
  for (const candidate of candidates) {
    const { key } = candidate.client;
    const keys = keysOf(candidate.values);
    const id = keys.map((k) => known.get(k)).find(Boolean);
    const sameClient = keys.map((k) => inFile.get(k)).find(Boolean);
    if (id) existing.set(key, id);
    else if (sameClient) sameClient.push(candidate);
    else {
      const rows: (typeof fresh)[number] = [candidate];
      fresh.push(rows);
      if (withinFile) for (const k of keys) inFile.set(k, rows);
    }
  }
  const canBeSaved = (rows: ImportCandidate[]) => rows.some((r) => !r.error);
  return {
    existing,
    fresh: fresh.filter(canBeSaved),
    /** Rows of new clients without a single row that can be read. */
    unreadable: fresh.filter((rows) => !canBeSaved(rows)).flat(),
  };
}

/** What the file holds and what there is room for. Creates nothing. */
export async function previewImportClients(
  db: Db,
  scope: ImportScope,
  candidates: ImportCandidate[],
  match: MatchOptions,
): Promise<ImportClientPreview> {
  const { existing, fresh, unreadable } = await matchClients(
    db,
    scope,
    candidates,
    match,
  );
  // The rows the import reports when every client is chosen
  const errors = [
    ...unreadable,
    ...fresh.flatMap((rows) =>
      rows.slice(
        0,
        rows.findIndex((r) => !r.error),
      ),
    ),
  ].map(({ client, error }) => `${client.name}: ${error?.message}`);
  return {
    newClients: fresh.map(([first]) => first.client),
    existingClients: new Set(existing.values()).size,
    capacity: await clientCapacity(db, scope),
    ...(errors.length > 0 && { errors }),
  };
}

export interface CreatedImportClients {
  /** Candidate key → client id, both for new clients and existing ones. */
  ids: Map<string, string>;
  /** Keys of the rows that became clients, one per client. */
  created: string[];
  /** New clients the user left out. */
  omitted: ImportClient[];
  /** Rows that could not be saved. The others are still created. */
  failed: Array<{ key: string; error: unknown }>;
}

/**
 * Create the new clients of an import. Call it before anything else is
 * written: over the limit it throws PLAN_LIMIT_REACHED and nothing exists.
 * `selected` is the user's choice among the new clients (their keys);
 * without it all of them must fit.
 */
export async function createImportClients(
  db: Db,
  scope: ImportScope,
  candidates: ImportCandidate[],
  match: MatchOptions,
  selected?: readonly string[],
): Promise<CreatedImportClients> {
  return db.transaction(async (tx) => {
    const handle = tx as unknown as Db;
    await lockClientCapacity(handle, scope);
    const { existing, fresh, unreadable } = await matchClients(
      handle,
      scope,
      candidates,
      match,
    );
    const chosen = selected && new Set(selected);
    const included = chosen
      ? fresh.filter(([first]) => chosen.has(first.client.key))
      : fresh;
    await assertRoomForClients(handle, scope, included.length);

    const result: CreatedImportClients = {
      ids: existing,
      created: [],
      omitted: chosen
        ? fresh.map(([first]) => first.client).filter((c) => !chosen.has(c.key))
        : [],
      // Such a client was never offered as a choice, so its rows are always reported
      failed: unreadable.map(({ client, error }) => ({
        key: client.key,
        error,
      })),
    };
    for (const rows of included) {
      // The first row that can be saved becomes the client
      for (const { client, values, error: unread } of rows) {
        try {
          if (unread) throw unread;
          // A savepoint, so one bad row does not undo the others
          const [saved] = await tx.transaction((sp) =>
            sp
              .insert(clients)
              .values({
                ...values,
                userId: scope.userId,
                organizationId: scope.orgId ?? null,
              })
              .returning({ id: clients.id }),
          );
          for (const row of rows) result.ids.set(row.client.key, saved.id);
          result.created.push(client.key);
          break;
        } catch (error) {
          result.failed.push({ key: client.key, error });
        }
      }
    }
    return result;
  });
}
