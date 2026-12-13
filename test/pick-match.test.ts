import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computePickMatch,
  genreFit,
  ratingScore,
  MIN_TITLES_FOR_MATCH,
} from "../src/services/pick-match.js";

const counts = new Map([
  ["Drama", 6],
  ["Crime", 4],
  ["Thriller", 3],
]);

test("genre fit scores each genre against the most-saved one", () => {
  assert.equal(genreFit(["Drama"], counts), 1);
  assert.equal(genreFit(["Drama", "Romance"], counts), 0.5);
  assert.equal(genreFit(["Animation", "Family"], counts), 0);
  assert.equal(genreFit(["Drama", "Drama"], counts), 1);
  assert.equal(genreFit([], counts), 0);
  assert.equal(genreFit(["Drama"], new Map()), 0);
});

test("rating score trusts many votes and shrinks thin ones", () => {
  assert.equal(ratingScore(8.5, 50_000), 1);
  assert.equal(ratingScore(4.2, 50_000), 0);
  assert.ok(ratingScore(9.5, 10) < 0.5, "a 9.5 from 10 votes stays near average");
  assert.equal(ratingScore(Number.NaN, Number.NaN), ratingScore(6, 0));
});

test("match is a real 0-100 score, not a fixed range", () => {
  const taste = { genreCounts: counts, titleCount: 10 };
  const strong = computePickMatch({ genres: ["Drama", "Crime"], rating: 8.4, voteCount: 20_000 }, taste);
  const weak = computePickMatch({ genres: ["Animation", "Family"], rating: 6.1, voteCount: 3_000 }, taste);
  assert.equal(strong, 88); // 0.75 * (1 + 4/6) / 2 + 0.25 * 1
  assert.equal(weak, 9); // no shared genres, only the rating part counts
  assert.ok(strong! > weak!);
  for (const v of [strong!, weak!]) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100);
});

test("too little history gives no match instead of a made-up one", () => {
  const title = { genres: ["Drama"], rating: 8, voteCount: 1000 };
  assert.equal(computePickMatch(title, { genreCounts: counts, titleCount: MIN_TITLES_FOR_MATCH - 1 }), null);
  assert.notEqual(computePickMatch(title, { genreCounts: counts, titleCount: MIN_TITLES_FOR_MATCH }), null);
});
