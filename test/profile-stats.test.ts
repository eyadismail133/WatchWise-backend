import assert from "node:assert/strict";
import test from "node:test";
import { computeProfileStats, computeWrapped, type StatEntry } from "../src/services/profile-stats.js";

const details = (over: Partial<NonNullable<StatEntry["details"]>> = {}): NonNullable<StatEntry["details"]> => ({
  title: "T",
  genres: ["Drama"],
  runtime: 120,
  releaseYear: 2010,
  originalLanguage: "en",
  director: null,
  tmdbRating: 7.5,
  voteCount: 5000,
  ...over,
});
let nextId = 1;
const watched = (over: Partial<StatEntry> = {}, d: Partial<NonNullable<StatEntry["details"]>> = {}): StatEntry => ({
  tmdbId: nextId++,
  mediaType: "movie",
  status: "watched",
  rating: null,
  favorite: false,
  watchedAt: new Date("2026-03-10T12:00:00Z"),
  details: details(d),
  ...over,
});
const social = { followers: 0, suggestionsWatched: 0 };

test("counts, hours and rating spread come from the library", () => {
  const stats = computeProfileStats(
    [
      watched({ rating: 5 }),
      watched({ rating: 4 }, { runtime: 90 }),
      watched({ mediaType: "tv" }, { runtime: 45 }),
      { ...watched(), status: "want_to_watch", watchedAt: null, details: null },
    ],
    social,
  );
  assert.deepEqual(stats.counts, { watched: 3, wantToWatch: 1, rated: 2, favorites: 0, movies: 2, shows: 1 });
  assert.equal(stats.movieHours, 4, "TV runtime is per episode, so only movies count toward hours");
  assert.equal(stats.averageRating, 4.5);
  assert.deepEqual(stats.ratingDistribution, [0, 0, 0, 1, 1]);
});

test("genre DNA is weighted by how much someone liked each title", () => {
  const stats = computeProfileStats(
    [
      { ...watched({}, { genres: ["Horror"] }), favorite: true },
      watched({ rating: 1 }, { genres: ["Comedy"] }),
      watched({}, { genres: ["Horror", "Thriller"] }),
    ],
    social,
  );
  assert.equal(stats.genres[0].name, "Horror");
  assert.ok(stats.genres[0].share > 50);
  assert.equal(stats.personality, "Midnight Screamer");
});

test("a favorite and a watchlist row for one title count once", () => {
  const w = watched({ rating: 5 });
  const stats = computeProfileStats([w, { ...w, status: null, rating: null, favorite: true, watchedAt: null }], social);
  assert.equal(stats.counts.watched, 1);
  assert.equal(stats.counts.favorites, 1);
});

test("badges report progress and unlock at their targets", () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    watched({ rating: 5 }, { genres: ["Drama"], releaseYear: 1960 + i * 6, originalLanguage: ["en", "fr", "ja", "ko", "es"][i % 5] }),
  );
  const stats = computeProfileStats(many, { followers: 3, suggestionsWatched: 5 });
  const byId = Object.fromEntries(stats.badges.map((b) => [b.id, b]));

  assert.equal(byId.first_watch.earned, true);
  assert.equal(byId.cinephile.earned, false);
  assert.equal(Math.round(byId.cinephile.progress * 100), 24);
  assert.equal(byId.globetrotter.earned, true);
  assert.equal(byId.time_traveler.earned, true);
  assert.equal(byId.matchmaker.earned, true);
  assert.equal(byId.tastemaker.earned, false);
  assert.ok(byId.specialist, "a dominant genre earns a Buff badge");
  assert.equal(byId.specialist.label, "Drama Buff");
  assert.ok(byId.easy_to_please, "averaging 5/5 over 10+ ratings");
});

test("an empty library has sensible defaults", () => {
  const stats = computeProfileStats([], social);
  assert.equal(stats.averageRating, null);
  assert.equal(stats.personality, "Fresh Ticket");
  assert.ok(stats.badges.every((b) => !b.earned));
});

test("wrapped only counts titles watched in that year", () => {
  const w = computeWrapped(
    [
      watched({ rating: 5, watchedAt: new Date("2026-02-01T00:00:00Z") }, { genres: ["Comedy"] }),
      watched({ rating: 3, watchedAt: new Date("2026-02-20T00:00:00Z") }, { genres: ["Comedy"] }),
      watched({ watchedAt: new Date("2026-07-04T00:00:00Z") }),
      watched({ rating: 5, watchedAt: new Date("2025-12-31T23:00:00Z") }),
    ],
    2026,
  );
  assert.equal(w.watchedCount, 3);
  assert.equal(w.movieHours, 6);
  assert.deepEqual(w.mostActiveMonth, { month: 2, count: 2 });
  assert.equal(w.topGenres[0].name, "Comedy");
  assert.equal(w.favoriteOfYear?.rating, 5);
  assert.ok(w.firstWatch && w.lastWatch);
});

test("the hot take is the rating furthest from the crowd, if far enough", () => {
  const loved = watched({ rating: 5, watchedAt: new Date("2026-05-01T00:00:00Z") }, { tmdbRating: 4.2, voteCount: 900 });
  const agreed = watched({ rating: 4, watchedAt: new Date("2026-05-02T00:00:00Z") }, { tmdbRating: 8, voteCount: 900 });
  const w = computeWrapped([loved, agreed], 2026);
  assert.deepEqual(w.hotTake, { tmdbId: loved.tmdbId, mediaType: "movie", mine: 5, crowd: 2.1 });

  assert.equal(computeWrapped([agreed], 2026).hotTake, null, "a rating close to the crowd is not a hot take");
});

test("an empty year has no picks", () => {
  const w = computeWrapped([], 2026);
  assert.equal(w.watchedCount, 0);
  assert.equal(w.mostActiveMonth, null);
  assert.equal(w.favoriteOfYear, null);
  assert.equal(w.personality, "Fresh Ticket");
});
