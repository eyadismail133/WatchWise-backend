/**
 * Pure taste-match scoring between two users. No database access, so it is
 * unit-testable and shared by `social.tasteMatch` and `social.suggestedUsers`.
 */

export type MediaKind = "movie" | "tv";

export interface LibraryEntry {
  tmdbId: number;
  mediaType: MediaKind;
  status: "want_to_watch" | "watched" | "skipped" | null;
  /** 1–5 stars, when rated. */
  rating: number | null;
  favorite: boolean;
}

export interface TasteVector {
  /** Six 0–100 AI taste dimensions (narrative, visual, emotional, pacing, era, breadth). */
  dimensions: number[];
  genres: string[];
}

export interface MatchInput {
  library: LibraryEntry[];
  taste: TasteVector | null;
}

export interface TitleRef {
  tmdbId: number;
  mediaType: MediaKind;
}

export interface MatchResult {
  /** 0–100, or null when there is not enough shared data to say anything. */
  percent: number | null;
  confidence: "low" | "medium" | "high";
  sharedLoves: TitleRef[];
  disagreements: (TitleRef & { mine: number | null; theirs: number | null })[];
  bothWantToWatch: TitleRef[];
  sharedGenres: string[];
  sharedTitleCount: number;
}

const key = (r: TitleRef) => `${r.mediaType}:${r.tmdbId}`;

/** How strongly a user leans toward a title, -1 (disliked) … 1 (loved); null when unknown. */
export function affinity(e: LibraryEntry): number | null {
  if (e.favorite) return 1;
  if (e.rating != null) return (e.rating - 3) / 2;
  if (e.status === "watched") return 0.3;
  if (e.status === "want_to_watch") return 0.4;
  if (e.status === "skipped") return -0.5;
  return null;
}

/** An affinity that comes from an explicit opinion (rating or favorite), not just a status. */
function opinion(e: LibraryEntry): number | null {
  if (e.favorite) return 1;
  if (e.rating != null) return (e.rating - 3) / 2;
  return null;
}

function indexLibrary(library: LibraryEntry[]) {
  const map = new Map<string, LibraryEntry>();
  for (const entry of library) {
    const k = key(entry);
    const prev = map.get(k);
    // Merge a favorite row and a watchlist row for the same title.
    map.set(k, prev ? { ...prev, ...entry, favorite: prev.favorite || entry.favorite, rating: entry.rating ?? prev.rating, status: entry.status ?? prev.status } : entry);
  }
  return map;
}

function tasteSimilarity(a: TasteVector, b: TasteVector): number {
  const len = Math.min(a.dimensions.length, b.dimensions.length);
  let diff = 0;
  for (let i = 0; i < len; i++) diff += Math.abs(a.dimensions[i] - b.dimensions[i]) / 100;
  const dimensionScore = len > 0 ? 1 - diff / len : 0.5;

  const ga = new Set(a.genres.map((g) => g.toLowerCase()));
  const gb = new Set(b.genres.map((g) => g.toLowerCase()));
  const union = new Set([...ga, ...gb]);
  const shared = [...ga].filter((g) => gb.has(g)).length;
  const genreScore = union.size > 0 ? shared / union.size : 0.5;

  return 0.6 * dimensionScore + 0.4 * genreScore;
}

export function computeTasteMatch(me: MatchInput, them: MatchInput): MatchResult {
  const mine = indexLibrary(me.library);
  const theirs = indexLibrary(them.library);

  const sharedLoves: { ref: TitleRef; score: number }[] = [];
  const disagreements: { ref: TitleRef; gap: number; mine: number | null; theirs: number | null }[] = [];
  const bothWantToWatch: TitleRef[] = [];
  let agreementSum = 0;
  let coRated = 0;
  let sharedTitleCount = 0;

  for (const [k, a] of mine) {
    const b = theirs.get(k);
    if (!b) continue;
    sharedTitleCount++;
    const ref = { tmdbId: a.tmdbId, mediaType: a.mediaType };

    const oa = opinion(a);
    const ob = opinion(b);
    if (oa != null && ob != null) {
      coRated++;
      const gap = Math.abs(oa - ob);
      agreementSum += 1 - gap / 2;
      if (gap >= 1) disagreements.push({ ref, gap, mine: a.rating, theirs: b.rating });
    }

    const fa = affinity(a);
    const fb = affinity(b);
    if (fa != null && fb != null && fa >= 0.5 && fb >= 0.5) sharedLoves.push({ ref, score: fa + fb });
    if (a.status === "want_to_watch" && b.status === "want_to_watch") bothWantToWatch.push(ref);
  }

  // Overlap of positively-leaning sets, normalised by the smaller library.
  const positive = (m: Map<string, LibraryEntry>) =>
    [...m.entries()].filter(([, e]) => (affinity(e) ?? 0) > 0).map(([k]) => k);
  const posA = positive(mine);
  const posB = new Set(positive(theirs));
  const overlap = posA.filter((k) => posB.has(k)).length;
  const smaller = Math.min(posA.length, posB.size);

  const signals: { weight: number; score: number }[] = [];
  if (coRated > 0) {
    signals.push({ weight: 0.5 * Math.min(coRated, 8) / 8, score: agreementSum / coRated });
  }
  if (smaller >= 3) {
    // sqrt lifts small overlaps: sharing 25% of a library is already a strong signal.
    signals.push({ weight: 0.3 * Math.min(smaller, 20) / 20 + 0.1, score: Math.min(1, Math.sqrt(overlap / smaller) * 1.15) });
  }
  let sharedGenres: string[] = [];
  if (me.taste && them.taste) {
    signals.push({ weight: 0.25, score: tasteSimilarity(me.taste, them.taste) });
    const gb = new Set(them.taste.genres.map((g) => g.toLowerCase()));
    sharedGenres = me.taste.genres.filter((g) => gb.has(g.toLowerCase())).slice(0, 4);
  }

  const totalWeight = signals.reduce((s, x) => s + x.weight, 0);
  const evidence = coRated + overlap;
  const percent =
    totalWeight === 0
      ? null
      : Math.max(1, Math.min(99, Math.round((100 * signals.reduce((s, x) => s + x.weight * x.score, 0)) / totalWeight)));
  const confidence: MatchResult["confidence"] =
    evidence >= 8 && totalWeight >= 0.6 ? "high" : evidence >= 3 ? "medium" : "low";

  return {
    percent,
    confidence,
    sharedLoves: sharedLoves.sort((x, y) => y.score - x.score).slice(0, 6).map((s) => s.ref),
    disagreements: disagreements
      .sort((x, y) => y.gap - x.gap)
      .slice(0, 3)
      .map((d) => ({ ...d.ref, mine: d.mine, theirs: d.theirs })),
    bothWantToWatch: bothWantToWatch.slice(0, 6),
    sharedGenres,
    sharedTitleCount,
  };
}

/** Short human label shown next to a percentage. */
export function matchLabel(percent: number | null): string {
  if (percent == null) return "Not enough data yet";
  if (percent >= 85) return "Taste twins";
  if (percent >= 70) return "Great match";
  if (percent >= 55) return "Good match";
  if (percent >= 40) return "Some common ground";
  return "Opposite tastes";
}
