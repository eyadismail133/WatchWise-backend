import assert from "node:assert/strict";
import test from "node:test";

// Point Prisma at a dead loopback port before anything imports it: every query
// below is served by the in-memory fake, and anything unstubbed fails loudly
// instead of reaching a real database.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
delete process.env.CLOUDINARY_URL;
delete process.env.CLOUDINARY_CLOUD_NAME;
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;

const { default: prisma } = await import("../lib/prisma.js");
const { appRouter } = await import("../src/router.js");

type Row = Record<string, unknown>;

const users = [
  { id: 1, name: "Me", username: "me_", image: null, avatar: null, isWatchlistPublic: true, isActivityPublic: true },
  { id: 2, name: "Rana", username: "rana", image: null, avatar: null, isWatchlistPublic: true, isActivityPublic: true },
  { id: 3, name: "Quiet", username: "quiet", image: null, avatar: null, isWatchlistPublic: false, isActivityPublic: false },
  { id: 4, name: "Stranger", username: "stranger", image: null, avatar: null, isWatchlistPublic: true, isActivityPublic: true },
];
const follows = [
  { followerId: 1, followingId: 2 },
  { followerId: 1, followingId: 3 },
];
const now = new Date("2026-11-01T00:00:00Z");
const watchlist = [
  { userId: 2, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 5, updatedAt: now },
  { userId: 3, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 4, updatedAt: now },
  { userId: 4, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 5, updatedAt: now },
  { userId: 1, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 5, updatedAt: now },
  { userId: 1, tmdbId: 200, mediaType: "movie", status: "watched", userRating: 5, updatedAt: now },
  { userId: 3, tmdbId: 200, mediaType: "movie", status: "watched", userRating: 5, updatedAt: now },
];
const favorites = [{ userId: 2, tmdbId: 100, mediaType: "movie", createdAt: now, featuredRank: null }];
const activities = [
  { id: 1, userId: 2, type: "marked_watched", tmdbId: 100, mediaType: "movie", createdAt: now },
  { id: 2, userId: 3, type: "marked_watched", tmdbId: 200, mediaType: "movie", createdAt: now },
];

/** Minimal Prisma `where` matcher covering the filters these routers use. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([field, cond]) => {
    if (field === "following" || field === "user") {
      const relatedId = field === "following" ? row.followingId : row.userId;
      const related = users.find((u) => u.id === relatedId) as Row | undefined;
      return !!related && matches(related, cond as Row);
    }
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; notIn?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(row[field]);
      if (c.notIn) return !c.notIn.includes(row[field]);
      if ("not" in c) return row[field] !== c.not;
    }
    return row[field] === cond;
  });
}

const fake = (rows: Row[]) => ({
  findMany: async ({ where }: { where?: Row } = {}) => rows.filter((r) => matches(r, where)),
  findUnique: async ({ where }: { where: Row }) => rows.find((r) => matches(r, where)) ?? null,
});

const db = prisma as unknown as Record<string, Record<string, unknown>>;
Object.assign(db.user, fake(users));
Object.assign(db.follow, fake(follows));
Object.assign(db.watchlistItem, fake(watchlist));
Object.assign(db.favorite, fake(favorites));
Object.assign(db.activity, {
  findMany: async ({ where }: { where: Row }) =>
    activities.filter((a) => (where.userId as { in: number[] }).in.includes(a.userId)).map((a) => ({ ...a, user: users.find((u) => u.id === a.userId) })),
});
Object.assign(db.tasteProfile, { findMany: async () => [] });
Object.assign(db.activityReaction, { findMany: async () => [] });

const callerFor = (userId: number | null) => appRouter.createCaller({ session: null, user: null, userId });

test("the following feed leaves out people whose activity is private", async () => {
  const feed = await callerFor(1).activity.feed({ limit: 20 });
  assert.deepEqual(feed.items.map((a) => a.userId), [2]);
});

test("friends on a title only shows people I follow with a public watchlist, merged with favorites", async () => {
  const { items } = await callerFor(1).social.friendsOnTitle({ tmdbId: 100, mediaType: "movie" });

  assert.deepEqual(items.map((i) => i.user.username), ["rana"]);
  assert.equal(items[0].rating, 5);
  assert.equal(items[0].favorite, true);
  assert.equal(items[0].status, "watched");
});

test("friend signals never include private libraries or people I do not follow", async () => {
  const { friends, items } = await callerFor(1).social.friendSignals();
  assert.deepEqual(friends.map((f) => f.id), [2]);
  assert.ok(items.every((i) => i.userId === 2));
});

test("social signals require sign-in", async () => {
  await assert.rejects(callerFor(null).social.friendSignals(), { code: "UNAUTHORIZED" });
  await assert.rejects(callerFor(null).social.tasteMatch({ userId: 2 }), { code: "UNAUTHORIZED" });
});

test("taste match against a private watchlist reveals no titles", async () => {
  const match = await callerFor(1).social.tasteMatch({ userId: 3 });
  assert.equal(match.titlesHidden, true);
  assert.equal(match.sharedTitleCount, 0);
  assert.deepEqual(match.sharedLoves, []);
  assert.equal(match.percent, null);
});

test("taste match with a public watchlist explains itself with shared titles", async () => {
  const match = await callerFor(1).social.tasteMatch({ userId: 2 });
  assert.equal(match.titlesHidden, false);
  assert.deepEqual(match.sharedLoves, [{ tmdbId: 100, mediaType: "movie" }]);
});

test("taste match rejects self and unknown users", async () => {
  await assert.rejects(callerFor(1).social.tasteMatch({ userId: 1 }), { code: "BAD_REQUEST" });
  await assert.rejects(callerFor(1).social.tasteMatch({ userId: 999 }), { code: "NOT_FOUND" });
});

test("avatar uploads report a clear error when Cloudinary is not configured", async () => {
  await assert.rejects(callerFor(1).user.avatarUploadParams(), { code: "PRECONDITION_FAILED" });
});

test("a profile picture URL that was not uploaded through WatchWise is rejected", async () => {
  await assert.rejects(callerFor(1).user.updateProfile({ image: "https://evil.example/a.png" }), { code: "BAD_REQUEST" });
});
