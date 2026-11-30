import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, protectedProcedure, rateLimitedProcedure } from "../trpc.js";
import prisma from "../../lib/prisma.js";
import { NotificationType } from "../../generated/prisma/index.js";
import { REACTION_TYPES, reactionSummaries, withReactions } from "../services/reactions.js";
import { profileWhere } from "../services/profile-handle.js";

const cursorInput = z.object({
  cursor: z.string().optional(), // "<createdAt ISO>_<id>"
  limit: z.number().min(1).max(50).default(20),
});

function parseCursor(cursor?: string) {
  if (!cursor) return undefined;
  const [iso, idStr] = cursor.split("_");
  return { createdAt: new Date(iso), id: parseInt(idStr, 10) };
}

function buildCursor(createdAt: Date, id: number) {
  return `${createdAt.toISOString()}_${id}`;
}

export const activityRouter = router({
  // A user's own activity timeline (privacy-enforced)
  userActivity: publicProcedure
    .input(z.object({ username: z.string(), ...cursorInput.shape }))
    .query(async ({ input, ctx }) => {
      const { username, cursor, limit } = input;

      const user = await prisma.user.findUnique({
        where: profileWhere(username),
        select: { id: true, isActivityPublic: true },
      });
      if (!user) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });

      const isOwner = ctx.userId === user.id;
      if (!isOwner && !user.isActivityPublic) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This user's activity is private." });
      }

      const parsed = parseCursor(cursor);
      const activities = await prisma.activity.findMany({
        where: {
          userId: user.id,
          ...(parsed && {
            OR: [
              { createdAt: { lt: parsed.createdAt } },
              { createdAt: parsed.createdAt, id: { lt: parsed.id } },
            ],
          }),
        },
        include: {
          user: { select: { id: true, name: true, username: true, image: true, avatar: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });

      const hasMore = activities.length > limit;
      const items = hasMore ? activities.slice(0, limit) : activities;
      const nextCursor = hasMore ? buildCursor(items[items.length - 1].createdAt, items[items.length - 1].id) : undefined;
      return { items: await withReactions(items, ctx.userId ?? null), nextCursor };
    }),

  // Following feed — activities from users I follow
  feed: protectedProcedure
    .input(cursorInput)
    .query(async ({ input, ctx }) => {
      const { cursor, limit } = input;

      // Only people whose activity is public: privacy applies to the feed too,
      // not just to the profile timeline.
      const followingRows = await prisma.follow.findMany({
        where: { followerId: ctx.userId, following: { isActivityPublic: true } },
        select: { followingId: true },
      });
      const followingIds = followingRows.map((r) => r.followingId);

      if (followingIds.length === 0) return { items: [], nextCursor: undefined };

      const parsed = parseCursor(cursor);
      const activities = await prisma.activity.findMany({
        where: {
          userId: { in: followingIds },
          ...(parsed && {
            OR: [
              { createdAt: { lt: parsed.createdAt } },
              { createdAt: parsed.createdAt, id: { lt: parsed.id } },
            ],
          }),
        },
        include: {
          user: { select: { id: true, name: true, username: true, image: true, avatar: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });

      const hasMore = activities.length > limit;
      const items = hasMore ? activities.slice(0, limit) : activities;
      const nextCursor = hasMore ? buildCursor(items[items.length - 1].createdAt, items[items.length - 1].id) : undefined;
      return { items: await withReactions(items, ctx.userId ?? null), nextCursor };
    }),

  // Set, change or clear (type: null) my reaction on an activity item I can see
  react: rateLimitedProcedure
    .input(z.object({ activityId: z.number().int(), type: z.enum(REACTION_TYPES).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const activity = await prisma.activity.findUnique({
        where: { id: input.activityId },
        select: { id: true, userId: true, tmdbId: true, mediaType: true, user: { select: { isActivityPublic: true } } },
      });
      if (!activity || (activity.userId !== ctx.userId && !activity.user.isActivityPublic)) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Activity not found" });
      }

      const where = { activityId_userId: { activityId: activity.id, userId: ctx.userId } };
      if (input.type === null) {
        await prisma.activityReaction.deleteMany({ where: { activityId: activity.id, userId: ctx.userId } });
      } else {
        const existing = await prisma.activityReaction.findUnique({ where, select: { id: true } });
        await prisma.activityReaction.upsert({
          where,
          create: { activityId: activity.id, userId: ctx.userId, type: input.type },
          update: { type: input.type },
        });
        // Notify on a first reaction only (not on switching emoji), once while unread.
        if (!existing && activity.userId !== ctx.userId) {
          try {
            const unread = await prisma.notification.findFirst({
              where: {
                userId: activity.userId,
                actorId: ctx.userId,
                type: NotificationType.activity_reaction,
                tmdbId: activity.tmdbId,
                readAt: null,
              },
              select: { id: true },
            });
            if (!unread) {
              await prisma.notification.create({
                data: {
                  userId: activity.userId,
                  actorId: ctx.userId,
                  type: NotificationType.activity_reaction,
                  tmdbId: activity.tmdbId,
                  mediaType: activity.mediaType,
                },
              });
            }
          } catch (err) {
            console.error("[activity] reaction notification failed:", err);
          }
        }
      }

      const summary = (await reactionSummaries([activity.id], ctx.userId)).get(activity.id)!;
      return { activityId: activity.id, ...summary };
    }),
});
