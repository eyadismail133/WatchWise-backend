import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, publicProcedure, rateLimitedProcedure } from "../trpc.js";
import prisma from "../../lib/prisma.js";
import { recordActivity } from "../services/activity.js";
import { ActivityType } from "../../generated/prisma/index.js";
import { computeTasteMatch, matchLabel } from "../services/taste-match.js";
import { loadMatchInputs, socialUserSelect } from "../services/social-data.js";
import { onFollowed } from "../services/social-events.js";
import { computeBlend } from "../services/blend.js";

const tmdbRefInput = z.object({
  tmdbId: z.number().int().positive(),
  mediaType: z.enum(["movie", "tv"]),
});

/** IDs of people I follow whose watchlist is public: the only libraries social signals may reveal. */
async function visibleFollowingIds(userId: number) {
  const rows = await prisma.follow.findMany({
    where: { followerId: userId, following: { isWatchlistPublic: true } },
    select: { followingId: true },
  });
  return rows.map((r) => r.followingId);
}

type SignalStatus = "want_to_watch" | "watched" | null;

/** Merge watchlist and favorite rows into one signal per (user, title). */
function mergeSignals(
  watchlist: { userId: number; tmdbId: number; mediaType: "movie" | "tv"; status: string; userRating: number | null; updatedAt: Date }[],
  favorites: { userId: number; tmdbId: number; mediaType: "movie" | "tv"; createdAt: Date }[],
) {
  const merged = new Map<
    string,
    { userId: number; tmdbId: number; mediaType: "movie" | "tv"; status: SignalStatus; rating: number | null; favorite: boolean; at: Date }
  >();
  for (const w of watchlist) {
    if (w.status !== "want_to_watch" && w.status !== "watched") continue;
    merged.set(`${w.userId}:${w.mediaType}:${w.tmdbId}`, {
      userId: w.userId,
      tmdbId: w.tmdbId,
      mediaType: w.mediaType,
      status: w.status,
      rating: w.userRating,
      favorite: false,
      at: w.updatedAt,
    });
  }
  for (const f of favorites) {
    const k = `${f.userId}:${f.mediaType}:${f.tmdbId}`;
    const prev = merged.get(k);
    if (prev) prev.favorite = true;
    else merged.set(k, { userId: f.userId, tmdbId: f.tmdbId, mediaType: f.mediaType, status: null, rating: null, favorite: true, at: f.createdAt });
  }
  return [...merged.values()];
}

export const socialRouter = router({
  follow: rateLimitedProcedure
    .input(z.object({ userId: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      if (input.userId === ctx.userId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You cannot follow yourself." });
      }
      const target = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { id: true, name: true, username: true },
      });
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });

      try {
        await prisma.follow.create({
          data: { followerId: ctx.userId, followingId: input.userId },
        });
      } catch (err: any) {
        if (err?.code === "P2002") return { ok: true }; // already following — idempotent
        throw err;
      }

      await onFollowed(ctx.userId, input.userId);
      await recordActivity(ctx.userId, ActivityType.followed_user, {
        metadata: {
          targetUserId: input.userId,
          targetName: target.name,
          targetUsername: target.username,
        },
      });
      return { ok: true };
    }),

  unfollow: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .mutation(async ({ input, ctx }) => {
      await prisma.follow.deleteMany({
        where: { followerId: ctx.userId, followingId: input.userId },
      });
      return { ok: true };
    }),

  isFollowing: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ input, ctx }) => {
      const row = await prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: ctx.userId, followingId: input.userId } },
        select: { id: true },
      });
      return { isFollowing: !!row };
    }),

  followCounts: publicProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ input }) => {
      const [followers, following] = await Promise.all([
        prisma.follow.count({ where: { followingId: input.userId } }),
        prisma.follow.count({ where: { followerId: input.userId } }),
      ]);
      return { followers, following };
    }),

  listFollowers: publicProcedure
    .input(z.object({ userId: z.number().int(), cursor: z.number().optional(), limit: z.number().min(1).max(50).default(20) }))
    .query(async ({ input }) => {
      const { userId, cursor, limit } = input;
      const rows = await prisma.follow.findMany({
        where: { followingId: userId },
        include: {
          follower: {
            select: { id: true, name: true, username: true, image: true, avatar: true },
          },
        },
        orderBy: { createdAt: "desc" },
        take: limit + 1,
        ...(cursor && { skip: 1, cursor: { id: cursor } }),
      });
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      return { items: items.map((r) => r.follower), nextCursor: hasMore ? items[items.length - 1].id : undefined };
    }),

  listFollowing: publicProcedure
    .input(z.object({ userId: z.number().int(), cursor: z.number().optional(), limit: z.number().min(1).max(50).default(20) }))
    .query(async ({ input }) => {
      const { userId, cursor, limit } = input;
      const rows = await prisma.follow.findMany({
        where: { followerId: userId },
        include: {
          following: {
            select: { id: true, name: true, username: true, image: true, avatar: true },
          },
        },
        orderBy: { createdAt: "desc" },
        take: limit + 1,
        ...(cursor && { skip: 1, cursor: { id: cursor } }),
      });
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      return { items: items.map((r) => r.following), nextCursor: hasMore ? items[items.length - 1].id : undefined };
    }),

  // Which people I follow have this title in their (public) library, and how they feel about it
  friendsOnTitle: protectedProcedure.input(tmdbRefInput).query(async ({ ctx, input }) => {
    const ids = await visibleFollowingIds(ctx.userId);
    if (ids.length === 0) return { items: [] };

    const where = { userId: { in: ids }, tmdbId: input.tmdbId, mediaType: input.mediaType };
    const [watchlist, favorites] = await Promise.all([
      prisma.watchlistItem.findMany({
        where,
        select: { userId: true, tmdbId: true, mediaType: true, status: true, userRating: true, updatedAt: true },
      }),
      prisma.favorite.findMany({ where, select: { userId: true, tmdbId: true, mediaType: true, createdAt: true } }),
    ]);
    const signals = mergeSignals(watchlist, favorites);
    if (signals.length === 0) return { items: [] };

    const users = await prisma.user.findMany({
      where: { id: { in: signals.map((x) => x.userId) } },
      select: socialUserSelect,
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const rank = (x: (typeof signals)[number]) => (x.favorite ? 3 : 0) + (x.rating ?? 0) / 2 + (x.status === "watched" ? 1 : 0);

    return {
      items: signals
        .filter((x) => byId.has(x.userId))
        .sort((a, b) => rank(b) - rank(a) || b.at.getTime() - a.at.getTime())
        .map((x) => ({
          user: byId.get(x.userId)!,
          status: x.status,
          rating: x.rating,
          favorite: x.favorite,
          at: x.at,
        })),
    };
  }),

  // Compact index of what people I follow have saved, so every poster can show friend avatars from one cached query
  friendSignals: protectedProcedure.query(async ({ ctx }) => {
    const ids = await visibleFollowingIds(ctx.userId);
    if (ids.length === 0) return { friends: [], items: [] };

    const [friends, watchlist, favorites] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ids } }, select: socialUserSelect }),
      prisma.watchlistItem.findMany({
        where: { userId: { in: ids }, status: { in: ["want_to_watch", "watched"] } },
        select: { userId: true, tmdbId: true, mediaType: true, status: true, userRating: true, updatedAt: true },
        orderBy: { updatedAt: "desc" },
        take: 1500,
      }),
      prisma.favorite.findMany({
        where: { userId: { in: ids } },
        select: { userId: true, tmdbId: true, mediaType: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 500,
      }),
    ]);

    return {
      friends,
      items: mergeSignals(watchlist, favorites).map((x) => ({
        userId: x.userId,
        tmdbId: x.tmdbId,
        mediaType: x.mediaType,
        status: x.status,
        rating: x.rating,
        favorite: x.favorite,
      })),
    };
  }),

  // How closely my taste matches another user's, with the titles that explain it
  tasteMatch: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      if (input.userId === ctx.userId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "You always match yourself." });
      }
      const target = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { id: true, isWatchlistPublic: true },
      });
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });

      // A private watchlist still contributes its owner's AI taste profile, but no titles.
      const inputs = await loadMatchInputs([ctx.userId, target.id], (id) => id === ctx.userId || target.isWatchlistPublic);
      const result = computeTasteMatch(inputs.get(ctx.userId)!, inputs.get(target.id)!);
      return { ...result, label: matchLabel(result.percent), titlesHidden: !target.isWatchlistPublic };
    }),

  // People with the most similar taste whom I do not follow yet
  suggestedUsers: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(12).default(6) }).optional())
    .query(async ({ ctx, input }) => {
      const limit = input?.limit ?? 6;
      const followingRows = await prisma.follow.findMany({
        where: { followerId: ctx.userId },
        select: { followingId: true },
      });
      const excluded = [ctx.userId, ...followingRows.map((r) => r.followingId)];

      const [myWatchlist, myFavorites] = await Promise.all([
        prisma.watchlistItem.findMany({
          where: { userId: ctx.userId },
          select: { tmdbId: true },
          orderBy: { updatedAt: "desc" },
          take: 300,
        }),
        prisma.favorite.findMany({ where: { userId: ctx.userId }, select: { tmdbId: true }, take: 100 }),
      ]);
      const myTmdbIds = [...new Set([...myWatchlist, ...myFavorites].map((r) => r.tmdbId))];
      const eligible = { id: { notIn: excluded }, username: { not: null }, isWatchlistPublic: true };

      // Candidate pool: people who saved the same titles (mediaType is checked exactly when scoring).
      const grouped = myTmdbIds.length
        ? await prisma.watchlistItem.groupBy({
            by: ["userId"],
            where: { tmdbId: { in: myTmdbIds }, user: eligible },
            _count: { userId: true },
            orderBy: { _count: { userId: "desc" } },
            take: 40,
          })
        : [];
      const candidateIds = grouped.map((g) => g.userId);

      if (candidateIds.length === 0) {
        // Nothing in common yet: fall back to the most-followed public profiles.
        const popular = await prisma.user.findMany({
          where: eligible,
          select: socialUserSelect,
          orderBy: { followers: { _count: "desc" } },
          take: limit,
        });
        return {
          items: popular.map((user) => ({ user, percent: null as number | null, label: matchLabel(null), sharedLoves: [] as { tmdbId: number; mediaType: "movie" | "tv" }[] })),
        };
      }

      const [inputs, users] = await Promise.all([
        loadMatchInputs([ctx.userId, ...candidateIds]),
        prisma.user.findMany({ where: { id: { in: candidateIds } }, select: socialUserSelect }),
      ]);
      const me = inputs.get(ctx.userId)!;
      const scored = users
        .map((user) => {
          const result = computeTasteMatch(me, inputs.get(user.id)!);
          return { user, percent: result.percent, label: matchLabel(result.percent), sharedLoves: result.sharedLoves.slice(0, 3) };
        })
        .sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));

      return { items: scored.slice(0, limit) };
    }),

  // Watch-together view with another user: shared wants, and what each should borrow from the other
  blend: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      if (input.userId === ctx.userId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick someone else to blend with." });
      }
      const target = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { ...socialUserSelect, isWatchlistPublic: true },
      });
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      if (!target.isWatchlistPublic) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This user's watchlist is private, so a blend isn't possible." });
      }

      const inputs = await loadMatchInputs([ctx.userId, target.id]);
      const me = inputs.get(ctx.userId)!;
      const them = inputs.get(target.id)!;
      const match = computeTasteMatch(me, them);
      const { isWatchlistPublic: _public, ...user } = target;
      return {
        user,
        percent: match.percent,
        label: matchLabel(match.percent),
        ...computeBlend(me, them),
      };
    }),
});
