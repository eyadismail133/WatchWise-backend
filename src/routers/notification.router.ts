import { z } from "zod";
import prisma from "../../lib/prisma.js";
import { protectedProcedure, router } from "../trpc.js";
import { socialUserSelect } from "../services/social-data.js";

export const notificationRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        cursor: z.number().int().optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await prisma.notification.findMany({
        where: { userId: ctx.userId },
        select: {
          id: true,
          type: true,
          tmdbId: true,
          mediaType: true,
          readAt: true,
          createdAt: true,
          actor: { select: socialUserSelect },
          suggestion: { select: { id: true, note: true, status: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor && { skip: 1, cursor: { id: input.cursor } }),
      });
      const hasMore = rows.length > input.limit;
      const items = hasMore ? rows.slice(0, input.limit) : rows;
      return { items, nextCursor: hasMore ? items[items.length - 1].id : undefined };
    }),

  unreadCount: protectedProcedure.query(async ({ ctx }) => {
    const count = await prisma.notification.count({ where: { userId: ctx.userId, readAt: null } });
    return { count };
  }),

  // Mark the given notifications read, or all of them when no ids are passed
  markRead: protectedProcedure
    .input(z.object({ ids: z.array(z.number().int()).max(100).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const { count } = await prisma.notification.updateMany({
        where: { userId: ctx.userId, readAt: null, ...(input?.ids && { id: { in: input.ids } }) },
        data: { readAt: new Date() },
      });
      return { updated: count };
    }),
});
