import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
} from "drizzle-orm";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import type { db as DbType } from "@/lib/db";
import { checkIns, employeeProfiles, timeEntries } from "@/lib/db/schema";
import {
  recordDeletionTombstones,
  type TombstoneRow,
} from "@/lib/desktop-sync-tombstones";
import { lockCheckIn } from "@/lib/enterprise/check-in-lock";
import { assertEntryCompliant } from "@/lib/enterprise/compliance-guard";
import { assertEntryEditable } from "@/lib/enterprise/edit-guard";
import { lockEmployeeDay, recalculateFlexDay } from "@/lib/enterprise/flex";
import { ownTimeEntriesInOrg } from "@/lib/enterprise/time-entry-scope";
import {
  fitsTimeEntry,
  resolveBreakMinutes,
  unpaidBreakDeduction,
} from "@/lib/enterprise/timesheet";
import { loadOrgWorkSettings } from "@/lib/enterprise/work-settings";
import { logTimeEntryDeletions, logTimeEntryUpdates } from "@/lib/org-audit";
import {
  lookupProjectClientId,
  refundPrepaidForDeletion,
} from "@/lib/prepaid/entry-sync";
import { isBilledLocked } from "@/lib/time/billed-lock";
import {
  copenhagenDayEndExclusive,
  copenhagenDayStart,
  copenhagenToday,
  toCopenhagenDateStr,
} from "@/lib/time/copenhagen";
import { entryDateForStart } from "@/lib/timer/entry-date";
import { router } from "../../trpc";
import { lockPrepaidPackages } from "../prepaid";
import { organizationProcedure } from "./middleware";

type Tx = Parameters<Parameters<typeof DbType.transaction>[0]>[0];

export const enterpriseCheckInRouter = router({
  /**
   * getCheckInStatus — åben check-in (hvis nogen) + dagens afsluttede
   * fremmøde-registreringer.
   */
  getCheckInStatus: organizationProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    // Dansk dag uanset processens TZ (#649)
    const todayStr = copenhagenToday();
    const dayStart = copenhagenDayStart(todayStr);
    const dayEnd = copenhagenDayEndExclusive(todayStr);

    const [open, todayCompleted, orgSettings, profile] = await Promise.all([
      ctx.db.query.checkIns.findFirst({
        where: and(
          eq(checkIns.userId, userId),
          eq(checkIns.organizationId, ctx.orgId),
          isNull(checkIns.checkedOutAt),
        ),
        orderBy: [desc(checkIns.checkedInAt)],
      }),
      ctx.db.query.checkIns.findMany({
        where: and(
          eq(checkIns.userId, userId),
          eq(checkIns.organizationId, ctx.orgId),
          gte(checkIns.checkedInAt, dayStart),
          lt(checkIns.checkedInAt, dayEnd),
        ),
        orderBy: [desc(checkIns.checkedInAt)],
      }),
      loadOrgWorkSettings(ctx.db, ctx.orgId),
      ctx.db.query.employeeProfiles.findFirst({
        where: and(
          eq(employeeProfiles.userId, userId),
          eq(employeeProfiles.organizationId, ctx.orgId),
        ),
        columns: { breakMinutes: true },
      }),
    ]);

    const completedToday = todayCompleted.filter((c) => c.checkedOutAt);
    const presenceHours = completedToday.reduce((sum, c) => {
      if (!c.checkedOutAt) return sum;
      return (
        sum + (c.checkedOutAt.getTime() - c.checkedInAt.getTime()) / 3_600_000
      );
    }, 0);
    // Ubetalt pause (#449): vis dagens registrerede timer netto + fradraget
    const breakDeducted =
      orgSettings.breakPolicy === "unpaid_excluded"
        ? unpaidBreakDeduction(
            resolveBreakMinutes(profile, orgSettings),
            presenceHours,
          )
        : 0;

    return {
      open: open ?? null,
      todayHours: Math.round((presenceHours - breakDeducted) * 100) / 100,
      todayCount: completedToday.length,
      todayBreakDeductedHours: breakDeducted,
      breakPolicy: orgSettings.breakPolicy,
    };
  }),

  /** checkIn — registrér starttidspunkt. Fejler hvis man allerede er checket ind. */
  checkIn: organizationProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    return ctx.db.transaction(async (tx) => {
      // Databasen har ingen regel om højst én åben stempling, så to samtidige
      // check-ind (dobbeltklik, to faner) tager én ad gangen.
      await lockCheckIn(tx, { orgId: ctx.orgId, userId });
      // FOR UPDATE venter på en check-ud i gang og ser så, at den er lukket
      const [open] = await tx
        .select({ id: checkIns.id })
        .from(checkIns)
        .where(
          and(
            eq(checkIns.userId, userId),
            eq(checkIns.organizationId, ctx.orgId),
            isNull(checkIns.checkedOutAt),
          ),
        )
        .limit(1)
        .for("update");
      if (open) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "enterprise.checkin.already"),
        });
      }

      const [created] = await tx
        .insert(checkIns)
        .values({
          userId,
          organizationId: ctx.orgId,
          checkedInAt: new Date(),
        })
        .returning();
      return created;
    });
  }),

  /**
   * checkOut — afslut åben check-in og opret en tidsregistrering med
   * start/slut (intern tid uden projekt). Flex genberegnes for dagen.
   */
  checkOut: organizationProcedure
    .input(z.object({ checkInId: z.string().uuid() }).optional())
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Hele check-ud er én transaktion: enten er alt gemt, eller også er
      // brugeren stadig checket ind.
      const closeCheckIn = async (tx: Tx) => {
        // Alle brugerens åbne stemplinger låses først, så to samtidige
        // check-ud (dobbeltklik, to faner) tager én ad gangen: den næste ser
        // den første som lukket og dens pausefradrag som givet.
        const openCheckIns = await tx
          .select()
          .from(checkIns)
          .where(
            and(
              eq(checkIns.userId, userId),
              eq(checkIns.organizationId, ctx.orgId),
              isNull(checkIns.checkedOutAt),
            ),
          )
          .orderBy(desc(checkIns.checkedInAt), desc(checkIns.id))
          .for("update");
        const open = input?.checkInId
          ? openCheckIns.find(({ id }) => id === input.checkInId)
          : openCheckIns[0];
        if (!open) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: await tr("serverErrors", "enterprise.checkin.noneOpen"),
          });
        }

        // Samme danske dag som posten dateres på (#734)
        const day = toCopenhagenDateStr(open.checkedInAt);
        await lockEmployeeDay(tx, { userId, orgId: ctx.orgId, date: day });

        const now = new Date();
        const rawHours =
          Math.round(
            ((now.getTime() - open.checkedInAt.getTime()) / 3_600_000) * 100,
          ) / 100;

        // Glemt check-ud i over 41 dage: så mange timer kan en post ikke
        // rumme, og de er heller ikke arbejdet. Luk uden post og uden pause,
        // også i en låst uge, for ellers sidder medarbejderen fast (#1741).
        if (!fitsTimeEntry(rawHours)) {
          const [updated] = await tx
            .update(checkIns)
            .set({ checkedOutAt: now })
            .where(eq(checkIns.id, open.id))
            .returning();
          return {
            deletedEntries: [],
            result: {
              ...updated,
              hours: 0,
              breakDeductedHours: 0,
              complianceWarnings: [],
              hoursNotRecorded: true,
            },
          };
        }

        // Fælles redigeringsguard (#467): en check-ud skriver en tidspost på
        // check-ind-dagen — indsendt/godkendt uge eller lås afviser
        await assertEntryEditable(tx, {
          orgId: ctx.orgId,
          userId,
          role: ctx.orgRole,
          // Samme danske dato som posten gemmes på (#734)
          dates: [entryDateForStart(open.checkedInAt)],
        });

        // Arbejdstidsregler (E11, #469): en check-ud er et faktum, ikke en
        // plan — block nedgraderes til advarsel, så brugeren aldrig sidder
        // fast i "checket ind". Overtrædelsen fanges i compliance-oversigten.
        const complianceWarnings = await assertEntryCompliant(tx, {
          orgId: ctx.orgId,
          userId,
          candidate: {
            date: entryDateForStart(open.checkedInAt),
            hours: rawHours,
            startTime: open.checkedInAt,
            endTime: now,
          },
          neverBlock: true,
          enterpriseEnabled: ctx.modules.isEnabled("enterprise"),
        });

        // Ubetalt pause (#449): når dagens samlede tilstedeværelse passerer
        // 6 t, trækkes pausen fra — kun den del der ikke allerede er trukket
        // på dagens tidligere check-ud'er, så flere check-ind/ud samme dag
        // tilsammen giver præcis ét fradrag.
        const { hours, breakDeductedHours, carryOverHours, earlierEntryIds } =
          await applyBreakPolicyForDay(tx, {
            userId,
            orgId: ctx.orgId,
            day: open.checkedInAt,
            excludeCheckInId: open.id,
            sessionHours: rawHours,
          });

        // Fradrag større end sessionen (fx et kort check-ind sidst på dagen
        // der tipper totalen over 6 t): resten trækkes på dagens tidligere
        // fremmøde-poster, seneste først, så dagen samlet får præcis ét
        // fradrag (#452). Org-scoped (#445/#457): en post fra en anden org
        // med samme id-reference må aldrig røres.
        const carried = await deductFromEarlierEntries(tx, {
          userId,
          orgId: ctx.orgId,
          now,
          carryOverHours,
          earlierEntryIds,
        });
        if (!carried) return null;

        // Under ét minut: luk uden tidsregistrering (fejl-klik). Heller ingen
        // post når netto-timerne efter pausefradrag afrundes til 0.
        let timeEntryId: string | null = null;
        if (rawHours >= 0.02 && hours > 0) {
          const [entry] = await tx
            .insert(timeEntries)
            .values({
              userId,
              organizationId: ctx.orgId,
              description:
                breakDeductedHours > 0
                  ? `Fremmøde (pause fratrukket ${Math.round(breakDeductedHours * 60)} min)`
                  : "Fremmøde",
              hours: hours.toFixed(2),
              date: entryDateForStart(open.checkedInAt),
              startTime: open.checkedInAt,
              endTime: now,
              isBillable: false,
              source: "checkin",
            })
            .returning({ id: timeEntries.id });
          timeEntryId = entry.id;
        }

        const [updated] = await tx
          .update(checkIns)
          .set({ checkedOutAt: now, timeEntryId })
          .where(eq(checkIns.id, open.id))
          .returning();

        if (timeEntryId || carried.carryApplied) {
          await recalculateFlexDay(tx, {
            userId,
            orgId: ctx.orgId,
            date: day,
          });
        }

        return {
          deletedEntries: carried.deletedEntries,
          result: {
            ...updated,
            hours: timeEntryId ? hours : 0,
            breakDeductedHours: timeEntryId ? breakDeductedHours : 0,
            complianceWarnings: timeEntryId ? complianceWarnings : [],
            hoursNotRecorded: false,
          },
        };
      };

      let closed = await ctx.db.transaction(closeCheckIn);
      for (let retry = 0; closed === null && retry < 2; retry++) {
        closed = await ctx.db.transaction(closeCheckIn);
      }
      if (closed === null) {
        throw new TRPCError({
          code: "CONFLICT",
          message: await tr(
            "serverErrors",
            "enterprise.checkin.entriesChanged",
          ),
        });
      }
      // Efter commit, som i time.delete: skrivebordet skal høre om sletningen
      await recordDeletionTombstones(ctx.db, {
        entityType: "time_entry",
        rows: closed.deletedEntries,
      });
      return closed.result;
    }),
});

/**
 * Træk resten af pausen på dagens tidligere fremmøde-poster, seneste først.
 * `null`: en post skiftede klippekort undervejs. Intet er skrevet, og
 * kalderen prøver igen i en ny transaktion.
 */
async function deductFromEarlierEntries(
  tx: Tx,
  params: {
    userId: string;
    orgId: string;
    now: Date;
    carryOverHours: number;
    earlierEntryIds: string[];
  },
) {
  const { userId, orgId, now, earlierEntryIds } = params;
  let carryApplied = false;
  let remainingCarry = params.carryOverHours;
  const deletedEntries: TombstoneRow[] = [];
  if (remainingCarry <= 0) return { carryApplied, deletedEntries };

  const earlierEntries = and(
    inArray(timeEntries.id, earlierEntryIds),
    ownTimeEntriesInOrg(userId, orgId),
  );
  const cards = await tx
    .select({ id: timeEntries.prepaidPackageId })
    .from(timeEntries)
    .where(earlierEntries);
  const cardIds = new Set(cards.flatMap(({ id }) => id ?? []));
  // Som prepaid.bulkAssignEntries: kort før poster, i samme rækkefølge.
  // Låsen holder også en fakturering ude, til fradraget er skrevet.
  if (cardIds.size > 0) await lockPrepaidPackages(tx, [...cardIds]);
  const entries = await tx
    .select()
    .from(timeEntries)
    .where(earlierEntries)
    .orderBy(desc(timeEntries.date), desc(timeEntries.id))
    .for("update");
  // En post skiftede kort, mens vi ventede: prøv igen i en ny
  // transaktion, så det nye kort også låses før posterne.
  if (
    entries.some(
      ({ prepaidPackageId }) =>
        prepaidPackageId && !cardIds.has(prepaidPackageId),
    )
  ) {
    return null;
  }

  for (const entryId of earlierEntryIds) {
    if (remainingCarry <= 0) break;
    const entry = entries.find(({ id }) => id === entryId);
    // Fakturerede poster røres ikke (#702) — check-ud må aldrig fejle
    if (!entry || isBilledLocked(entry)) continue;
    const entryHours = Number(entry.hours);
    const take = Math.min(entryHours, remainingCarry);
    if (take <= 0) continue;
    const left = Math.round((entryHours - take) * 100) / 100;
    const ownEntry = and(
      eq(timeEntries.id, entry.id),
      ownTimeEntriesInOrg(userId, orgId),
    );
    const auditContext = {
      orgId,
      actorId: userId,
      reason: "break_deduction",
    };
    if (left > 0) {
      const [updated] = await tx
        .update(timeEntries)
        .set({ hours: left.toFixed(2), updatedAt: now })
        .where(ownEntry)
        .returning();
      await logTimeEntryUpdates(tx, auditContext, [
        { before: entry, after: updated },
      ]);
    } else {
      // Pausen tog hele posten. Ingen poster på 0 timer, som i checkOut:
      // nogle databaser afviser dem (check_positive_hours).
      // Stemplingen bliver stående uden post, og loggen har værdierne.
      await refundPrepaidForDeletion(tx, [entry]);
      await tx.delete(timeEntries).where(ownEntry);
      await logTimeEntryDeletions(tx, auditContext, [entry]);
      const clientId = await lookupProjectClientId(tx, entry.projectId);
      deletedEntries.push({ ...entry, project: { clientId } });
    }
    remainingCarry = Math.round((remainingCarry - take) * 100) / 100;
    carryApplied = true;
  }
  return { carryApplied, deletedEntries };
}

/**
 * Beregn netto-timer for én check-ud-session under org'ens pause-politik.
 * `paid_included`/`none` → ingen fradrag. `unpaid_excluded` → fradraget for
 * dagens samlede tilstedeværelse (tidligere lukkede check-ins + denne)
 * minus det fradrag der allerede er givet på de tidligere sessioner.
 */
async function applyBreakPolicyForDay(
  db: Parameters<typeof loadOrgWorkSettings>[0],
  params: {
    userId: string;
    orgId: string;
    day: Date;
    excludeCheckInId: string;
    sessionHours: number;
  },
): Promise<{
  hours: number;
  breakDeductedHours: number;
  /** Fradrag der ikke kunne rummes i sessionen — trækkes på tidligere poster. */
  carryOverHours: number;
  /** Dagens tidligere fremmøde-poster, seneste først. */
  earlierEntryIds: string[];
}> {
  const { userId, orgId, day, excludeCheckInId, sessionHours } = params;
  const orgSettings = await loadOrgWorkSettings(db, orgId);
  if (orgSettings.breakPolicy !== "unpaid_excluded") {
    return {
      hours: sessionHours,
      breakDeductedHours: 0,
      carryOverHours: 0,
      earlierEntryIds: [],
    };
  }

  // Den danske dag for check-in, uanset processens TZ (#649)
  const dayStr = toCopenhagenDateStr(day);
  const dayStart = copenhagenDayStart(dayStr);
  const dayEnd = copenhagenDayEndExclusive(dayStr);

  const [profile, earlier] = await Promise.all([
    db.query.employeeProfiles.findFirst({
      where: and(
        eq(employeeProfiles.userId, userId),
        eq(employeeProfiles.organizationId, orgId),
      ),
      columns: { breakMinutes: true },
    }),
    db.query.checkIns.findMany({
      where: and(
        eq(checkIns.userId, userId),
        eq(checkIns.organizationId, orgId),
        gte(checkIns.checkedInAt, dayStart),
        lt(checkIns.checkedInAt, dayEnd),
        isNotNull(checkIns.checkedOutAt),
        ne(checkIns.id, excludeCheckInId),
      ),
      columns: { checkedInAt: true, checkedOutAt: true, timeEntryId: true },
      orderBy: [desc(checkIns.checkedInAt)],
    }),
  ]);

  const breakMinutes = resolveBreakMinutes(profile, orgSettings);
  const earlierHours = earlier.reduce((sum, c) => {
    if (!c.checkedOutAt) return sum;
    return (
      sum + (c.checkedOutAt.getTime() - c.checkedInAt.getTime()) / 3_600_000
    );
  }, 0);
  const alreadyDeducted = unpaidBreakDeduction(breakMinutes, earlierHours);
  const totalDeduction = unpaidBreakDeduction(
    breakMinutes,
    earlierHours + sessionHours,
  );
  const deduction = Math.max(
    0,
    Math.round((totalDeduction - alreadyDeducted) * 100) / 100,
  );
  const appliedHere = Math.min(deduction, sessionHours);
  return {
    hours: Math.max(0, Math.round((sessionHours - deduction) * 100) / 100),
    breakDeductedHours: Math.round(appliedHere * 100) / 100,
    carryOverHours: Math.max(
      0,
      Math.round((deduction - appliedHere) * 100) / 100,
    ),
    earlierEntryIds: earlier
      .map((c) => c.timeEntryId)
      .filter((id): id is string => !!id),
  };
}
