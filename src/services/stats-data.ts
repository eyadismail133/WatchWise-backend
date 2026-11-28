import prisma from "../../lib/prisma.js";
import { getDetails, type MediaType } from "../../services/tmdb.js";
import type { StatEntry } from "./profile-stats.js";

/** Most TMDB lookups one stats request may make (details are cached per instance). */
export const DETAIL_LIMIT = 120;
const CONCURRENCY = 6;

type Details = NonNullable<StatEntry["details"]>;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function details(tmdbId: number, mediaType: "movie" | "tv"): Promise<Details | null> {
  try {
    const d = await getDetails(tmdbId, mediaType as MediaType);
    return {
      title: d.title,
      genres: d.genres ?? [],
      runtime: d.runtime ?? null,
      releaseYear: d.releaseYear ?? (d.releaseDate ? Number(d.releaseDate.slice(0, 4)) || null : null),
      originalLanguage: d.originalLanguage ?? null,
      director: d.director ?? null,
      tmdbRating: typeof d.rating === "number" ? d.rating : null,
      voteCount: d.voteCount ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * The user's library (watchlist + favorites) as StatEntry rows. Watched dates
 * come from `marked_watched` activity, falling back to the watchlist row's
 * update time. TMDB details are fetched for the most recent `DETAIL_LIMIT`
 * watched or favorite titles only; the rest count but have `details: null`.
 */
export async function loadStatEntries(userId: number, opts: { year?: number } = {}): Promise<StatEntry[]> {
  const [watchlist, favorites, watchedEvents] = await Promise.all([
    prisma.watchlistItem.findMany({
      where: { userId },
      select: { tmdbId: true, mediaType: true, status: true, userRating: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.favorite.findMany({ where: { userId }, select: { tmdbId: true, mediaType: true, createdAt: true } }),
    prisma.activity.findMany({
      where: {
        userId,
        type: "marked_watched",
        tmdbId: { not: null },
        ...(opts.year && {
          createdAt: { gte: new Date(Date.UTC(opts.year, 0, 1)), lt: new Date(Date.UTC(opts.year + 1, 0, 1)) },
        }),
      },
      select: { tmdbId: true, mediaType: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  // Latest "watched" event per title.
  const watchedAt = new Map<string, Date>();
  for (const a of watchedEvents) {
    if (a.tmdbId != null && a.mediaType) watchedAt.set(`${a.mediaType}:${a.tmdbId}`, a.createdAt);
  }

  const entries: StatEntry[] = [
    ...watchlist.map((w) => ({
      tmdbId: w.tmdbId,
      mediaType: w.mediaType,
      status: w.status,
      rating: w.userRating,
      favorite: false,
      watchedAt:
        w.status === "watched"
          ? watchedAt.get(`${w.mediaType}:${w.tmdbId}`) ?? (opts.year ? null : w.updatedAt)
          : null,
      details: null,
    })),
    ...favorites.map((f) => ({
      tmdbId: f.tmdbId,
      mediaType: f.mediaType,
      status: null,
      rating: null,
      favorite: true,
      watchedAt: null,
      details: null,
    })),
  ];

  // Details for the titles that shape taste: watched or favorite, newest first, deduplicated.
  const seen = new Set<string>();
  const wanted: { tmdbId: number; mediaType: "movie" | "tv" }[] = [];
  for (const e of entries) {
    const k = `${e.mediaType}:${e.tmdbId}`;
    if (seen.has(k) || !(e.status === "watched" || e.favorite)) continue;
    if (opts.year && !e.watchedAt && !e.favorite) continue;
    seen.add(k);
    wanted.push({ tmdbId: e.tmdbId, mediaType: e.mediaType });
    if (wanted.length >= DETAIL_LIMIT) break;
  }
  const fetched = await mapLimit(wanted, CONCURRENCY, (r) => details(r.tmdbId, r.mediaType));
  const byKey = new Map(wanted.map((r, i) => [`${r.mediaType}:${r.tmdbId}`, fetched[i]]));

  return entries.map((e) => ({ ...e, details: byKey.get(`${e.mediaType}:${e.tmdbId}`) ?? null }));
}
