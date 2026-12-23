import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import { isAIAvailable } from "@/lib/ai";
import { parseTimeEntryWithAI } from "@/lib/ai/time-entry-parser";
import {
  type AIMeter,
  createAIMeter,
  logModelName,
  meterAI,
} from "@/lib/ai/usage";
import { db } from "@/lib/db";
import { aiProcessingLogs, clients, projects } from "@/lib/db/schema";
import { parseFreetextEntry } from "@/lib/time/freetext-parser";
import { rateLimiter, userRateLimitKey } from "@/lib/utils/rate-limiter";
import { protectedProcedure, router } from "../trpc";
import { getAccessibleClientIds } from "./clientAccess";

/**
 * Kontekst for funktioner, der før brugte serverens fælles nøgle: org-samtykke
 * er stadig en betingelse (#1355), men serverens AI må bruges.
 */
function sharedAIContext(ctx: {
  session: { user: { id: string } };
  orgId?: string | null;
}) {
  return {
    userId: ctx.session.user.id,
    orgId: ctx.orgId ?? null,
    allowSystem: true,
  };
}

/** Model, token count and organization for an aiProcessingLogs row */
function logUsage(
  meter: AIMeter,
  ctx: { orgId?: string | null },
  fallbackModel = "rule-based",
) {
  return {
    organizationId: ctx.orgId ?? null,
    model: logModelName(meter.model ?? fallbackModel),
    tokenCount: meter.tokens,
  };
}

export const aiRouter = router({
  // Check if AI is enabled
  // Kan AI bruges her: model sat op OG organisationens samtykke (#1355)
  isEnabled: protectedProcedure.query(async ({ ctx }) => {
    return { enabled: await isAIAvailable(sharedAIContext(ctx)) };
  }),

  // "Skriv hvad du lavede" (#681): AI-fallback kun med brugerens egen nøgle.
  // Den fælles server-AI bruges bevidst ikke her (undtagen AI_SYSTEM_FOR_ALL).
  timeEntryFallbackStatus: protectedProcedure.query(async ({ ctx }) => {
    return {
      enabled: await isAIAvailable({
        userId: ctx.session.user.id,
        orgId: ctx.orgId,
      }),
    };
  }),

  parseTimeEntry: protectedProcedure
    .input(
      z.object({
        text: z.string().trim().min(1).max(500),
        today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.session.user.id;
      await rateLimiter.checkOrThrow(
        userRateLimitKey(userId, "ai.parseTimeEntry"),
        "ai",
      );

      if (!(await isAIAvailable({ userId, orgId: ctx.orgId }))) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: await tr("serverErrors", "ai.noOwnKey"),
        });
      }

      // Samme scoping som clients.list/projects.list: org (eller bruger) +
      // medlemmets klientadgang, kun aktive klienter og projekter.
      const accessibleIds = ctx.orgId
        ? await getAccessibleClientIds(ctx.db, userId, ctx.orgId)
        : null;
      const clientRows =
        accessibleIds !== null && accessibleIds.length === 0
          ? []
          : await ctx.db.query.clients.findMany({
              where: and(
                ctx.orgId
                  ? eq(clients.organizationId, ctx.orgId)
                  : eq(clients.userId, userId),
                eq(clients.isArchived, false),
                accessibleIds !== null
                  ? inArray(clients.id, accessibleIds)
                  : undefined,
              ),
              columns: { id: true, name: true, company: true },
              // Samme sortering og loft som clients.list, så serverens
              // deterministiske gentjek ser samme navne som UI'et.
              orderBy: [asc(sql`lower(${clients.name})`)],
              limit: 500,
            });
      const projectRows = await ctx.db.query.projects.findMany({
        where: and(
          ctx.orgId
            ? eq(projects.organizationId, ctx.orgId)
            : eq(projects.userId, userId),
          or(
            isNull(projects.status),
            notInArray(projects.status, ["archived", "completed"]),
          ),
        ),
        columns: { id: true, name: true, clientId: true },
        orderBy: [asc(sql`lower(${projects.name})`)],
        limit: 500,
      });
      const visibleProjects =
        accessibleIds === null
          ? projectRows
          : projectRows.filter(
              (p) => p.clientId === null || accessibleIds.includes(p.clientId),
            );

      // Fallback kun når den deterministiske parser ikke slog til
      const deterministic = parseFreetextEntry(input.text, {
        today: input.today,
        clients: clientRows,
        projects: visibleProjects,
      });
      if (deterministic.missing.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "ai.fillableWithoutAi"),
        });
      }

      const startTime = Date.now();
      const meter = createAIMeter();
      try {
        const { suggestion, model } = await meterAI(meter, () =>
          parseTimeEntryWithAI({
            userId,
            orgId: ctx.orgId,
            text: input.text,
            today: input.today,
            clients: clientRows,
            projects: visibleProjects,
          }),
        );

        await db.insert(aiProcessingLogs).values({
          userId,
          sourceType: "time_entry",
          operation: "parse_time_entry",
          ...logUsage(meter, ctx, model),
          inputData: {
            textLength: input.text.length,
            missing: deterministic.missing,
          },
          outputData: suggestion,
          status: "success",
          processingTimeMs: Date.now() - startTime,
        });

        return { suggestion, model };
      } catch (error) {
        await db.insert(aiProcessingLogs).values({
          userId,
          sourceType: "time_entry",
          operation: "parse_time_entry",
          ...logUsage(meter, ctx, "byok"),
          inputData: { textLength: input.text.length },
          status: "error",
          errorMessage:
            error instanceof Error ? error.message : "Unknown error",
          processingTimeMs: Date.now() - startTime,
        });
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr("serverErrors", "ai.providerFailed"),
        });
      }
    }),

  // Get AI processing stats for user
  getStats: protectedProcedure.query(async ({ ctx }) => {
    const logs = await db.query.aiProcessingLogs.findMany({
      where: eq(aiProcessingLogs.userId, ctx.session.user.id),
      orderBy: (logs, { desc }) => [desc(logs.createdAt)],
      limit: 100,
    });

    const totalCalls = logs.length;
    const successfulCalls = logs.filter((l) => l.status === "success").length;
    const logsWithConfidence = logs.filter((l) => l.confidence);
    const averageConfidence =
      logsWithConfidence.length > 0
        ? logsWithConfidence.reduce(
            (sum, l) => sum + parseFloat(l.confidence || "0"),
            0,
          ) / logsWithConfidence.length
        : 0;
    const averageProcessingTime =
      logs.length > 0
        ? logs.reduce((sum, l) => sum + (l.processingTimeMs || 0), 0) /
          logs.length
        : 0;

    // Group by operation
    const operationBreakdown = logs.reduce(
      (acc, log) => {
        acc[log.operation] = (acc[log.operation] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );

    return {
      totalCalls,
      successfulCalls,
      successRate: totalCalls > 0 ? successfulCalls / totalCalls : 0,
      averageConfidence,
      averageProcessingTime: Math.round(averageProcessingTime),
      operationBreakdown,
      aiEnabled: await isAIAvailable(sharedAIContext(ctx)),
    };
  }),
});
