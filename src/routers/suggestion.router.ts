import { z } from "zod";
import { TRPCError } from "@trpc/server";
import prisma from "../../lib/prisma.js";
import { protectedProcedure, rateLimitedProcedure, router } from "../trpc.js";
import { socialUserSelect } from "../services/social-data.js";
import { onSuggestionSent } from "../services/social-events.js";

const tmdbRefInput = z.object({
  tmdbId: z.number().int().positive(),
  mediaType: z.enum(["movie", "tv"]),
});

const pageInput = z.object({
  cursor: z.number().int().optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

/** Most people a single send may target, to keep this from becoming a spam tool. */
export const MAX_RECIPIENTS = 10;

const suggestionSelect = {
  id: true,
  tmdbId: true,
  mediaType: true,
  note: true,
  status: true,
  createdAt: true,
  respondedAt: true,
} as const;

function page<T extends { id: number }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : undefined };
}

export const suggestionRouter = router({
  // People I can send to: anyone who follows me (they opted in to hearing from me)
  recipients: protectedProcedure
    .input(z.object({ q: z.string().trim().max(100).optional(), ...tmdbRefInput.partial().shape }).optional())
    .query(async ({ ctx, input }) => {
      const q = input?.q?.toLowerCase();
      const rows = await prisma.follow.findMany({
        where: {
          followingId: ctx.userId,
          follower: {
            username: { not: null },
            ...(q && {
              OR: [
                { username: { contains: q, mode: "insensitive" as const } },
                { name: { contains: q, mode: "insensitive" as const } },
              ],
            }),
          },
        },
        select: { follower: { select: socialUserSelect } },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      const users = rows.map((r) => r.follower);

      let alreadySent = new Set<number>();
      if (input?.tmdbId && input.mediaType && users.length) {
        const sent = await prisma.titleSuggestion.findMany({
          where: { senderId: ctx.userId, tmdbId: input.tmdbId, mediaType: input.mediaType, recipientId: { in: users.map((u) => u.id) } },
          select: { recipientId: true },
        });
        alreadySent = new Set(sent.map((s) => s.recipientId));
      }
      return { items: users.map((user) => ({ user, alreadySent: alreadySent.has(user.id) })) };
    }),

  send: rateLimitedProcedure
    .input(
      tmdbRefInput.extend({
        recipientIds: z.array(z.number().int()).min(1).max(MAX_RECIPIENTS),
        note: z.string().trim().max(280).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const requested = [...new Set(input.recipientIds)].filter((id) => id !== ctx.userId);
      const eligibleRows = await prisma.follow.findMany({
        where: { followingId: ctx.userId, followerId: { in: requested } },
        select: { followerId: true },
      });
      const eligible = eligibleRows.map((r) => r.followerId);
      if (eligible.length === 0) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You can only send titles to people who follow you." });
      }

      const note = input.note ? input.note : null;
      const alreadyWatched: number[] = [];
      for (const recipientId of eligible) {
        const where = {
          senderId_recipientId_tmdbId_mediaType: {
            senderId: ctx.userId,
            recipientId,
            tmdbId: input.tmdbId,
            mediaType: input.mediaType,
          },
        };
        const existing = await prisma.titleSuggestion.findUnique({ where, select: { status: true } });
        if (existing?.status === "watched") {
          alreadyWatched.push(recipientId);
          continue;
        }
        const suggestion = await prisma.titleSuggestion.upsert({
          where,
          create: { senderId: ctx.userId, recipientId, tmdbId: input.tmdbId, mediaType: input.mediaType, note },
          // Re-sending moves it back to the top of their inbox and reopens a dismissed one.
          update: { note, createdAt: new Date(), status: existing?.status === "added" ? "added" : "pending", respondedAt: null },
          select: { id: true, senderId: true, recipientId: true, tmdbId: true, mediaType: true },
        });
        await onSuggestionSent(suggestion);
      }

      return {
        sent: eligible.length - alreadyWatched.length,
        alreadyWatched,
        notFollowingYou: requested.filter((id) => !eligible.includes(id)),
      };
    }),

  // Titles people sent me
  inbox: protectedProcedure
    .input(pageInput.extend({ status: z.enum(["open", "all"]).default("open") }))
    .query(async ({ ctx, input }) => {
      const rows = await prisma.titleSuggestion.findMany({
        where: {
          recipientId: ctx.userId,
          ...(input.status === "open" && { status: { in: ["pending", "added"] } }),
        },
        select: { ...suggestionSelect, sender: { select: socialUserSelect } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor && { skip: 1, cursor: { id: input.cursor } }),
      });
      return page(rows, input.limit);
    }),

  // Titles I sent, with whether each person watched them
  sent: protectedProcedure.input(pageInput).query(async ({ ctx, input }) => {
    const rows = await prisma.titleSuggestion.findMany({
      where: { senderId: ctx.userId },
      select: { ...suggestionSelect, recipient: { select: socialUserSelect } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
      ...(input.cursor && { skip: 1, cursor: { id: input.cursor } }),
    });
    return page(rows, input.limit);
  }),

  respond: protectedProcedure
    .input(z.object({ id: z.number().int(), action: z.enum(["add", "dismiss"]) }))
    .mutation(async ({ ctx, input }) => {
      const suggestion = await prisma.titleSuggestion.findFirst({
        where: { id: input.id, recipientId: ctx.userId },
        select: { id: true, tmdbId: true, mediaType: true, status: true },
      });
      if (!suggestion) throw new TRPCError({ code: "NOT_FOUND", message: "Suggestion not found" });

      if (input.action === "add") {
        // Never downgrade a title already marked watched.
        const existing = await prisma.watchlistItem.findUnique({
          where: { userId_tmdbId_mediaType: { userId: ctx.userId, tmdbId: suggestion.tmdbId, mediaType: suggestion.mediaType } },
          select: { status: true },
        });
        if (!existing) {
          await prisma.watchlistItem.create({
            data: { userId: ctx.userId, tmdbId: suggestion.tmdbId, mediaType: suggestion.mediaType, status: "want_to_watch" },
          });
        }
        const status = existing?.status === "watched" ? "watched" : "added";
        return prisma.titleSuggestion.update({
          where: { id: suggestion.id },
          data: { status, respondedAt: new Date() },
          select: suggestionSelect,
        });
      }

      return prisma.titleSuggestion.update({
        where: { id: suggestion.id },
        data: { status: "dismissed", respondedAt: new Date() },
        select: suggestionSelect,
      });
    }),
});
