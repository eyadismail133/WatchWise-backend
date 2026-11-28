/**
 * Pure "Blend" between two libraries: what two people could watch together,
 * and what each should borrow from the other. No database access.
 */
import { affinity, type LibraryEntry, type MatchInput, type TitleRef } from "./taste-match.js";

export interface BlendTitle extends TitleRef {
  /** Their star rating when the pick comes from something they rated. */
  rating: number | null;
  favorite: boolean;
}

export interface BlendResult {
  /** On both want-to-watch lists: the best movie-night candidates. */
  bothWant: TitleRef[];
  /** They loved it and I have never saved it. */
  forMe: BlendTitle[];
  /** I loved it and they have never saved it. */
  forThem: BlendTitle[];
  /** On their want-to-watch list only, not in my library. */
  onTheirList: TitleRef[];
  /** On my want-to-watch list only, not in their library. */
  onMyList: TitleRef[];
}

export const BLEND_SECTION_LIMIT = 12;

const key = (r: TitleRef) => `${r.mediaType}:${r.tmdbId}`;

function index(library: LibraryEntry[]) {
  const map = new Map<string, LibraryEntry>();
  for (const e of library) {
    const prev = map.get(key(e));
    map.set(
      key(e),
      prev
        ? { ...prev, favorite: prev.favorite || e.favorite, rating: e.rating ?? prev.rating, status: e.status ?? prev.status }
        : e,
    );
  }
  return map;
}

const ref = (e: LibraryEntry): TitleRef => ({ tmdbId: e.tmdbId, mediaType: e.mediaType });
const loved = (e: LibraryEntry) => (affinity(e) ?? 0) >= 0.5 && e.status !== "want_to_watch";
// A favorite outranks any star rating; then higher stars first.
const strength = (e: LibraryEntry) => (e.favorite ? 10 : 0) + (e.rating ?? 0);

function borrow(from: Map<string, LibraryEntry>, into: Map<string, LibraryEntry>): BlendTitle[] {
  return [...from.values()]
    .filter((e) => loved(e) && !into.has(key(e)))
    .sort((a, b) => strength(b) - strength(a))
    .slice(0, BLEND_SECTION_LIMIT)
    .map((e) => ({ ...ref(e), rating: e.rating, favorite: e.favorite }));
}

function wantsOnly(from: Map<string, LibraryEntry>, other: Map<string, LibraryEntry>): TitleRef[] {
  return [...from.values()]
    .filter((e) => e.status === "want_to_watch" && !other.has(key(e)))
    .slice(0, BLEND_SECTION_LIMIT)
    .map(ref);
}

export function computeBlend(me: MatchInput, them: MatchInput): BlendResult {
  const mine = index(me.library);
  const theirs = index(them.library);

  const bothWant = [...mine.values()]
    .filter((e) => e.status === "want_to_watch" && theirs.get(key(e))?.status === "want_to_watch")
    .slice(0, BLEND_SECTION_LIMIT)
    .map(ref);

  return {
    bothWant,
    forMe: borrow(theirs, mine),
    forThem: borrow(mine, theirs),
    onTheirList: wantsOnly(theirs, mine),
    onMyList: wantsOnly(mine, theirs),
  };
}
