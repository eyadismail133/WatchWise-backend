import assert from "node:assert/strict";
import test from "node:test";
import { computeBlend } from "../src/services/blend.js";
import type { LibraryEntry } from "../src/services/taste-match.js";

const e = (tmdbId: number, status: LibraryEntry["status"], rating: number | null = null, mediaType: "movie" | "tv" = "movie"): LibraryEntry => ({
  tmdbId,
  mediaType,
  status,
  rating,
  favorite: false,
});
const fav = (tmdbId: number): LibraryEntry => ({ tmdbId, mediaType: "movie", status: null, rating: null, favorite: true });
const ids = (refs: { tmdbId: number }[]) => refs.map((r) => r.tmdbId);

test("titles on both want-to-watch lists come first as movie-night picks", () => {
  const blend = computeBlend(
    { library: [e(1, "want_to_watch"), e(2, "want_to_watch")], taste: null },
    { library: [e(1, "want_to_watch"), e(3, "want_to_watch")], taste: null },
  );
  assert.deepEqual(ids(blend.bothWant), [1]);
  assert.deepEqual(ids(blend.onTheirList), [3]);
  assert.deepEqual(ids(blend.onMyList), [2]);
});

test("borrowed picks are titles the other person loved that I never saved, strongest first", () => {
  const blend = computeBlend(
    { library: [e(10, "watched", 2)], taste: null },
    { library: [e(10, "watched", 5), e(11, "watched", 4), fav(12), e(13, "watched", 2), e(14, "want_to_watch")], taste: null },
  );
  // 10 is already in my library; 13 they disliked; 14 they only want to watch.
  assert.deepEqual(ids(blend.forMe), [12, 11]);
  assert.equal(blend.forMe[0].favorite, true);
  assert.deepEqual(blend.forThem, []);
});

test("a movie and a show with the same TMDB id are different titles", () => {
  const blend = computeBlend(
    { library: [e(7, "want_to_watch", null, "movie")], taste: null },
    { library: [e(7, "want_to_watch", null, "tv")], taste: null },
  );
  assert.deepEqual(blend.bothWant, []);
  assert.deepEqual(blend.onTheirList, [{ tmdbId: 7, mediaType: "tv" }]);
});

test("empty libraries give an empty blend", () => {
  const blend = computeBlend({ library: [], taste: null }, { library: [], taste: null });
  assert.deepEqual(blend, { bothWant: [], forMe: [], forThem: [], onTheirList: [], onMyList: [] });
});
