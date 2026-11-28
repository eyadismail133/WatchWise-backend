import assert from "node:assert/strict";
import test from "node:test";
import { computeTasteMatch, matchLabel, type LibraryEntry, type MatchInput } from "../src/services/taste-match.js";

const rated = (tmdbId: number, rating: number, mediaType: "movie" | "tv" = "movie"): LibraryEntry => ({
  tmdbId,
  mediaType,
  status: "watched",
  rating,
  favorite: false,
});
const wants = (tmdbId: number): LibraryEntry => ({ tmdbId, mediaType: "movie", status: "want_to_watch", rating: null, favorite: false });
const fav = (tmdbId: number): LibraryEntry => ({ tmdbId, mediaType: "movie", status: null, rating: null, favorite: true });
const user = (library: LibraryEntry[], taste: MatchInput["taste"] = null): MatchInput => ({ library, taste });

test("identical ratings give a high, confident match with shared loves", () => {
  const library = [rated(1, 5), rated(2, 5), rated(3, 4), rated(4, 1), rated(5, 5), rated(6, 4), rated(7, 2), rated(8, 5)];
  const result = computeTasteMatch(user(library), user(library));

  assert.ok(result.percent! >= 90, `expected >= 90, got ${result.percent}`);
  assert.equal(result.confidence, "high");
  assert.deepEqual(result.disagreements, []);
  assert.ok(result.sharedLoves.some((r) => r.tmdbId === 1));
  assert.ok(!result.sharedLoves.some((r) => r.tmdbId === 4), "a title both disliked is not a shared love");
});

test("opposite ratings give a low match and list the biggest disagreements first", () => {
  const me = user([rated(1, 5), rated(2, 5), rated(3, 1), rated(4, 1), rated(5, 4)]);
  const them = user([rated(1, 1), rated(2, 2), rated(3, 5), rated(4, 5), rated(5, 2)]);
  const result = computeTasteMatch(me, them);

  assert.ok(result.percent! < 40, `expected < 40, got ${result.percent}`);
  assert.equal(result.disagreements.length, 3);
  assert.deepEqual(
    result.disagreements.slice(0, 1).map((d) => [d.mine, d.theirs]),
    [[5, 1]],
  );
});

test("no overlap and no taste profiles returns null instead of a made-up number", () => {
  const result = computeTasteMatch(user([rated(1, 5)]), user([rated(2, 5)]));
  assert.equal(result.percent, null);
  assert.equal(matchLabel(result.percent), "Not enough data yet");
});

test("movie and tv with the same TMDB id are different titles", () => {
  const result = computeTasteMatch(user([rated(10, 5, "movie")]), user([rated(10, 5, "tv")]));
  assert.equal(result.sharedTitleCount, 0);
});

test("a favorite and a watchlist row for one title merge into a single entry", () => {
  const me = user([fav(1), rated(1, 5), wants(2)]);
  const them = user([fav(1), wants(2)]);
  const result = computeTasteMatch(me, them);

  assert.equal(result.sharedTitleCount, 2);
  assert.deepEqual(result.bothWantToWatch, [{ tmdbId: 2, mediaType: "movie" }]);
});

test("taste profiles alone still produce a score and shared genres", () => {
  const taste = { dimensions: [70, 60, 80, 40, 50, 65], genres: ["Drama", "Sci-Fi"] };
  const result = computeTasteMatch(user([], taste), user([], { ...taste, genres: ["drama", "Horror"] }));

  assert.ok(result.percent != null);
  assert.equal(result.confidence, "low");
  assert.deepEqual(result.sharedGenres, ["Drama"]);
});

test("labels cover the full range", () => {
  assert.equal(matchLabel(92), "Taste twins");
  assert.equal(matchLabel(72), "Great match");
  assert.equal(matchLabel(20), "Opposite tastes");
});
