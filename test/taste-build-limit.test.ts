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

test("after a failed build, the next page load does not ask the model again", async () => {
  saveTitle();

  await assert.rejects(
    caller().movie.getAiTasteProfile(),
    (error: unknown) =>
      error instanceof TRPCError &&
      error.code === "INTERNAL_SERVER_ERROR" &&
      error.message.startsWith("Your taste profile couldn't be built just now."),
  );
  assert.equal(modelCalls, 1);
  assert.equal(db.tasteProfiles.length, 0, "a failed build is not saved");

  await assert.rejects(
    caller().movie.getAiTasteProfile(),
    (error: unknown) =>
      error instanceof TRPCError &&
      error.code === "TOO_MANY_REQUESTS" &&
      error.message.startsWith("Your taste profile couldn't be built a moment ago."),
  );
  assert.equal(modelCalls, 1, "the cooldown refuses before the model is asked");
});

test("an older saved profile is shown when the model fails, and while the cooldown runs", async () => {
  saveTitle();
  saveProfile(10);

  const first = await caller().movie.getAiTasteProfile();
  assert.equal(first.summary, "Older saved summary.");
  assert.equal(first.personality, "Night Owl");
  assert.equal(modelCalls, 1);

  const second = await caller().movie.getAiTasteProfile();
  assert.equal(second.summary, "Older saved summary.");
  assert.equal(modelCalls, 1);
});

test("a fresh saved profile is returned without counting or asking the model", async () => {
  saveTitle();
  saveProfile(1);

  const profile = await caller().movie.getAiTasteProfile();
  assert.equal(profile.summary, "Older saved summary.");
  assert.equal(modelCalls, 0);
  assert.equal(store.rows.size, 0);
});

test("people with no saved titles are not counted", async () => {
  const profile = await caller().movie.getAiTasteProfile();
  assert.equal(profile.personality, "Cinema Wanderer");
  assert.equal(modelCalls, 0);
  assert.equal(store.rows.size, 0);
});

test("a successful build is counted once and saved", async () => {
  saveTitle();
  modelReply = async () => ({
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

  const profile = await caller().movie.getAiTasteProfile();
  assert.equal(profile.summary, "Fresh summary.");
  assert.equal(modelCalls, 1);
  assert.equal(store.rows.get("tasteBuild:user:42:10min")?.count, 1);
  assert.equal(db.tasteProfiles[0]?.aiSummary, "Fresh summary.");
});
