/**
 * The rate hierarchy for time entries: one implementation for single lookups,
 * batches and cron jobs.
 */
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import {
  clients,
  memberRates,
  members,
  projects,
  users,
} from "@/lib/db/schema";
import {
  indexScheduledChanges,
  resolveRateAtDate,
  type ScheduledChangeIndex,
  toRateDateKey,
} from "./scheduled";
import {
  loadScheduledChangesForScope,
  loadScheduledChangesForTargets,
} from "./scheduled-db";

/**
 * Batch rate lookup using pre-loaded data (avoids N+1 queries)
 * Use this when processing multiple time entries
 */
export interface MemberRateEntry {
  projectId: string | null;
  clientId: string | null;
  hourlyRate: string;
}

export interface RateLookupCache {
  projects: Map<string, { hourlyRate: string | null; clientId: string | null }>;
  clients: Map<string, string | null>; // clientId -> defaultHourlyRate
  userDefaultRate: string | null;
  memberRates: MemberRateEntry[]; // member-specific rates (org context only)
  // Planlagte/anvendte satsændringer pr. klient og projekt. Valgfri, så
  // håndbyggede caches (tests) ikke skal kende til dem.
  scheduled?: ScheduledChangeIndex;
}

/**
 * Calculate billable rate based on rate hierarchy:
 * 1. Member-project rate (highest priority, org context only)
 * 2. Member-client rate (org context only)
 * 3. Member-org rate (org context only)
 * 4. Project rate
 * 5. Client rate (the project's client, then the entry's own client)
 * 6. Global user rate (fallback)
 *
 * @returns The billable rate as a string, or null if no rate is found
 */
export function getRateFromCache(
  cache: RateLookupCache,
  projectId: string | null | undefined,
  clientId: string | null | undefined,
  // Postens dato — aktiverer dato-bevidst opslag på klient/projekt-niveau
  date?: string | Date | null,
): string | null {
  // 0. Check member-specific rates (highest priority in org context)
  if (cache.memberRates.length > 0) {
    // Member-project rate
    if (projectId) {
      const memberProjectRate = cache.memberRates.find(
        (r) => r.projectId === projectId,
      );
      if (memberProjectRate) {
        return memberProjectRate.hourlyRate;
      }
    }

    // Member-client rate (no project scope)
    if (clientId) {
      const memberClientRate = cache.memberRates.find(
        (r) => r.clientId === clientId && r.projectId === null,
      );
      if (memberClientRate) {
        return memberClientRate.hourlyRate;
      }
    }

    // Member-org rate (no project or client scope)
    const memberOrgRate = cache.memberRates.find(
      (r) => r.projectId === null && r.clientId === null,
    );
    if (memberOrgRate) {
      return memberOrgRate.hourlyRate;
    }
  }

  const dateKey = cache.scheduled ? toRateDateKey(date) : undefined;
  const clientRateAt = (id: string): string | null =>
    resolveRateAtDate(
      (dateKey && cache.scheduled?.byClient.get(id)) || [],
      cache.clients.get(id) ?? null,
      dateKey,
    );

  // 1. Try project rate
  if (projectId) {
    const project = cache.projects.get(projectId);
    if (project) {
      const projectRate = resolveRateAtDate(
        (dateKey && cache.scheduled?.byProject.get(projectId)) || [],
        project.hourlyRate,
        dateKey,
      );
      if (projectRate) {
        return projectRate;
      }
    }
    // Try client rate from project's client
    if (project?.clientId && cache.clients.has(project.clientId)) {
      const clientRate = clientRateAt(project.clientId);
      if (clientRate) {
        return clientRate;
      }
    }
  }

  // 2. Try direct client rate
  if (clientId && cache.clients.has(clientId)) {
    const clientRate = clientRateAt(clientId);
    if (clientRate) {
      return clientRate;
    }
  }

  // 3. Fall back to user default rate
  return cache.userDefaultRate;
}

/**
 * Build rate lookup cache from database
 */
export async function buildRateLookupCache(
  db: PostgresJsDatabase<typeof schema>,
  userId: string,
  orgId?: string | null,
  entries?: readonly { projectId: string | null; clientId: string | null }[],
): Promise<RateLookupCache> {
  const projectIds = entries
    ? [
        ...new Set(
          entries.flatMap(({ projectId }) => (projectId ? [projectId] : [])),
        ),
      ]
    : undefined;
  const [userProjects, user] = await Promise.all([
    db.query.projects.findMany({
      where: and(
        orgId
          ? eq(projects.organizationId, orgId)
          : eq(projects.userId, userId),
        projectIds && inArray(projects.id, projectIds),
      ),
      columns: { id: true, hourlyRate: true, clientId: true },
    }),
    db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { defaultHourlyRate: true },
    }),
  ]);
  const clientIds = entries
    ? [
        ...new Set(
          [...entries, ...userProjects].flatMap(({ clientId }) =>
            clientId ? [clientId] : [],
          ),
        ),
      ]
    : undefined;
  const [userClients, scheduledChanges] = await Promise.all([
    db.query.clients.findMany({
      where: and(
        orgId ? eq(clients.organizationId, orgId) : eq(clients.userId, userId),
        clientIds && inArray(clients.id, clientIds),
      ),
      columns: { id: true, defaultHourlyRate: true },
    }),
    loadScheduledChangesForScope(
      db,
      userId,
      orgId,
      projectIds && clientIds ? { projectIds, clientIds } : undefined,
    ),
  ]);

  // Load member-specific rates if in org context
  let memberRateEntries: MemberRateEntry[] = [];
  if (orgId) {
    const membership = await db.query.members.findFirst({
      where: and(eq(members.userId, userId), eq(members.organizationId, orgId)),
      columns: { id: true },
    });

    if (membership) {
      const rates = await db.query.memberRates.findMany({
        where: and(
          eq(memberRates.organizationId, orgId),
          eq(memberRates.memberId, membership.id),
          projectIds && clientIds
            ? or(
                inArray(memberRates.projectId, projectIds),
                and(
                  isNull(memberRates.projectId),
                  or(
                    isNull(memberRates.clientId),
                    inArray(memberRates.clientId, clientIds),
                  ),
                ),
              )
            : undefined,
        ),
        columns: { projectId: true, clientId: true, hourlyRate: true },
      });

      memberRateEntries = rates.map((r) => ({
        projectId: r.projectId,
        clientId: r.clientId,
        hourlyRate: r.hourlyRate,
      }));
    }
  }

  const projectMap = new Map<
    string,
    { hourlyRate: string | null; clientId: string | null }
  >();
  for (const p of userProjects) {
    projectMap.set(p.id, { hourlyRate: p.hourlyRate, clientId: p.clientId });
  }

  const clientMap = new Map<string, string | null>();
  for (const c of userClients) {
    clientMap.set(c.id, c.defaultHourlyRate);
  }

  return {
    projects: projectMap,
    clients: clientMap,
    userDefaultRate: user?.defaultHourlyRate || null,
    memberRates: memberRateEntries,
    scheduled: indexScheduledChanges(scheduledChanges),
  };
}

/**
 * Rate for a single time entry. Loads one level of the hierarchy at a time and
 * asks `getRateFromCache` after each, so levels below a match are never read.
 */
export async function getRateForTimeEntry(
  db: PostgresJsDatabase<typeof schema>,
  userId: string,
  projectId: string | null | undefined,
  clientId: string | null | undefined,
  orgId?: string | null,
  // Postens dato. Med dato bruges planlagte/anvendte satsændringer for
  // klient- og projektniveauet (se lib/rates/scheduled.ts); uden dato bruges
  // de nuværende satser som hidtil.
  date?: string | Date | null,
): Promise<string | null> {
  const cache: RateLookupCache = {
    projects: new Map(),
    clients: new Map(),
    userDefaultRate: null,
    memberRates: [],
  };
  const resolve = () => getRateFromCache(cache, projectId, clientId, date);

  if (orgId) {
    const membership = await db.query.members.findFirst({
      where: and(eq(members.userId, userId), eq(members.organizationId, orgId)),
      columns: { id: true },
    });
    if (membership) {
      cache.memberRates = await db.query.memberRates.findMany({
        where: and(
          eq(memberRates.organizationId, orgId),
          eq(memberRates.memberId, membership.id),
        ),
        columns: { projectId: true, clientId: true, hourlyRate: true },
      });
      const memberRate = resolve();
      if (memberRate) return memberRate;
    }
  }

  const project = projectId
    ? await db.query.projects.findFirst({
        where: and(
          eq(projects.id, projectId),
          orgId
            ? eq(projects.organizationId, orgId)
            : eq(projects.userId, userId),
        ),
        with: { client: true },
      })
    : undefined;

  // Planlagte ændringer hentes kun når posten har en dato — én query for
  // projektet og begge mulige klienter (projektets og den direkte).
  if (toRateDateKey(date)) {
    cache.scheduled = indexScheduledChanges(
      await loadScheduledChangesForTargets(db, {
        projectIds: project ? [project.id] : [],
        clientIds: [project?.client?.id, clientId].filter(
          (id): id is string => !!id,
        ),
      }),
    );
  }

  if (project) {
    cache.projects.set(project.id, {
      hourlyRate: project.hourlyRate,
      clientId: project.client?.id ?? null,
    });
    if (project.client) {
      cache.clients.set(project.client.id, project.client.defaultHourlyRate);
    }
    const projectRate = resolve();
    if (projectRate) return projectRate;
  }

  if (clientId) {
    const client = await db.query.clients.findFirst({
      where: and(
        eq(clients.id, clientId),
        orgId ? eq(clients.organizationId, orgId) : eq(clients.userId, userId),
      ),
    });
    if (client) {
      cache.clients.set(client.id, client.defaultHourlyRate);
      const clientRate = resolve();
      if (clientRate) return clientRate;
    }
  }

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  cache.userDefaultRate = user?.defaultHourlyRate || null;
  return resolve();
}
