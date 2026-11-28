/**
 * Pure profile statistics: Taste DNA, badges and the yearly Wrapped.
 * Inputs are library rows already joined with TMDB details; no I/O here.
 */
import type { TitleRef } from "./taste-match.js";

export interface StatEntry extends TitleRef {
  status: "want_to_watch" | "watched" | "skipped" | null;
  rating: number | null;
  favorite: boolean;
  /** When it was marked watched, if known. */
  watchedAt: Date | null;
  details: {
    title: string;
    genres: string[];
    runtime: number | null;
    releaseYear: number | null;
    originalLanguage: string | null;
    director: string | null;
    tmdbRating: number | null;
    voteCount: number | null;
  } | null;
}

export interface SocialFacts {
  followers: number;
  suggestionsWatched: number;
}

export interface Badge {
  id: string;
  label: string;
  description: string;
  earned: boolean;
  /** 0–1 towards earning it, for badges with a count target. */
  progress: number;
}

export interface ProfileStats {
  counts: { watched: number; wantToWatch: number; rated: number; favorites: number; movies: number; shows: number };
  movieHours: number;
  averageRating: number | null;
  ratingDistribution: number[];
  genres: { name: string; share: number }[];
  decades: { decade: number; count: number }[];
  topDirectors: { name: string; count: number }[];
  languages: number;
  /** How many watched titles had TMDB details behind the genre/decade/hours figures. */
  sampleSize: number;
  badges: Badge[];
  personality: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** How much a title says about someone's taste, for genre weighting. */
function weight(e: StatEntry) {
  if (e.favorite) return 2;
  if (e.rating != null) return e.rating >= 4 ? 1.5 : e.rating <= 2 ? 0.25 : 1;
  if (e.status === "watched") return 1;
  if (e.status === "want_to_watch") return 0.5;
  return 0;
}

function merge(entries: StatEntry[]): StatEntry[] {
  const map = new Map<string, StatEntry>();
  for (const e of entries) {
    const k = `${e.mediaType}:${e.tmdbId}`;
    const prev = map.get(k);
    map.set(
      k,
      prev
        ? {
            ...prev,
            favorite: prev.favorite || e.favorite,
            rating: e.rating ?? prev.rating,
            status: e.status ?? prev.status,
            watchedAt: e.watchedAt ?? prev.watchedAt,
            details: prev.details ?? e.details,
          }
        : e,
    );
  }
  return [...map.values()];
}

function genreShares(entries: StatEntry[], limit = 6) {
  const totals = new Map<string, number>();
  let sum = 0;
  for (const e of entries) {
    const w = weight(e);
    if (!e.details || w === 0) continue;
    for (const g of e.details.genres) {
      totals.set(g, (totals.get(g) ?? 0) + w);
      sum += w;
    }
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, v]) => ({ name, share: sum ? Math.round((v / sum) * 100) : 0 }));
}

export function personalityFor(topGenre: string | undefined, watched: number): string {
  if (watched === 0) return "Fresh Ticket";
  const byGenre: Record<string, string> = {
    Horror: "Midnight Screamer",
    Comedy: "Laugh Track Lover",
    Drama: "Feelings Collector",
    "Science Fiction": "Future Seeker",
    "Sci-Fi & Fantasy": "Future Seeker",
    Fantasy: "World Wanderer",
    Thriller: "Edge-of-Seat Sleuth",
    Crime: "Case Cracker",
    Mystery: "Case Cracker",
    Romance: "Hopeless Romantic",
    Animation: "Frame-by-Frame Dreamer",
    Documentary: "Truth Hunter",
    Action: "Adrenaline Chaser",
    "Action & Adventure": "Adrenaline Chaser",
    Adventure: "Trailblazer",
    History: "Time Traveler",
    War: "Battlefield Historian",
    Family: "Couch Captain",
    Music: "Soundtrack Soul",
  };
  return (topGenre && byGenre[topGenre]) || "Cinema Wanderer";
}

function badge(id: string, label: string, description: string, value: number, target: number): Badge {
  return { id, label, description, earned: value >= target, progress: Math.min(1, target ? value / target : 0) };
}

export function computeProfileStats(raw: StatEntry[], social: SocialFacts): ProfileStats {
  const entries = merge(raw);
  const watched = entries.filter((e) => e.status === "watched" || (e.favorite && e.status !== "want_to_watch"));
  const rated = entries.filter((e) => e.rating != null);
  const withDetails = watched.filter((e) => e.details);

  const distribution = [0, 0, 0, 0, 0];
  for (const e of rated) distribution[(e.rating as number) - 1]++;
  const averageRating = rated.length ? round1(rated.reduce((s, e) => s + (e.rating ?? 0), 0) / rated.length) : null;

  const movieMinutes = withDetails
    .filter((e) => e.mediaType === "movie")
    .reduce((s, e) => s + (e.details?.runtime ?? 0), 0);

  const decadeCounts = new Map<number, number>();
  const directors = new Map<string, number>();
  const languages = new Set<string>();
  let hiddenGems = 0;
  for (const e of withDetails) {
    const d = e.details!;
    if (d.releaseYear) {
      const decade = Math.floor(d.releaseYear / 10) * 10;
      decadeCounts.set(decade, (decadeCounts.get(decade) ?? 0) + 1);
    }
    if (d.director) directors.set(d.director, (directors.get(d.director) ?? 0) + 1);
    if (d.originalLanguage) languages.add(d.originalLanguage);
    if ((d.voteCount ?? Infinity) < 2000 && (d.tmdbRating ?? 0) >= 7) hiddenGems++;
  }

  const genres = genreShares(entries);
  const allGenres = new Set(withDetails.flatMap((e) => e.details!.genres));
  const shows = watched.filter((e) => e.mediaType === "tv").length;
  const top = genres[0];

  const badges: Badge[] = [
    badge("first_watch", "First Ticket", "Mark your first title as watched", watched.length, 1),
    badge("cinephile", "Cinephile", "Watch 50 titles", watched.length, 50),
    badge("centurion", "Centurion", "Watch 100 titles", watched.length, 100),
    badge("critic", "Critic", "Rate 25 titles", rated.length, 25),
    badge("binger", "Series Binger", "Watch 10 shows", shows, 10),
    badge("explorer", "Genre Explorer", "Watch titles from 8 different genres", allGenres.size, 8),
    badge("globetrotter", "Globetrotter", "Watch titles in 5 original languages", languages.size, 5),
    badge("time_traveler", "Time Traveler", "Watch titles from 5 different decades", decadeCounts.size, 5),
    badge("gem_hunter", "Hidden-Gem Hunter", "Watch 5 highly rated titles that few people have seen", hiddenGems, 5),
    badge("tastemaker", "Tastemaker", "Get 10 followers", social.followers, 10),
    badge("matchmaker", "Matchmaker", "Have friends watch 5 titles you sent them", social.suggestionsWatched, 5),
  ];
  if (top && top.share >= 35 && withDetails.length >= 10) {
    badges.push({ id: "specialist", label: `${top.name} Buff`, description: `${top.share}% of your taste is ${top.name}`, earned: true, progress: 1 });
  }
  if (averageRating != null && rated.length >= 10) {
    if (averageRating >= 4.3) badges.push({ id: "easy_to_please", label: "Easy to Please", description: `Average rating ${averageRating}/5`, earned: true, progress: 1 });
    if (averageRating <= 2.7) badges.push({ id: "tough_critic", label: "Tough Critic", description: `Average rating ${averageRating}/5`, earned: true, progress: 1 });
  }

  return {
    counts: {
      watched: watched.length,
      wantToWatch: entries.filter((e) => e.status === "want_to_watch").length,
      rated: rated.length,
      favorites: entries.filter((e) => e.favorite).length,
      movies: watched.length - shows,
      shows,
    },
    movieHours: Math.round(movieMinutes / 60),
    averageRating,
    ratingDistribution: distribution,
    genres,
    decades: [...decadeCounts.entries()].sort((a, b) => a[0] - b[0]).map(([decade, count]) => ({ decade, count })),
    topDirectors: [...directors.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, count]) => ({ name, count })),
    languages: languages.size,
    sampleSize: withDetails.length,
    badges,
    personality: personalityFor(top?.name, watched.length),
  };
}

export interface Wrapped {
  year: number;
  watchedCount: number;
  movieHours: number;
  topGenres: { name: string; share: number }[];
  personality: string;
  favoriteOfYear: (TitleRef & { rating: number | null }) | null;
  mostActiveMonth: { month: number; count: number } | null;
  /** The rating furthest from the crowd (TMDB score scaled to 5 stars). */
  hotTake: (TitleRef & { mine: number; crowd: number }) | null;
  firstWatch: TitleRef | null;
  lastWatch: TitleRef | null;
}

export function computeWrapped(raw: StatEntry[], year: number): Wrapped {
  const entries = merge(raw).filter((e) => e.watchedAt && e.watchedAt.getUTCFullYear() === year);
  const byDate = [...entries].sort((a, b) => a.watchedAt!.getTime() - b.watchedAt!.getTime());

  const months = new Array(12).fill(0) as number[];
  for (const e of entries) months[e.watchedAt!.getUTCMonth()]++;
  const best = months.reduce((bi, n, i) => (n > months[bi] ? i : bi), 0);

  const favorite = [...entries].sort(
    (a, b) => (b.favorite ? 6 : b.rating ?? 0) - (a.favorite ? 6 : a.rating ?? 0) || a.watchedAt!.getTime() - b.watchedAt!.getTime(),
  )[0];

  let hotTake: Wrapped["hotTake"] = null;
  for (const e of entries) {
    if (e.rating == null || e.details?.tmdbRating == null || !e.details.voteCount || e.details.voteCount < 50) continue;
    const crowd = round1(e.details.tmdbRating / 2);
    if (!hotTake || Math.abs(e.rating - crowd) > Math.abs(hotTake.mine - hotTake.crowd)) {
      hotTake = { tmdbId: e.tmdbId, mediaType: e.mediaType, mine: e.rating, crowd };
    }
  }
  if (hotTake && Math.abs(hotTake.mine - hotTake.crowd) < 1.5) hotTake = null;

  const genres = genreShares(entries, 3);
  const ref = (e: StatEntry | undefined): TitleRef | null => (e ? { tmdbId: e.tmdbId, mediaType: e.mediaType } : null);

  return {
    year,
    watchedCount: entries.length,
    movieHours: Math.round(entries.filter((e) => e.mediaType === "movie").reduce((s, e) => s + (e.details?.runtime ?? 0), 0) / 60),
    topGenres: genres,
    personality: personalityFor(genres[0]?.name, entries.length),
    favoriteOfYear: favorite && (favorite.favorite || (favorite.rating ?? 0) >= 4) ? { ...ref(favorite)!, rating: favorite.rating } : null,
    mostActiveMonth: entries.length ? { month: best + 1, count: months[best] } : null,
    hotTake,
    firstWatch: ref(byDate[0]),
    lastWatch: ref(byDate[byDate.length - 1]),
  };
}
