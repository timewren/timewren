import { and, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { st, tr } from "@/i18n/server-text";
import type { db as DbType } from "@/lib/db";
import { clients, projects, timerTemplates } from "@/lib/db/schema";
import { protectedProcedure, router } from "../trpc";
import { assertClientAccess, getAccessibleClientIds } from "./clientAccess";

const timerTemplateInput = z.object({
  name: z.string().min(1, { error: () => st("zod.nameRequired") }),
  projectId: z.string().uuid().optional().nullable(),
  clientId: z.string().uuid().optional().nullable(),
  description: z.string().optional(),
  color: z.string().optional(),
  isFavorite: z.boolean().optional(),
});

/**
 * Skabeloner er personlige, men hører til den org, de er oprettet i: i en
 * anden org (eller efter at have forladt orgen) må de hverken læses, ændres
 * eller bruges. Ældre skabeloner uden org forbliver synlige for ejeren.
 */
function ownTemplate(userId: string, orgId: string | null) {
  return and(
    eq(timerTemplates.userId, userId),
    orgId
      ? or(
          eq(timerTemplates.organizationId, orgId),
          isNull(timerTemplates.organizationId),
        )
      : undefined,
  );
}

/** Må medlemmet se skabelonens kunde, direkte og via projektet? */
async function templateClientFilter(
  db: typeof DbType,
  userId: string,
  orgId: string | null,
) {
  const accessible = orgId
    ? await getAccessibleClientIds(db, userId, orgId)
    : null;
  return (template: {
    clientId: string | null;
    project: { clientId: string | null } | null;
  }) =>
    accessible === null ||
    [template.clientId, template.project?.clientId].every(
      (id) => !id || accessible.includes(id),
    );
}

export const timerTemplatesRouter = router({
  // List all timer templates for current user
  list: protectedProcedure
    .input(
      z
        .object({
          favoritesOnly: z.boolean().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const conditions = [ownTemplate(userId, ctx.orgId)];

      if (input?.favoritesOnly) {
        conditions.push(eq(timerTemplates.isFavorite, true));
      }

      const templates = await ctx.db.query.timerTemplates.findMany({
        where: and(...conditions),
        orderBy: [
          desc(timerTemplates.isFavorite),
          desc(timerTemplates.usageCount),
          desc(timerTemplates.lastUsedAt),
        ],
        with: {
          project: {
            with: {
              client: true,
            },
          },
          client: true,
        },
      });

      return templates.filter(
        await templateClientFilter(ctx.db, userId, ctx.orgId),
      );
    }),

  // Get template by ID
  getById: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const template = await ctx.db.query.timerTemplates.findFirst({
        where: and(
          eq(timerTemplates.id, input.id),
          ownTemplate(userId, ctx.orgId),
        ),
        with: {
          project: {
            with: {
              client: true,
            },
          },
          client: true,
        },
      });

      const visible = await templateClientFilter(ctx.db, userId, ctx.orgId);
      if (!template || !visible(template)) {
        throw new Error(await tr("serverErrors", "common.templateNotFound"));
      }

      return template;
    }),

  // Create timer template
  create: protectedProcedure
    .input(timerTemplateInput)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Verify project belongs to user if provided
      if (input.projectId) {
        const project = await ctx.db.query.projects.findFirst({
          where: and(
            eq(projects.id, input.projectId),
            ctx.orgId
              ? eq(projects.organizationId, ctx.orgId)
              : eq(projects.userId, userId),
          ),
        });
        if (!project) {
          throw new Error(await tr("serverErrors", "common.projectNotFound"));
        }
        await assertClientAccess(ctx.db, userId, ctx.orgId, project.clientId);
      }

      // Verify client belongs to user if provided
      if (input.clientId) {
        const client = await ctx.db.query.clients.findFirst({
          where: and(
            eq(clients.id, input.clientId),
            ctx.orgId
              ? eq(clients.organizationId, ctx.orgId)
              : eq(clients.userId, userId),
          ),
        });
        if (!client) {
          throw new Error(await tr("serverErrors", "common.clientNotFound"));
        }
        await assertClientAccess(ctx.db, userId, ctx.orgId, client.id);
      }

      const [newTemplate] = await ctx.db
        .insert(timerTemplates)
        .values({
          userId,
          organizationId: ctx.orgId,
          name: input.name,
          projectId: input.projectId || null,
          clientId: input.clientId || null,
          description: input.description || null,
          color: input.color || "#3b82f6",
          isFavorite: input.isFavorite || false,
        })
        .returning();

      return newTemplate;
    }),

  // Update timer template
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        data: timerTemplateInput,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const existing = await ctx.db.query.timerTemplates.findFirst({
        where: and(
          eq(timerTemplates.id, input.id),
          ownTemplate(userId, ctx.orgId),
        ),
      });

      if (!existing) {
        throw new Error(await tr("serverErrors", "common.templateNotFound"));
      }

      // Verify project belongs to user if provided
      if (input.data.projectId) {
        const project = await ctx.db.query.projects.findFirst({
          where: and(
            eq(projects.id, input.data.projectId),
            ctx.orgId
              ? eq(projects.organizationId, ctx.orgId)
              : eq(projects.userId, userId),
          ),
        });
        if (!project) {
          throw new Error(await tr("serverErrors", "common.projectNotFound"));
        }
        await assertClientAccess(ctx.db, userId, ctx.orgId, project.clientId);
      }

      // Verify client belongs to user if provided
      if (input.data.clientId) {
        const client = await ctx.db.query.clients.findFirst({
          where: and(
            eq(clients.id, input.data.clientId),
            ctx.orgId
              ? eq(clients.organizationId, ctx.orgId)
              : eq(clients.userId, userId),
          ),
        });
        if (!client) {
          throw new Error(await tr("serverErrors", "common.clientNotFound"));
        }
        await assertClientAccess(ctx.db, userId, ctx.orgId, client.id);
      }

      const [updatedTemplate] = await ctx.db
        .update(timerTemplates)
        .set({
          name: input.data.name,
          projectId: input.data.projectId || null,
          clientId: input.data.clientId || null,
          description: input.data.description || null,
          color: input.data.color,
          isFavorite: input.data.isFavorite,
          updatedAt: new Date(),
        })
        .where(eq(timerTemplates.id, input.id))
        .returning();

      return updatedTemplate;
    }),

  // Toggle favorite status
  toggleFavorite: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const existing = await ctx.db.query.timerTemplates.findFirst({
        where: and(
          eq(timerTemplates.id, input.id),
          ownTemplate(userId, ctx.orgId),
        ),
      });

      if (!existing) {
        throw new Error(await tr("serverErrors", "common.templateNotFound"));
      }

      const [updatedTemplate] = await ctx.db
        .update(timerTemplates)
        .set({
          isFavorite: !existing.isFavorite,
          updatedAt: new Date(),
        })
        .where(eq(timerTemplates.id, input.id))
        .returning();

      return updatedTemplate;
    }),

  // Record template usage (increment counter and update lastUsedAt)
  recordUsage: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const existing = await ctx.db.query.timerTemplates.findFirst({
        where: and(
          eq(timerTemplates.id, input.id),
          ownTemplate(userId, ctx.orgId),
        ),
      });

      if (!existing) {
        throw new Error(await tr("serverErrors", "common.templateNotFound"));
      }

      const [updatedTemplate] = await ctx.db
        .update(timerTemplates)
        .set({
          usageCount: (existing.usageCount || 0) + 1,
          lastUsedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(timerTemplates.id, input.id))
        .returning();

      return updatedTemplate;
    }),

  // Delete timer template
  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      const existing = await ctx.db.query.timerTemplates.findFirst({
        where: and(
          eq(timerTemplates.id, input.id),
          ownTemplate(userId, ctx.orgId),
        ),
      });

      if (!existing) {
        throw new Error(await tr("serverErrors", "common.templateNotFound"));
      }

      await ctx.db
        .delete(timerTemplates)
        .where(eq(timerTemplates.id, input.id));

      return { success: true };
    }),
});
