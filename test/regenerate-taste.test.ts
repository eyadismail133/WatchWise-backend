import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { TRPCError } from "@trpc/server";

// Point Prisma at a dead loopback port before anything imports it: every query
// below is served by the in-memory fake, and anything unstubbed fails loudly.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.GROQ_API_KEY = "test-key";
process.env.TMDB_API_KEY = "test-key";

const { default: prisma } = await import("../lib/prisma.js");
const { appRouter } = await import("../src/router.js");
const { openai } = await import("../lib/openai.js");
const tmdbModule = await import("../services/tmdb.js");
const { createMemoryUsageStore, setUsageStoreForTests } = await import("../src/services/ai-usage.js");
const { emptyDb, installFakePrisma } = await import("./helpers/fake-prisma.js");

const DAY = 24 * 60 * 60_000;

let db = emptyDb();
let store = createMemoryUsageStore();
let modelCalls = 0;
let modelReply: () => Promise<unknown> = async () => {
  throw new Error("model is down");
};

const completionApi = openai.chat.completions;
const originalCreate = Object.getOwnPropertyDescriptor(completionApi, "create");

beforeEach(() => {
  db = emptyDb();
  installFakePrisma(prisma, db);
  store = createMemoryUsageStore();
  setUsageStoreForTests(store);
  modelCalls = 0;
  modelReply = async () => {
    throw new Error("model is down");
  };
  Object.defineProperty(completionApi, "create", {
    configurable: true,
    value: async () => {
      modelCalls++;
      return modelReply();
    },
  });
  tmdbModule.clearTmdbCache();
  (tmdbModule.default as unknown as { get: unknown }).get = async (path: string) => {
    if (path === "/movie/100") {
      return { data: { id: 100, title: "Heat", genres: [{ id: 80, name: "Crime" }], release_date: "1995-12-15" } };
    }
    throw new Error(`Unexpected TMDB path ${path}`);
  };
});

afterEach(() => {
  setUsageStoreForTests(null);
  if (originalCreate) Object.defineProperty(completionApi, "create", originalCreate);
  else delete (completionApi as { create?: unknown }).create;
});

const caller = () => appRouter.createCaller({ session: null, user: null, userId: 42 });

function saveTitle() {
  db.watchlistItems.push({ userId: 42, tmdbId: 100, mediaType: "movie", status: "watched", userRating: 5, updatedAt: new Date() });
}

function saveProfile(ageDays: number) {
  db.tasteProfiles.push({
    id: 1,
    userId: 42,
    narrativeScore: 70,
    visualScore: 60,
    emotionalScore: 55,
    pacingScore: 40,
    eraScore: 30,
    genreBreadthScore: 20,
    favoriteGenres: ["Crime"],
    favoriteMoods: ["tense"],
    aiSummary: "Older saved summary.",
    dislikedPatterns: { personality: "Night Owl" },
    updatedAt: new Date(Date.now() - ageDays * DAY),
  });
}

const goodReply = async () => ({
  choices: [
    {
      message: {
        content: JSON.stringify({
          narrative: 80,
          visual: 70,
          emotional: 60,
          pacing: 50,
          era: 40,
          breadth: 30,
          topGenres: ["Crime"],
          topMoods: ["tense"],
          personality: "Heist Lover",
          summary: "Fresh summary.",
        }),
      },
    },
  ],
});

const isKeptError = (error: unknown) =>
  error instanceof TRPCError &&
  error.code === "INTERNAL_SERVER_ERROR" &&
  error.message === "Your taste profile couldn't be regenerated just now. Your current profile is kept.";

function assertOldProfileKept() {
  assert.equal(db.tasteProfiles.length, 1);
  const row = db.tasteProfiles[0]!;
  assert.equal(row.aiSummary, "Older saved summary.");
  assert.equal(row.narrativeScore, 70);
  assert.deepEqual(row.dislikedPatterns, { personality: "Night Owl" });
}

test("a failed Regenerate keeps the saved profile, and the page still shows it", async () => {
  saveTitle();
  saveProfile(1);

  await assert.rejects(caller().movie.regenerateTasteProfile(), isKeptError);
  assert.equal(modelCalls, 1);
  assertOldProfileKept();
  assert.equal(store.rows.get("regenTaste:user:42:day")?.count, 1, "the failed try still counts");

  const shown = await caller().movie.getAiTasteProfile();
  assert.equal(shown.summary, "Older saved summary.");
  assert.equal(modelCalls, 1, "the page load does not ask the model again");
});

test("a Regenerate whose reply is not valid JSON keeps the saved profile", async () => {
  saveTitle();
  saveProfile(1);
  modelReply = async () => ({ choices: [{ message: { content: "not json" } }] });

  await assert.rejects(caller().movie.regenerateTasteProfile(), isKeptError);
  assertOldProfileKept();
});

test("a successful Regenerate replaces the saved profile", async () => {
  saveTitle();
  saveProfile(1);
  modelReply = goodReply;

  const result = await caller().movie.regenerateTasteProfile();
  assert.equal(result.summary, "Fresh summary.");
  assert.equal(modelCalls, 1);
  assert.equal(db.tasteProfiles.length, 1);
  const row = db.tasteProfiles[0]!;
  assert.equal(row.aiSummary, "Fresh summary.");
  assert.equal(row.narrativeScore, 80);
  assert.deepEqual(row.dislikedPatterns, { personality: "Heist Lover" });
});

test("a successful Regenerate with no saved profile yet creates one", async () => {
  saveTitle();
  modelReply = goodReply;

  await caller().movie.regenerateTasteProfile();
  assert.equal(db.tasteProfiles.length, 1);
  assert.equal(db.tasteProfiles[0]?.userId, 42);
  assert.equal(db.tasteProfiles[0]?.aiSummary, "Fresh summary.");
});

test("a Regenerate refused by the limit keeps the saved profile and does not ask the model", async () => {
  saveTitle();
  saveProfile(1);
  modelReply = goodReply;

  await caller().movie.regenerateTasteProfile();
  db.tasteProfiles[0]!.aiSummary = "Older saved summary.";

  await assert.rejects(
    caller().movie.regenerateTasteProfile(),
    (error: unknown) => error instanceof TRPCError && error.code === "TOO_MANY_REQUESTS",
  );
  assert.equal(modelCalls, 1);
  assert.equal(db.tasteProfiles[0]?.aiSummary, "Older saved summary.");
});

test("when no saved title can be looked up, Regenerate keeps the saved profile", async () => {
  saveTitle();
  saveProfile(1);
  (tmdbModule.default as unknown as { get: unknown }).get = async () => {
    throw new Error("TMDB is down");
  };

  await assert.rejects(caller().movie.regenerateTasteProfile(), isKeptError);
  assert.equal(modelCalls, 0);
  assertOldProfileKept();
});

test("with no saved titles at all, Regenerate clears the old summary as before", async () => {
  saveProfile(1);

  const result = await caller().movie.regenerateTasteProfile();
  assert.equal(result.personality, "Cinema Wanderer");
  assert.equal(modelCalls, 0);
  assert.equal(db.tasteProfiles[0]?.aiSummary, null);
  assert.equal(db.tasteProfiles[0]?.narrativeScore, null);
});
