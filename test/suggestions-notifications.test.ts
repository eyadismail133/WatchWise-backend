import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// Every query is served by the in-memory fake; anything else hits a dead port.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
// Title details for activity metadata come from TMDB; a dead port makes them fail fast (and they are optional).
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
  db.users.push(user(1, "me"), user(2, "rana"), user(3, "stranger"), user(4, "quiet", { isWatchlistPublic: false, isActivityPublic: false }));
  // rana follows me; I follow rana; quiet follows me and rana.
  db.follows.push(
    { id: 1, followerId: 2, followingId: 1, createdAt: new Date() },
    { id: 2, followerId: 1, followingId: 2, createdAt: new Date() },
    { id: 3, followerId: 4, followingId: 1, createdAt: new Date() },
    { id: 4, followerId: 4, followingId: 2, createdAt: new Date() },
  );
  installFakePrisma(prisma, db);
});

const as = (userId: number | null) => appRouter.createCaller({ session: null, user: null, userId });
const movie = { tmdbId: 100, mediaType: "movie" as const };

test("you can only send titles to people who follow you", async () => {
  await assert.rejects(as(1).suggestion.send({ ...movie, recipientIds: [3] }), { code: "FORBIDDEN" });

  const result = await as(1).suggestion.send({ ...movie, recipientIds: [2, 3], note: "  you'll love it  " });
  assert.equal(result.sent, 1);
  assert.deepEqual(result.notFollowingYou, [3]);
  assert.equal(db.suggestions.length, 1);
  assert.equal(db.suggestions[0].note, "you'll love it");

  const [n] = db.notifications;
  assert.equal(n.type, "suggestion_received");
  assert.equal(n.userId, 2);
  assert.equal(n.actorId, 1);
});

test("re-sending refreshes one suggestion and keeps a single unread notification", async () => {
  await as(1).suggestion.send({ ...movie, recipientIds: [2] });
  await as(2).suggestion.respond({ id: db.suggestions[0].id, action: "dismiss" });
  await as(1).suggestion.send({ ...movie, recipientIds: [2], note: "seriously" });

  assert.equal(db.suggestions.length, 1);
  assert.equal(db.suggestions[0].status, "pending", "a dismissed suggestion reopens when re-sent");
  assert.equal(db.notifications.filter((n) => n.type === "suggestion_received" && !n.readAt).length, 1);
});

test("only the recipient can respond; adding never downgrades a watched title", async () => {
  await as(1).suggestion.send({ ...movie, recipientIds: [2] });
  const id = db.suggestions[0].id;
  await assert.rejects(as(3).suggestion.respond({ id, action: "add" }), { code: "NOT_FOUND" });

  db.watchlistItems.push({ id: 50, userId: 2, ...movie, status: "watched", userRating: 4, updatedAt: new Date() });
  const res = await as(2).suggestion.respond({ id, action: "add" });
  assert.equal(res.status, "watched");
  assert.equal(db.watchlistItems.filter((w) => w.userId === 2).length, 1);
  assert.equal(db.watchlistItems[0].status, "watched");
});

test("adding a suggestion puts it on the recipient's watchlist", async () => {
  await as(1).suggestion.send({ ...movie, recipientIds: [2] });
  const res = await as(2).suggestion.respond({ id: db.suggestions[0].id, action: "add" });
  assert.equal(res.status, "added");
  assert.deepEqual(
    db.watchlistItems.map((w) => [w.userId, w.tmdbId, w.status]),
    [[2, 100, "want_to_watch"]],
  );
});

test("inbox and sent lists are scoped to the signed-in user", async () => {
  await as(1).suggestion.send({ ...movie, recipientIds: [2] });
  assert.equal((await as(2).suggestion.inbox({ limit: 20, status: "open" })).items.length, 1);
  assert.equal((await as(1).suggestion.inbox({ limit: 20, status: "open" })).items.length, 0);
  const sent = await as(1).suggestion.sent({ limit: 20 });
  assert.equal(sent.items[0].recipient?.username, "rana");
  await assert.rejects(as(null).suggestion.inbox({ limit: 20, status: "open" }), { code: "UNAUTHORIZED" });
});

test("watching a suggested title tells the sender and closes the suggestion", async () => {
  await as(1).suggestion.send({ ...movie, recipientIds: [2] });
  await as(2).watchlist.add({ ...movie, status: "watched" });

  assert.equal(db.suggestions[0].status, "watched");
  const toSender = db.notifications.filter((n) => n.userId === 1);
  assert.deepEqual(toSender.map((n) => n.type), ["suggestion_watched"]);
});

test("followers with the title on their list hear when a public friend watches it", async () => {
  // I (1) follow rana (2) and want to watch the movie; quiet (4) follows rana too.
  db.watchlistItems.push(
    { id: 60, userId: 1, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() },
    { id: 61, userId: 4, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() },
    { id: 62, userId: 3, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() },
  );
  await as(2).watchlist.add({ ...movie, status: "watched" });

  const told = db.notifications.filter((n) => n.type === "friend_watched_from_list").map((n) => n.userId).sort();
  assert.deepEqual(told, [1, 4], "the stranger (3) does not follow rana");

  // Marking it watched again does not notify twice.
  await as(2).watchlist.add({ ...movie, status: "watched" });
  assert.equal(db.notifications.filter((n) => n.type === "friend_watched_from_list").length, 2);
});

test("a private watcher never triggers list notifications", async () => {
  db.follows.push({ id: 9, followerId: 1, followingId: 4, createdAt: new Date() });
  db.watchlistItems.push({ id: 70, userId: 1, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() });
  await as(4).watchlist.add({ ...movie, status: "watched" });
  assert.equal(db.notifications.length, 0);
});

test("a new follower is notified once while unread", async () => {
  await as(3).social.follow({ userId: 1 });
  await as(3).social.unfollow({ userId: 1 });
  await as(3).social.follow({ userId: 1 });
  assert.equal(db.notifications.filter((n) => n.type === "new_follower" && n.userId === 1).length, 1);
});

test("notifications: unread count and mark-read only touch my own", async () => {
  db.notifications.push(
    { id: 1, userId: 1, actorId: 2, type: "new_follower", readAt: null, createdAt: new Date(), tmdbId: null, mediaType: null, suggestionId: null },
    { id: 2, userId: 2, actorId: 1, type: "new_follower", readAt: null, createdAt: new Date(), tmdbId: null, mediaType: null, suggestionId: null },
  );
  assert.equal((await as(1).notification.unreadCount()).count, 1);
  assert.equal((await as(1).notification.markRead({ ids: [1, 2] })).updated, 1);
  assert.equal(db.notifications.find((n) => n.id === 2)?.readAt, null);
  const list = await as(1).notification.list({ limit: 20 });
  assert.equal(list.items[0].actor.username, "rana");
});

test("blend needs a public watchlist and another person", async () => {
  await assert.rejects(as(1).social.blend({ userId: 4 }), { code: "FORBIDDEN" });
  await assert.rejects(as(1).social.blend({ userId: 1 }), { code: "BAD_REQUEST" });
  db.watchlistItems.push(
    { id: 80, userId: 1, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() },
    { id: 81, userId: 2, ...movie, status: "want_to_watch", userRating: null, updatedAt: new Date() },
  );
  const blend = await as(1).social.blend({ userId: 2 });
  assert.equal(blend.user.username, "rana");
  assert.deepEqual(blend.bothWant, [movie]);
  assert.ok(!("isWatchlistPublic" in blend.user));
});
