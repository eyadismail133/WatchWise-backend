import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure, protectedProcedure } from "../trpc.js";

import prisma from "../../lib/prisma.js";
import { computePickMatch } from "../services/pick-match.js";
import { enforceAskAiLimit, enforceRegenerateTasteLimit, enforceTasteBuildLimit } from "../services/ai-usage.js";

import {
  discoverAdvanced,
  discoverMovies,
  discoverTv,
  browseBy,
  getCollection,
  getEpisodeRatings,
  getReleaseCalendar,
  getDetails,
  getFullDetails,
  getGenres,
  getList,
  getPerson,
  getProviderCatalog,
  getReviews,
  getSeason,
  getTrendingPeople,
  searchAll,
  searchByMedia,
  searchPeople,
  getImages,
  getRandomTrendingPick,
  getSimilar,
  getTopRated,
  getUpComing,
  getTrending,
  searchMulti,
  type MediaType,
} from "../../services/tmdb.js";

import {
  findMatch,
  getAiRecommendation,
  getAiTasteProfile,
  type AiTasteResult,
} from "../../services/aiRecommendation.js";

const discoverInput = z.object({
  page: z.number().int().min(1).max(500).optional(),
  sort_by: z.string().optional(),
  with_genres: z.string().optional(),
  year: z.number().int().optional(),
});

const mediaTypeInput = z.enum(["movie", "tv"]);

const timeWindowInput = z.enum(["day", "week"]);

const regionInput = z
  .string()
  .regex(/^[A-Z]{2}$/, "Region must be an ISO 3166-1 alpha-2 code")
  .optional();

const pageInput = z.number().int().min(1).max(500).optional();
const idInput = z.number().int().positive();
const yearInput = z.number().int().min(1870).max(2100);

const REGENERATE_FAILED_MESSAGE =
  "Your taste profile couldn't be regenerated just now. Your current profile is kept.";

export const movieRouter = router({
  discoverMovie: publicProcedure
    .input(discoverInput.optional())
    .query(({ input }) => discoverMovies(input ?? {})),

  discoverTv: publicProcedure
    .input(discoverInput.optional())
    .query(({ input }) => discoverTv(input ?? {})),

  details: publicProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        mediaType: mediaTypeInput,
        region: regionInput,
      }),
    )
    .query(({ input }) => getFullDetails(input.id, input.mediaType, input.region)),

  images: publicProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        mediaType: mediaTypeInput,
      }),
    )
    .query(({ input }) => getImages(input.id, input.mediaType)),

  trending: publicProcedure
    .input(
      z
        .object({
          timeWindow: timeWindowInput.optional(),
          mediaType: z.enum(["all", "movie", "tv"]).optional(),
          page: pageInput,
        })
        .optional(),
    )
    .query(({ input }) =>
      getTrending(input?.timeWindow ?? "week", input?.mediaType ?? "all", input?.page ?? 1),
    ),

  // Curated TMDB lists: popular, top rated, now playing, upcoming, airing today, on the air
  list: publicProcedure
    .input(
      z.object({
        mediaType: mediaTypeInput,
        category: z.enum([
          "popular",
          "top_rated",
          "now_playing",
          "upcoming",
          "airing_today",
          "on_the_air",
        ]),
        page: pageInput,
      }),
    )
    .query(({ input }) => getList(input.mediaType, input.category, input.page ?? 1)),

  genres: publicProcedure
    .input(z.object({ mediaType: mediaTypeInput }))
    .query(({ input }) => getGenres(input.mediaType)),

  providers: publicProcedure
    .input(z.object({ mediaType: mediaTypeInput, region: regionInput }))
    .query(({ input }) => getProviderCatalog(input.mediaType, input.region ?? "US")),

  // Full-featured discover with genre / year / rating / runtime / language / provider filters
  discoverAdvanced: publicProcedure
    .input(
      z
        .object({
          mediaType: mediaTypeInput,
          page: pageInput,
          sort: z
            .enum(["popularity", "rating", "newest", "oldest", "votes", "revenue", "title"])
            .optional(),
          genres: z.array(idInput).max(10).optional(),
          excludeGenres: z.array(idInput).max(10).optional(),
          yearFrom: yearInput.optional(),
          yearTo: yearInput.optional(),
          ratingMin: z.number().min(0).max(10).optional(),
          voteCountMin: z.number().int().min(0).max(100000).optional(),
          runtimeMin: z.number().int().min(0).max(600).optional(),
          runtimeMax: z.number().int().min(0).max(600).optional(),
          language: z
            .string()
            .regex(/^[a-z]{2}$/, "Language must be an ISO 639-1 code")
            .optional(),
          providers: z.array(idInput).max(10).optional(),
          region: regionInput,
          keywords: z.array(idInput).max(10).optional(),
          withPeople: z.array(idInput).max(5).optional(),
        })
        .refine(
          (v) => !v.yearFrom || !v.yearTo || v.yearFrom <= v.yearTo,
          { message: "yearFrom must be before yearTo" },
        )
        .refine(
          (v) => v.runtimeMin === undefined || v.runtimeMax === undefined || v.runtimeMin <= v.runtimeMax,
          { message: "runtimeMin must be at most runtimeMax" },
        ),
    )
    .query(({ input }) => discoverAdvanced(input)),

  releaseCalendar: publicProcedure
    .input(
      z
        .object({
          mediaType: mediaTypeInput,
          from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          region: regionInput,
          page: pageInput,
        })
        .refine((v) => v.from <= v.to, { message: "from must be before to" })
        .refine(
          (v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 62,
          { message: "Range is limited to about two months" },
        ),
    )
    .query(({ input }) => getReleaseCalendar(input)),

  episodeRatings: publicProcedure
    .input(z.object({ tvId: idInput }))
    .query(({ input }) => getEpisodeRatings(input.tvId)),

  browse: publicProcedure
    .input(
      z.object({
        kind: z.enum(["keyword", "company", "network"]),
        id: idInput,
        mediaType: mediaTypeInput.default("movie"),
        page: pageInput,
        sort: z.enum(["popularity", "rating", "newest", "votes"]).optional(),
      }),
    )
    .query(({ input }) => browseBy(input)),

  person: publicProcedure
    .input(z.object({ id: idInput }))
    .query(({ input }) => getPerson(input.id)),

  trendingPeople: publicProcedure
    .input(
      z
        .object({ timeWindow: timeWindowInput.optional(), page: pageInput })
        .optional(),
    )
    .query(({ input }) => getTrendingPeople(input?.timeWindow ?? "week", input?.page ?? 1)),

  season: publicProcedure
    .input(
      z.object({
        tvId: idInput,
        seasonNumber: z.number().int().min(0).max(500),
      }),
    )
    .query(({ input }) => getSeason(input.tvId, input.seasonNumber)),

  collection: publicProcedure
    .input(z.object({ id: idInput }))
    .query(({ input }) => getCollection(input.id)),

  reviews: publicProcedure
    .input(z.object({ id: idInput, mediaType: mediaTypeInput, page: pageInput }))
    .query(({ input }) => getReviews(input.id, input.mediaType, input.page ?? 1)),

  // Titles + people in one request
  searchAll: publicProcedure
    .input(z.object({ query: z.string().trim().min(1).max(200), page: pageInput }))
    .query(({ input }) => searchAll(input.query, input.page ?? 1)),

  searchTitles: publicProcedure
    .input(
      z.object({
        query: z.string().trim().min(1).max(200),
        mediaType: mediaTypeInput,
        page: pageInput,
        year: yearInput.optional(),
      }),
    )
    .query(({ input }) =>
      searchByMedia(input.query, input.mediaType, input.page ?? 1, input.year),
    ),

  searchPeople: publicProcedure
    .input(z.object({ query: z.string().trim().min(1).max(200), page: pageInput }))
    .query(({ input }) => searchPeople(input.query, input.page ?? 1)),

  topRated: publicProcedure
    .input(
      z.object({
        mediaType: mediaTypeInput.default("movie"),
        page: z.number().int().min(1).max(500).optional(),
      }),
    )
    .query(({ input }) => getTopRated(input.mediaType, input.page ?? 1)),

  upComing: publicProcedure
    .input(
      z.object({
        mediaType: mediaTypeInput.default("movie"),
        page: z.number().int().min(1).max(500).optional(),
      }),
    )
    .query(({ input }) => getUpComing(input.mediaType, input.page ?? 1)),

  search: publicProcedure
    .input(
      z.object({
        query: z.string().min(1),
        page: z.number().int().min(1).max(500).optional(),
      }),
    )
    .query(({ input }) => searchMulti(input.query, input.page ?? 1)),

  similar: publicProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        mediaType: mediaTypeInput,
        page: z.number().int().min(1).max(500).optional(),
      }),
    )
    .query(({ input }) =>
      getSimilar(input.id, input.mediaType, input.page ?? 1),
    ),

  surprise: protectedProcedure
    .input(
      z
        .object({
          mediaType: mediaTypeInput.optional(),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const mediaType: MediaType = input?.mediaType ?? "movie";

      const pick = await getRandomTrendingPick(mediaType);

      const detail = await getDetails(pick.id, mediaType);

      return {
        title: detail,

        confidence: Math.floor(75 + Math.random() * 20),

        explanation: detail.description,

        moodTags: detail.genres.slice(0, 3).map((g) => g.toLowerCase()),

        isHiddenGem: (detail.hidden_gem_score ?? 0) > 30,
      };
    }),

  getTasteProfile: protectedProcedure.query(async ({ ctx }) => {
    const profile = await prisma.tasteProfile.findUnique({
      where: {
        userId: ctx.userId,
      },
    });

    return profile;
  }),

  getTasteSummary: protectedProcedure.query(async ({ ctx }) => {
    const [watchlist, favorites] = await Promise.all([
      prisma.watchlistItem.findMany({
        where: {
          userId: ctx.userId,
        },
        take: 20,
        orderBy: {
          updatedAt: "desc",
        },
      }),

      prisma.favorite.findMany({
        where: {
          userId: ctx.userId,
        },
        take: 20,
        orderBy: {
          createdAt: "desc",
        },
      }),
    ]);

    const refs = [...watchlist, ...favorites];

    const genreCounts = new Map<string, number>();

    await Promise.all(
      refs.map(async (ref) => {
        try {
          const detail = await getDetails(
            ref.tmdbId,
            ref.mediaType as MediaType,
          );

          for (const genre of detail.genres) {
            genreCounts.set(genre, (genreCounts.get(genre) ?? 0) + 1);
          }
        } catch {
          // ignore failed TMDB requests
        }
      }),
    );

    const topGenres = [...genreCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name]) => name);

    const profile = await prisma.tasteProfile.findUnique({
      where: {
        userId: ctx.userId,
      },
    });

    const topMoods = (profile?.favoriteMoods as string[] | null)?.slice(
      0,
      6,
    ) ?? ["thought-provoking", "emotional", "suspenseful"];

    const summary =
      profile?.aiSummary ??
      (topGenres.length > 0
        ? `You gravitate toward ${topGenres
            .slice(0, 3)
            .join(
              ", ",
            )}. WatchWise will keep surfacing titles that match that taste.`
        : "Rate and save titles to build your taste profile. The more you interact, the sharper your recommendations become.");

    return {
      topGenres,
      topMoods,
      summary,
    };
  }),

  // Feature 1: AI-powered discover assistant
  askAi: protectedProcedure
    .input(z.object({ prompt: z.string().min(3).max(500) }))
    .mutation(async ({ input, ctx }) => {
      // Each ask is a paid model call: count it first, and refuse with
      // TOO_MANY_REQUESTS (a message the Ask box shows) once over the limit.
      await enforceAskAiLimit(ctx.userId);

      // Gather light taste context to help the AI personalise the pick
      const [watchlist, favorites] = await Promise.all([
        prisma.watchlistItem.findMany({
          where: { userId: ctx.userId },
          take: 15,
          orderBy: { updatedAt: "desc" },
        }),
        prisma.favorite.findMany({
          where: { userId: ctx.userId },
          take: 10,
          orderBy: { createdAt: "desc" },
        }),
      ]);

      const genreCounts = new Map<string, number>();
      const watchHistory: string[] = [];
      // For the % Match: the same titles minus the ones they skipped.
      const matchGenreCounts = new Map<string, number>();
      let matchTitleCount = 0;

      await Promise.all(
        [...watchlist, ...favorites].map(async (ref) => {
          try {
            const detail = await getDetails(ref.tmdbId, ref.mediaType as MediaType);
            watchHistory.push(detail.title);
            for (const genre of detail.genres) {
              genreCounts.set(genre, (genreCounts.get(genre) ?? 0) + 1);
            }
            if (!("status" in ref) || ref.status !== "skipped") {
              matchTitleCount++;
              for (const genre of new Set(detail.genres)) {
                matchGenreCounts.set(genre, (matchGenreCounts.get(genre) ?? 0) + 1);
              }
            }
          } catch {
            // ignore
          }
        }),
      );

      const topGenres = [...genreCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name]) => name);

      const profile = await prisma.tasteProfile.findUnique({
        where: { userId: ctx.userId },
      });
      const topMoods =
        (profile?.favoriteMoods as string[] | null)?.slice(0, 4) ?? [];

      // Ask the AI (null when its reply is not a valid pick)
      const pick = await getAiRecommendation({
        userPrompt: input.prompt,
        topGenres,
        topMoods,
        watchHistory: watchHistory.slice(0, 10),
      });

      // Resolve against TMDB so we always return a real card, and keep the
      // AI's explanation only when TMDB has the exact title it named.
      let titleDetail;
      let explanation = "";
      if (pick) {
        try {
          const searchResults = await searchMulti(pick.title);
          const match = findMatch(pick, searchResults.results);
          if (match) {
            titleDetail = await getDetails(match.id, pick.mediaType);
            explanation = pick.explanation;
          }
        } catch {
          // a catalog error is handled like "not found"
        }
      }

      // Fallback: a random top-rated title, with an honest explanation
      if (!titleDetail) {
        const fallbackMediaType: MediaType = pick?.mediaType ?? "movie";
        const fallback = await getRandomTrendingPick(fallbackMediaType);
        titleDetail = await getDetails(fallback.id, fallbackMediaType);
        const kind = fallbackMediaType === "tv" ? "series" : "film";
        explanation = pick
          ? `Couldn't find "${pick.title}" in the catalog, so here is a highly rated ${kind} instead.`
          : `The AI pick didn't come through this time, so here is a highly rated ${kind} instead. Try asking again.`;
      }

      return {
        title: titleDetail,
        // Real fit with their saved titles; null when they have saved too few.
        confidence: computePickMatch(titleDetail, {
          genreCounts: matchGenreCounts,
          titleCount: matchTitleCount,
        }),
        explanation,
        moodTags: titleDetail.genres.slice(0, 3).map((g) => g.toLowerCase()),
        isHiddenGem: (titleDetail.hidden_gem_score ?? 0) > 30,
      };
    }),

  // Feature 2: AI-generated taste profile (cached)
  getAiTasteProfile: protectedProcedure.query(async ({ ctx }) => {
    const CACHE_DAYS = 7;
    const cached = await prisma.tasteProfile.findUnique({
      where: { userId: ctx.userId },
    });

    // The saved AI profile, fresh or not. An older one is still shown when a
    // new build is refused by the usage limit or the model fails.
    const saved: AiTasteResult | null =
      cached?.aiSummary && cached.narrativeScore !== null
        ? {
            narrative: cached.narrativeScore ?? 50,
            visual: cached.visualScore ?? 50,
            emotional: cached.emotionalScore ?? 50,
            pacing: cached.pacingScore ?? 50,
            era: cached.eraScore ?? 50,
            breadth: cached.genreBreadthScore ?? 50,
            topGenres: (cached.favoriteGenres as string[] | null) ?? [],
            topMoods: (cached.favoriteMoods as string[] | null) ?? [],
            personality:
              (cached.dislikedPatterns as { personality?: string } | null)
                ?.personality ?? "Cinema Wanderer",
            summary: cached.aiSummary,
          }
        : null;

    // Return cache if fresh and has AI scores
    if (saved && cached) {
      const age =
        (Date.now() - new Date(cached.updatedAt).getTime()) /
        (1000 * 60 * 60 * 24);
      if (age < CACHE_DAYS) return saved;
    }

    // Build activity context
    const [watchlist, favorites] = await Promise.all([
      prisma.watchlistItem.findMany({
        where: { userId: ctx.userId },
        take: 30,
        orderBy: { updatedAt: "desc" },
      }),
      prisma.favorite.findMany({
        where: { userId: ctx.userId },
        take: 20,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    // A build is about to ask the model: count it first, before the title
    // lookups. A failed build is not saved, so this short window is also the
    // cooldown that stops page loads from asking again straight after a
    // failure. People with no saved titles never reach the model and are not
    // counted. Over the limit, an older saved profile is shown instead.
    if (watchlist.length + favorites.length > 0) {
      try {
        await enforceTasteBuildLimit(ctx.userId);
      } catch (error) {
        if (saved && error instanceof TRPCError && error.code === "TOO_MANY_REQUESTS") {
          return saved;
        }
        throw error;
      }
    }

    const favoriteSet = new Set(
      favorites.map((f) => `${f.tmdbId}-${f.mediaType}`),
    );

    const activity: {
      title: string;
      genres: string[];
      mediaType: string;
      userRating?: number | null;
      status?: string;
      isFavorite: boolean;
      year?: number | null;
    }[] = [];

    await Promise.all(
      [...watchlist, ...favorites].map(async (ref) => {
        try {
          const detail = await getDetails(
            ref.tmdbId,
            ref.mediaType as MediaType,
          );
          const key = `${ref.tmdbId}-${ref.mediaType}`;
          activity.push({
            title: detail.title,
            genres: detail.genres,
            mediaType: ref.mediaType,
            userRating: "userRating" in ref ? ref.userRating : undefined,
            status: "status" in ref ? (ref.status as string) : undefined,
            isFavorite: favoriteSet.has(key),
            year: detail.releaseYear,
          });
        } catch {
          // ignore
        }
      }),
    );

    if (activity.length === 0) {
      return {
        narrative: 50,
        visual: 50,
        emotional: 50,
        pacing: 50,
        era: 50,
        breadth: 50,
        topGenres: [],
        topMoods: [],
        personality: "Cinema Wanderer",
        summary:
          "Start watching and rating titles to build your taste profile.",
      } satisfies AiTasteResult;
    }

    let result: AiTasteResult;
    try {
      result = await getAiTasteProfile(activity);
    } catch (error) {
      // Keep showing the older saved profile; the build is tried again once
      // the cooldown above has passed.
      if (saved) return saved;
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Your taste profile couldn't be built just now. It will try again in about 10 minutes.",
        cause: error,
      });
    }

    // Persist to cache
    await prisma.tasteProfile.upsert({
      where: { userId: ctx.userId },
      create: {
        userId: ctx.userId,
        narrativeScore: result.narrative,
        visualScore: result.visual,
        emotionalScore: result.emotional,
        pacingScore: result.pacing,
        eraScore: result.era,
        genreBreadthScore: result.breadth,
        favoriteGenres: result.topGenres,
        favoriteMoods: result.topMoods,
        aiSummary: result.summary,
        dislikedPatterns: { personality: result.personality },
      },
      update: {
        narrativeScore: result.narrative,
        visualScore: result.visual,
        emotionalScore: result.emotional,
        pacingScore: result.pacing,
        eraScore: result.era,
        genreBreadthScore: result.breadth,
        favoriteGenres: result.topGenres,
        favoriteMoods: result.topMoods,
        aiSummary: result.summary,
        dislikedPatterns: { personality: result.personality },
      },
    });

    return result;
  }),

  // Force-regenerate the AI taste profile. The saved profile is only
  // replaced once a new one has been built, so a failed Regenerate keeps it.
  regenerateTasteProfile: protectedProcedure.mutation(async ({ ctx }) => {
    // Count first: over the limit, the saved profile must stay as it is.
    await enforceRegenerateTasteLimit(ctx.userId);

    // Build fresh activity context
    const [watchlist, favorites] = await Promise.all([
      prisma.watchlistItem.findMany({
        where: { userId: ctx.userId },
        take: 30,
        orderBy: { updatedAt: "desc" },
      }),
      prisma.favorite.findMany({
        where: { userId: ctx.userId },
        take: 20,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const favoriteSet = new Set(
      favorites.map((f) => `${f.tmdbId}-${f.mediaType}`),
    );

    const activity: {
      title: string;
      genres: string[];
      mediaType: string;
      userRating?: number | null;
      status?: string;
      isFavorite: boolean;
      year?: number | null;
    }[] = [];

    await Promise.all(
      [...watchlist, ...favorites].map(async (ref) => {
        try {
          const detail = await getDetails(
            ref.tmdbId,
            ref.mediaType as MediaType,
          );
          const key = `${ref.tmdbId}-${ref.mediaType}`;
          activity.push({
            title: detail.title,
            genres: detail.genres,
            mediaType: ref.mediaType,
            userRating: "userRating" in ref ? ref.userRating : undefined,
            status: "status" in ref ? (ref.status as string) : undefined,
            isFavorite: favoriteSet.has(key),
            year: detail.releaseYear,
          });
        } catch {
          // ignore
        }
      }),
    );

    if (activity.length === 0) {
      // Titles are saved but none could be looked up (the film database is
      // down): that is a failure, so the saved profile stays as it is.
      if (watchlist.length + favorites.length > 0) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: REGENERATE_FAILED_MESSAGE,
        });
      }
      // No saved titles at all: there is nothing to build from, so the old
      // AI summary is cleared, as before.
      await prisma.tasteProfile.updateMany({
        where: { userId: ctx.userId },
        data: { aiSummary: null, narrativeScore: null },
      });
      return {
        narrative: 50,
        visual: 50,
        emotional: 50,
        pacing: 50,
        era: 50,
        breadth: 50,
        topGenres: [],
        topMoods: [],
        personality: "Cinema Wanderer",
        summary:
          "Start watching and rating titles to build your taste profile.",
      } satisfies AiTasteResult;
    }

    let result: AiTasteResult;
    try {
      result = await getAiTasteProfile(activity);
    } catch (error) {
      // Nothing has been written yet, so the saved profile is untouched.
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: REGENERATE_FAILED_MESSAGE,
        cause: error,
      });
    }

    const scores = {
      narrativeScore: result.narrative,
      visualScore: result.visual,
      emotionalScore: result.emotional,
      pacingScore: result.pacing,
      eraScore: result.era,
      genreBreadthScore: result.breadth,
      favoriteGenres: result.topGenres,
      favoriteMoods: result.topMoods,
      aiSummary: result.summary,
      dislikedPatterns: { personality: result.personality },
    };
    // Only now is the old profile replaced, in one write.
    await prisma.tasteProfile.upsert({
      where: { userId: ctx.userId },
      create: { userId: ctx.userId, ...scores },
      update: scores,
    });

    return result;
  }),
});

export default movieRouter;
