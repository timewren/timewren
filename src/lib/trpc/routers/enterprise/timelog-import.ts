import { TRPCError } from "@trpc/server";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { toIntlLocale } from "@/i18n/format-locale";
import { activeLocale, tr } from "@/i18n/server-text";
import type { db as DbClient } from "@/lib/db";
import {
  activityTypes,
  clients,
  employeeProfiles,
  projects,
  tasks,
  timeEntries,
  timesheetWeeks,
  users,
} from "@/lib/db/schema";
import { weekStartOf } from "@/lib/enterprise/edit-guard";
import { timeLogLabel } from "@/lib/enterprise/import";
import {
  indexTimeLogEntry,
  timeLogClients,
  timeLogHierarchy,
  unseen,
} from "@/lib/enterprise/timelog";
import {
  assertRoomForClients,
  clientCapacity,
  lockClientCapacity,
} from "@/lib/imports/client-capacity";
import { getEffectivePeriodLock } from "@/lib/org/period-lock";
import { resolveModuleAccess } from "@/lib/permissions/role-access";
import {
  addDaysToDateStr,
  copenhagenDayStart,
  entryDateFromStr,
  isDateStr,
  toCopenhagenDateStr,
} from "@/lib/time/copenhagen";
import { hasActiveSubscription, router } from "../../trpc";
import { orgAdminProcedure } from "./middleware";

const dateString = z.string().refine(isDateStr);
export const enterpriseTimelogImportRouter = router({
  /**
   * importTimeEntries — importér historiske tidsregistreringer (fx fra
   * TimeLog-eksport). dryRun validerer og opsummerer uden at skrive.
   *
   * - Medarbejdere matches på email og skal have en profil i organisationen
   * - Projekter matches på navn (case-insensitivt) og oprettes efter behov
   *   under den angivne kunde eller som interne projekter
   * - Identiske allerede-importerede rækker springes over, så importen kan
   *   køres igen uden dubletter
   */
  importTimeEntries: orgAdminProcedure
    .use(hasActiveSubscription)
    .input(
      z.object({
        rows: z
          .array(
            z.object({
              email: z.string().email().max(320),
              date: dateString,
              // Få sekunder bliver 0,01: nogle databaser afviser 0 timer
              hours: z
                .number()
                .gt(0)
                .max(24)
                .transform((hours) => Math.max(0.01, hours)),
              clientName: z.string().trim().min(1).max(255).nullish(),
              taskName: z.string().trim().min(1).max(255).nullish(),
              projectName: z.string().trim().max(255).nullable(),
              // Aktivitetstype (#459) — matches på navn, oprettes efter behov
              activityName: z.string().max(255).nullable().optional(),
              description: z.string().max(2000).nullable(),
            }),
          )
          .min(1)
          .max(2000),
        dryRun: z.boolean().default(true),
        /**
         * New clients to create, by name. Rows for other new clients are left
         * out. Send the whole choice with every portion of a large file, so
         * the first portion is refused if the choice does not fit the plan.
         */
        newClients: z.array(z.string().max(255)).max(20_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const required = new Set<
        "enterprise" | "time" | "clients" | "projects" | "tasks"
      >(["enterprise", "time"]);
      for (const row of input.rows) {
        if (row.clientName) required.add("clients");
        if (row.projectName) required.add("projects");
        if (row.taskName) required.add("tasks");
      }
      for (const key of required) {
        if (
          (key !== "time" && !ctx.modules.isEnabled(key)) ||
          (await resolveModuleAccess(
            ctx.db,
            ctx.session.user.id,
            ctx.orgId,
            key,
          )) !== "write"
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: await tr("serverErrors", "core.roleNoAccess"),
          });
        }
      }
      const scope = {
        planTier: ctx.planTier,
        orgId: ctx.orgId,
        userId: ctx.session.user.id,
      };
      return ctx.db.transaction(async (tx) => {
        const handle = tx as unknown as typeof DbClient;
        // Serialize concurrent replays before reading names or duplicate keys.
        if (!input.dryRun)
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`timelog:${ctx.orgId}`},0))`,
          );
        if (!input.dryRun) await lockClientCapacity(handle, scope);
        const activityKey = (name: string | null | undefined): string =>
          (name ?? "").trim().toLowerCase();
        // 1. Match medarbejdere på email (kun org-medlemmer med profil)
        const emails = Array.from(
          new Set(input.rows.map((r) => r.email.toLowerCase())),
        );
        const matchedUsers = await tx
          .select({ id: users.id, email: users.email })
          .from(users)
          .innerJoin(
            employeeProfiles,
            and(
              eq(employeeProfiles.userId, users.id),
              eq(employeeProfiles.organizationId, ctx.orgId),
            ),
          )
          .where(inArray(sql`lower(${users.email})`, emails));
        const userIdByEmail = new Map(
          matchedUsers.map((u) => [u.email.toLowerCase(), u.id]),
        );
        const unknownEmails = emails.filter((e) => !userIdByEmail.has(e));

        const knownRows = input.rows.filter((r) =>
          userIdByEmail.has(r.email.toLowerCase()),
        );

        // Kunder, der ikke findes endnu, tæller mod planens kundeloft
        const orgClients = await tx.query.clients.findMany({
          where: eq(clients.organizationId, ctx.orgId),
          columns: { id: true, name: true },
        });
        const clientKey = (name: string) => name.trim().toLowerCase();
        const existingNames = new Set(orgClients.map((c) => clientKey(c.name)));
        const isNewClient = (name: string | null | undefined): name is string =>
          !!name && !existingNames.has(clientKey(name));
        const chosen =
          input.newClients &&
          new Set(input.newClients.filter(isNewClient).map(clientKey));
        const isOmitted = (r: { clientName?: string | null }) =>
          !!chosen &&
          isNewClient(r.clientName) &&
          !chosen.has(clientKey(r.clientName));
        const validRows = knownRows.filter((r) => !isOmitted(r));

        const hierarchy = timeLogHierarchy(
          orgClients,
          await tx.query.projects.findMany({
            where: eq(projects.organizationId, ctx.orgId),
            columns: { id: true, name: true, clientId: true },
          }),
          await tx.query.tasks.findMany({
            where: eq(tasks.organizationId, ctx.orgId),
            columns: { id: true, title: true, projectId: true, clientId: true },
          }),
        );
        // 2b. Aktivitetstyper (#459): match på navn (inkl. arkiverede, så en
        // arkiveret type ikke genopstår som ny), opret de manglende
        const orgActivities = await tx.query.activityTypes.findMany({
          where: eq(activityTypes.organizationId, ctx.orgId),
          columns: { id: true, name: true, sortOrder: true },
        });
        const activityIdByName = new Map(
          orgActivities.map((a) => [activityKey(a.name), a.id]),
        );
        const activityNames = Array.from(
          new Map(
            validRows
              .filter((r) => activityKey(r.activityName) !== "")
              .map((r) => [
                activityKey(r.activityName),
                (r.activityName as string).trim(),
              ]),
          ).values(),
        );
        const activitiesToCreate = activityNames.filter(
          (n) => !activityIdByName.has(activityKey(n)),
        );

        // 3. Dublet-guard: eksisterende importerede poster i datointervallet
        const userIds = Array.from(
          new Set(
            validRows.map(
              (r) => userIdByEmail.get(r.email.toLowerCase()) as string,
            ),
          ),
        );
        const existingKeys = new Set<string>();
        if (validRows.length > 0) {
          const dates = validRows.map((r) => r.date).sort();
          const minDate = copenhagenDayStart(dates[0]);
          const maxDate = copenhagenDayStart(
            addDaysToDateStr(dates[dates.length - 1], 1),
          );
          const existing = await tx.query.timeEntries.findMany({
            where: and(
              eq(timeEntries.organizationId, ctx.orgId),
              inArray(timeEntries.source, ["import", "timelog"]),
              inArray(timeEntries.userId, userIds),
              gte(timeEntries.date, minDate),
              lt(timeEntries.date, maxDate),
            ),
            columns: {
              userId: true,
              date: true,
              hours: true,
              projectId: true,
              clientId: true,
              taskId: true,
              description: true,
              source: true,
              activityTypeId: true,
            },
          });
          const nameByActivityId = new Map(
            orgActivities.map((a) => [a.id, activityKey(a.name)]),
          );
          for (const e of existing) {
            indexTimeLogEntry(existingKeys, {
              ...e,
              date: toCopenhagenDateStr(e.date),
              activity: nameByActivityId.get(e.activityTypeId ?? "") ?? "",
            });
          }
        }
        const batchKeys = new Set<string>();
        const toImport = validRows
          .map((r) => ({
            ...r,
            ...hierarchy.resolve(r),
            userId: userIdByEmail.get(r.email.toLowerCase()) as string,
          }))
          .filter((r) =>
            unseen(existingKeys, batchKeys, {
              ...r,
              activity: activityKey(r.activityName),
            }),
          );
        const skippedDuplicates = validRows.length - toImport.length;

        // Opsummering pr. projekt + datointerval (til preview)
        const hoursPerProject = new Map<string, number>();
        for (const r of toImport) {
          const key =
            timeLogLabel([r.clientName, r.projectName, r.taskName]) ||
            (await tr("serverErrors", "enterprise.import.noProject"));
          hoursPerProject.set(
            key,
            Math.round(((hoursPerProject.get(key) ?? 0) + r.hours) * 100) / 100,
          );
        }
        const allDates = toImport.map((r) => r.date).sort();

        // Låse (#467) — kun advarsel ved import: historik skal kunne lægges
        // ind, men admin skal vide at rækker rammer låste perioder/uger
        const warnings: string[] = [];
        if (toImport.length > 0) {
          const periodLock = await getEffectivePeriodLock(tx, ctx.orgId);
          if (periodLock) {
            const lockedCount = toImport.filter(
              (r) => copenhagenDayStart(r.date) < periodLock,
            ).length;
            if (lockedCount > 0) {
              warnings.push(
                await tr("serverErrors", "enterprise.import.beforeLock", {
                  count: lockedCount,
                  date: periodLock.toLocaleDateString(
                    toIntlLocale(activeLocale()),
                    { timeZone: "Europe/Copenhagen" },
                  ),
                }),
              );
            }
          }
          const weekKeys = new Set(
            toImport.map(
              (r) =>
                `${userIdByEmail.get(r.email.toLowerCase())}|${weekStartOf(r.date)}`,
            ),
          );
          const lockedWeeks = await tx.query.timesheetWeeks.findMany({
            where: and(
              eq(timesheetWeeks.organizationId, ctx.orgId),
              inArray(timesheetWeeks.userId, userIds),
              inArray(timesheetWeeks.status, ["submitted", "approved"]),
              inArray(
                timesheetWeeks.weekStart,
                Array.from(
                  new Set(Array.from(weekKeys).map((k) => k.split("|")[1])),
                ),
              ),
            ),
            columns: { userId: true, weekStart: true },
          });
          const hits = lockedWeeks.filter((w) =>
            weekKeys.has(`${w.userId}|${w.weekStart}`),
          ).length;
          if (hits > 0) {
            warnings.push(
              await tr("serverErrors", "enterprise.import.submittedWeeks", {
                count: hits,
              }),
            );
          }
        }

        const summary = {
          dryRun: input.dryRun,
          totalRows: input.rows.length,
          toImport: toImport.length,
          skippedDuplicates,
          skippedUnknown: input.rows.length - knownRows.length,
          newClients: timeLogClients(
            validRows.filter((r) => isNewClient(r.clientName)),
          ),
          omittedClients: timeLogClients(knownRows.filter(isOmitted)),
          capacity: await clientCapacity(handle, scope),
          unknownEmails,
          projectPaths: hierarchy.projectPaths,
          projectsToCreate: hierarchy.projectPaths.map(timeLogLabel),
          activitiesToCreate,
          perProject: Object.fromEntries(hoursPerProject),
          warnings,
          dateRange:
            allDates.length > 0
              ? { from: allDates[0], to: allDates[allDates.length - 1] }
              : null,
        };

        if (input.dryRun) return summary;
        await assertRoomForClients(
          handle,
          scope,
          chosen?.size ?? hierarchy.newClients.length,
        );
        if (toImport.length === 0) return summary;

        // 4. Skriv: manglende projekter → entries (batched)
        const now = new Date();
        const owner = {
          userId: ctx.session.user.id,
          organizationId: ctx.orgId,
        };
        if (hierarchy.newClients.length)
          await tx
            .insert(clients)
            .values(hierarchy.newClients.map((c) => ({ ...c, ...owner })));
        if (hierarchy.newProjects.length)
          await tx
            .insert(projects)
            .values(hierarchy.newProjects.map((p) => ({ ...p, ...owner })));
        if (hierarchy.newTasks.length)
          await tx.insert(tasks).values(
            hierarchy.newTasks.map((t) => ({
              ...t,
              ...owner,
              status: "done",
            })),
          );
        // Manglende aktivitetstyper (#459) lægges sidst i rækkefølgen
        let nextSortOrder =
          orgActivities.length > 0
            ? Math.max(...orgActivities.map((a) => a.sortOrder)) + 1
            : 0;
        for (const name of activitiesToCreate) {
          const [activity] = await tx
            .insert(activityTypes)
            .values({
              organizationId: ctx.orgId,
              name,
              sortOrder: nextSortOrder++,
            })
            .returning({ id: activityTypes.id, name: activityTypes.name });
          activityIdByName.set(activityKey(activity.name), activity.id);
        }

        const BATCH = 250;
        for (let i = 0; i < toImport.length; i += BATCH) {
          const batch = toImport.slice(i, i + BATCH);
          await tx.insert(timeEntries).values(
            batch.map((r) => ({
              userId: userIdByEmail.get(r.email.toLowerCase()) as string,
              organizationId: ctx.orgId,
              projectId: r.projectId,
              taskId: r.taskId,
              clientId: r.clientId,
              activityTypeId:
                activityKey(r.activityName) !== ""
                  ? (activityIdByName.get(activityKey(r.activityName)) ?? null)
                  : null,
              description: r.description,
              hours: r.hours.toFixed(2),
              date: entryDateFromStr(r.date),
              isBillable: false,
              source: "timelog",
              createdAt: now,
              updatedAt: now,
            })),
          );
        }

        return { ...summary, dryRun: false };
      });
    }),
});
