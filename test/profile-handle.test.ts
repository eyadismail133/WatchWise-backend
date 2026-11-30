import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { profileHandle, profileWhere } from "../src/services/profile-handle.js";

process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.TMDB_BASE_URL = "http://127.0.0.1:1";

const { default: prisma } = await import("../lib/prisma.js");
const { appRouter } = await import("../src/router.js");
const { emptyDb, installFakePrisma } = await import("./helpers/fake-prisma.js");

test("a profile address is a username or user-<id>", () => {
  assert.deepEqual(profileWhere("Rana"), { username: "rana" });
  assert.deepEqual(profileWhere("user-12"), { id: 12 });
  assert.deepEqual(profileWhere("user12"), { username: "user12" }, "a real username without a dash stays a username");
  assert.deepEqual(profileWhere("user-abc"), { username: "user-abc" }, "not an id, so it simply won't match anyone");
  assert.equal(profileHandle({ id: 12, username: null }), "user-12");
  assert.equal(profileHandle({ id: 12, username: "rana" }), "rana");
});

let db = emptyDb();
beforeEach(() => {
  db = emptyDb();
  db.users.push(
    { id: 2, name: "Rana", username: null, bio: null, image: null, avatar: null, isWatchlistPublic: true, isActivityPublic: true, createdAt: new Date() },
    { id: 3, name: "Me", username: "me_", bio: null, image: null, avatar: null, isWatchlistPublic: true, isActivityPublic: true, createdAt: new Date() },
  );
  db.follows.push({ id: 1, followerId: 2, followingId: 3, createdAt: new Date() });
  db.activities.push({ id: 5, userId: 2, type: "marked_watched", tmdbId: 1, mediaType: "movie", createdAt: new Date() });
  installFakePrisma(prisma, db);
  // _count is a Prisma feature the fake does not model; give getProfile what it needs.
  const user = (prisma as unknown as { user: { findUnique: (a: { where: Record<string, unknown> }) => Promise<unknown> } }).user;
  const base = user.findUnique;
  user.findUnique = async (args) => {
    const row = (await base({ where: args.where })) as Record<string, unknown> | null;
    return row ? { ...row, _count: { followers: 0, following: 1 } } : null;
  };
});

const as = (userId: number | null) => appRouter.createCaller({ session: null, user: null, userId });

test("people without a username still have a working profile", async () => {
  const profile = await as(3).user.getProfile({ username: "user-2" });
  assert.equal(profile.id, 2);
  assert.equal(profile.name, "Rana");

  const activity = await as(3).activity.userActivity({ username: "user-2", limit: 20 });
  assert.deepEqual(activity.items.map((a) => a.id), [5]);

  await assert.rejects(as(3).user.getProfile({ username: "user-999" }), { code: "NOT_FOUND" });
});

test("people without a username can receive suggestions from people they follow", async () => {
  const { items } = await as(3).suggestion.recipients();
  assert.deepEqual(items.map((i) => i.user.id), [2]);
});
