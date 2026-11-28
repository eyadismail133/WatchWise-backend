import prisma from "../../lib/prisma.js";
import type { LibraryEntry, MatchInput, TasteVector } from "./taste-match.js";

export const socialUserSelect = {
  id: true,
  name: true,
  username: true,
  image: true,
  avatar: true,
} as const;

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * Loads the library (watchlist + favorites) and AI taste vector for each user.
 * `includeLibrary` lets callers drop titles for people whose watchlist is private.
 */
export async function loadMatchInputs(
  userIds: number[],
  includeLibrary: (userId: number) => boolean = () => true,
): Promise<Map<number, MatchInput>> {
  const libraryIds = userIds.filter(includeLibrary);
  const [watchlist, favorites, profiles] = await Promise.all([
    libraryIds.length
      ? prisma.watchlistItem.findMany({
          where: { userId: { in: libraryIds } },
          select: { userId: true, tmdbId: true, mediaType: true, status: true, userRating: true },
        })
      : [],
    libraryIds.length
      ? prisma.favorite.findMany({
          where: { userId: { in: libraryIds } },
          select: { userId: true, tmdbId: true, mediaType: true },
        })
      : [],
    prisma.tasteProfile.findMany({
      // Only AI-generated profiles carry real dimension scores; untouched rows are all 50s.
      where: { userId: { in: userIds }, aiSummary: { not: null } },
      select: {
        userId: true,
        narrativeScore: true,
        visualScore: true,
        emotionalScore: true,
        pacingScore: true,
        eraScore: true,
        genreBreadthScore: true,
        favoriteGenres: true,
      },
    }),
  ]);

  const result = new Map<number, MatchInput>();
  for (const id of userIds) result.set(id, { library: [], taste: null });

  for (const w of watchlist) {
    result.get(w.userId)!.library.push({
      tmdbId: w.tmdbId,
      mediaType: w.mediaType,
      status: w.status,
      rating: w.userRating,
      favorite: false,
    } satisfies LibraryEntry);
  }
  for (const f of favorites) {
    result.get(f.userId)!.library.push({
      tmdbId: f.tmdbId,
      mediaType: f.mediaType,
      status: null,
      rating: null,
      favorite: true,
    });
  }
  for (const p of profiles) {
    const taste: TasteVector = {
      dimensions: [p.narrativeScore, p.visualScore, p.emotionalScore, p.pacingScore, p.eraScore, p.genreBreadthScore].map(
        (v) => v ?? 50,
      ),
      genres: asStringArray(p.favoriteGenres),
    };
    result.get(p.userId)!.taste = taste;
  }
  return result;
}
