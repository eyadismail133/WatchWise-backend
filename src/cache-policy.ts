// Public TMDB-backed procedures: identical for every caller (they never read ctx),
// so a batch made only of these needs no session lookup and may be edge-cached.
// Keep this list in sync with the publicProcedure entries in movie.router.ts.
const PUBLIC_CACHEABLE = new Set([
  "movie.discoverMovie",
  "movie.discoverTv",
  "movie.details",
  "movie.images",
  "movie.trending",
  "movie.list",
  "movie.genres",
  "movie.providers",
  "movie.discoverAdvanced",
  "movie.releaseCalendar",
  "movie.episodeRatings",
  "movie.browse",
  "movie.person",
  "movie.trendingPeople",
  "movie.season",
  "movie.collection",
  "movie.reviews",
  "movie.searchAll",
  "movie.searchTitles",
  "movie.searchPeople",
  "movie.topRated",
  "movie.upComing",
  "movie.search",
  "movie.similar",
]);

/** CDN lifetime for public query batches: fresh for 5 min, then served stale while revalidating. */
export const PUBLIC_CACHE_CONTROL = "public, max-age=0, s-maxage=300, stale-while-revalidate=3600";

export function isPublicCacheablePath(path: string): boolean {
  return PUBLIC_CACHEABLE.has(path);
}

/** Paths from a tRPC request URL such as `/movie.trending,movie.list`. */
export function pathsFromTrpcUrl(urlPath: string): string[] {
  const raw = decodeURIComponent(urlPath.split("?")[0] ?? "").replace(/^\/+/, "");
  return raw ? raw.split(",") : [];
}

export function isPublicBatch(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.every(isPublicCacheablePath);
}
