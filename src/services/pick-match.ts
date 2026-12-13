/**
 * The "% Match" on the AI pick card. Pure and testable: no database or network.
 *
 * It answers one question with data we already have: how well does this title
 * fit what this person saves? Three quarters of the score is genre fit (how
 * often the title's genres show up in their watchlist and favorites), one
 * quarter is how well rated the title is on TMDB. With too little history
 * there is nothing honest to say, so the score is null and the card hides it.
 */

/** Fewer saved titles than this and we don't show a match. */
export const MIN_TITLES_FOR_MATCH = 3;

export interface PickMatchTitle {
  genres: string[];
  /** TMDB average, 0–10. */
  rating: number;
  voteCount: number;
}

export interface PickMatchTaste {
  /** How many of the person's saved titles carry each genre. */
  genreCounts: ReadonlyMap<string, number>;
  /** How many saved titles those counts came from. */
  titleCount: number;
}

const GENRE_WEIGHT = 0.75;
const RATING_WEIGHT = 0.25;
// Shrink thin vote counts toward an average film so 9.5 from 12 votes doesn't win.
const PRIOR_VOTES = 100;
const PRIOR_RATING = 6;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 0–1: each title genre scored against the person's most-saved genre, averaged. */
export function genreFit(genres: string[], counts: ReadonlyMap<string, number>): number {
  const unique = [...new Set(genres)];
  const top = Math.max(0, ...counts.values());
  if (unique.length === 0 || top === 0) return 0;
  const sum = unique.reduce((acc, g) => acc + (counts.get(g) ?? 0) / top, 0);
  return clamp01(sum / unique.length);
}

/** 0–1: TMDB rating, weighted by vote count; 5.0 or less is 0, 8.0 or more is 1. */
export function ratingScore(rating: number, voteCount: number): number {
  const votes = Number.isFinite(voteCount) && voteCount > 0 ? voteCount : 0;
  const avg = Number.isFinite(rating) ? rating : PRIOR_RATING;
  const adjusted = (votes * avg + PRIOR_VOTES * PRIOR_RATING) / (votes + PRIOR_VOTES);
  return clamp01((adjusted - 5) / 3);
}

/** 0–100, or null when the person has saved too few titles to compare against. */
export function computePickMatch(title: PickMatchTitle, taste: PickMatchTaste): number | null {
  if (taste.titleCount < MIN_TITLES_FOR_MATCH) return null;
  const score =
    GENRE_WEIGHT * genreFit(title.genres, taste.genreCounts) +
    RATING_WEIGHT * ratingScore(title.rating, title.voteCount);
  return Math.round(score * 100);
}
