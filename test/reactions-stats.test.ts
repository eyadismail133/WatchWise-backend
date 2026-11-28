import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// In-memory fake for the database; TMDB on a dead port so details are simply missing.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.TMDB_BASE_URL = "http://127.0.0.1:1";

const { default: prisma } = await import("../lib/prisma.js");
const { appRouter } = await import("../src/router.js");
const { emptyDb, installFakePrisma } = await import("./helpers/fake-prisma.js");

let db = emptyDb();
const user = (id: number, username: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: username,
  username,
  image: null,
  avatar: null,
  isWatchlistPublic: true,
  isActivityPublic: true,
  ...extra,
});

beforeEach(() => {
  db = emptyDb();
  db.users.push(user(1, "me"), user(2, "rana"), user(3, "quiet", { isWatchlistPublic: false, isActivityPublic: false }));
  db.activities.push(
    { id: 10, userId: 2, type: "marked_watched", tmdbId: 100, mediaType: "movie", createdAt: new Date("2026-04-01T00:00:00Z") },
    { id: 11, userId: 3, type: "marked_watched", tmdbId: 100, mediaType: "movie", createdAt: new Date("2026-04-01T00:00:00Z") },
  );
  installFakePrisma(prisma, db);
});

const as = (userId: number | null) => appRouter.createCaller({ session: null, user: null, userId });

test("reacting sets, switches and clears one reaction, and notifies the owner once", async () => {
  let res = await as(1).activity.react({ activityId: 10, type: "fire" });
  assert.deepEqual(res.counts, { fire: 1 });
  assert.equal(res.mine, "fire");

  res = await as(1).activity.react({ activityId: 10, type: "love" });
  assert.deepEqual(res.counts, { love: 1 }, "switching replaces, it does not add a second reaction");

  res = await as(1).activity.react({ activityId: 10, type: null });
  assert.deepEqual(res.counts, {});
  assert.equal(res.mine, null);

  const notes = db.notifications.filter((n) => n.type === "activity_reaction");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].userId, 2);
});

test("private activity cannot be reacted to, and reacting needs sign-in", async () => {
  await assert.rejects(as(1).activity.react({ activityId: 11, type: "fire" }), { code: "NOT_FOUND" });
  await assert.rejects(as(null).activity.react({ activityId: 10, type: "fire" }), { code: "UNAUTHORIZED" });
});

test("reacting to my own activity does not notify me", async () => {
  await as(2).activity.react({ activityId: 10, type: "wow" });
  assert.equal(db.notifications.length, 0);
});

test("activity timelines include reaction counts and my reaction", async () => {
  db.reactions.push(
    { id: 1, activityId: 10, userId: 1, type: "laugh", createdAt: new Date() },
    { id: 2, activityId: 10, userId: 3, type: "laugh", createdAt: new Date() },
  );
  const page = await as(1).activity.userActivity({ username: "rana", limit: 20 });
  assert.deepEqual(page.items[0].reactions, { counts: { laugh: 2 }, mine: "laugh" });

  const signedOut = await as(null).activity.userActivity({ username: "rana", limit: 20 });
  assert.equal(signedOut.items[0].reactions.mine, null);
});

test("profile stats respect a private watchlist", async () => {
  db.watchlistItems.push({ id: 1, userId: 3, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 5, updatedAt: new Date() });
  await assert.rejects(as(1).user.profileStats({ username: "quiet" }), { code: "FORBIDDEN" });
  const own = await as(3).user.profileStats({ username: "quiet" });
  assert.equal(own.counts.watched, 1);
  assert.equal(own.averageRating, 5);
});

test("wrapped is private unless watchlist and activity are public, and rejects future years", async () => {
  await assert.rejects(as(1).user.wrapped({ username: "quiet", year: 2026 }), { code: "FORBIDDEN" });
  await assert.rejects(as(2).user.wrapped({ username: "rana", year: 2099 }), { code: "BAD_REQUEST" });

  db.watchlistItems.push({ id: 2, userId: 2, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 4, updatedAt: new Date() });
  const w = await as(null).user.wrapped({ username: "rana", year: 2026 });
  assert.equal(w.watchedCount, 1);
  assert.deepEqual(w.mostActiveMonth, { month: 4, count: 1 });
  assert.equal(w.user.username, "rana");
  assert.ok(!("isWatchlistPublic" in w.user));

  const lastYear = await as(null).user.wrapped({ username: "rana", year: 2025 });
  assert.equal(lastYear.watchedCount, 0);
});
