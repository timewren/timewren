import { and, eq, isNull, notInArray, or, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  clients,
  prepaidPackages,
  projects,
  timeEntries,
} from "@/lib/db/schema";

function demoClientIds() {
  return new QueryBuilder()
    .select({ id: clients.id })
    .from(clients)
    .where(sql`${clients.isDemoData} is true`);
}

export function nonDemoPrepaidPackage() {
  return notInArray(prepaidPackages.clientId, demoClientIds());
}

export function nonDemoProject() {
  return or(
    isNull(projects.clientId),
    notInArray(projects.clientId, demoClientIds()),
  );
}

// Older clients can save example time with source "timer". Either link
// identifies a demo, even if a different client was supplied explicitly.
export function nonDemoTime() {
  const query = new QueryBuilder();
  const demoProjects = query
    .select({ id: projects.id })
    .from(projects)
    .innerJoin(clients, eq(projects.clientId, clients.id))
    .where(sql`${clients.isDemoData} is true`);
  return and(
    sql`${timeEntries.source} IS DISTINCT FROM 'demo'`,
    or(
      isNull(timeEntries.clientId),
      notInArray(timeEntries.clientId, demoClientIds()),
    ),
    or(
      isNull(timeEntries.projectId),
      notInArray(timeEntries.projectId, demoProjects),
    ),
  );
}
