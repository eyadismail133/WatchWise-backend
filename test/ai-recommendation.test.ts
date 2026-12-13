import assert from "node:assert/strict";
import test from "node:test";

test("the retired Groq model regression uses a free-plan model for recommendations", async () => {
  process.env.GROQ_API_KEY = "test-key";

  const { openai } = await import("../lib/openai.js");
  const { getAiRecommendation } = await import("../services/aiRecommendation.js");
  const completionApi = openai.chat.completions;
  const originalDescriptor = Object.getOwnPropertyDescriptor(completionApi, "create");
  let requestedModel = "";

  Object.defineProperty(completionApi, "create", {
    configurable: true,
    value: async ({ model }: { model: string }) => {
      requestedModel = model;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "Arrival",
                mediaType: "movie",
                explanation: "A thoughtful science-fiction drama.",
              }),
            },
          },
        ],
      };
    },
  });

  try {
    const recommendation = await getAiRecommendation({
      userPrompt: "Recommend smart science fiction",
    });

    assert.equal(recommendation?.title, "Arrival");
    assert.equal(requestedModel, "qwen/qwen3.8-27b");
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(completionApi, "create", originalDescriptor);
    } else {
      delete (completionApi as { create?: unknown }).create;
    }
  }
});

test("a reply that is not a valid pick is rejected, not cast", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const { parsePick } = await import("../services/aiRecommendation.js");
  const bad = [
    "not json",
    "{}",
    "null",
    JSON.stringify({ title: "Arrival", mediaType: "film", explanation: "Smart sci-fi." }),
    JSON.stringify({ title: "  ", mediaType: "movie", explanation: "Smart sci-fi." }),
    JSON.stringify({ title: ["Arrival", "Dune"], mediaType: "movie", explanation: "Smart sci-fi." }),
    JSON.stringify({ title: "Arrival", mediaType: "movie" }),
    JSON.stringify({ title: "Arrival", mediaType: "movie", explanation: "x".repeat(601) }),
  ];
  for (const content of bad) {
    assert.equal(parsePick(content), null, content.slice(0, 40));
  }

  assert.deepEqual(
    parsePick(JSON.stringify({ title: " Arrival ", mediaType: "movie", explanation: "Smart sci-fi.", year: 2016 })),
    { title: "Arrival", mediaType: "movie", explanation: "Smart sci-fi." },
  );
});

test("findMatch only accepts the exact title the model named", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const { findMatch } = await import("../services/aiRecommendation.js");
  const result = (id: number, title: string, mediaType: "movie" | "tv" = "movie") =>
    ({ id, title, mediaType }) as Parameters<typeof findMatch>[1][number];
  const pick = (title: string, mediaType: "movie" | "tv" = "movie") => ({ title, mediaType, explanation: "x" });

  const results = [result(1, "Spirited"), result(2, "Spirited Away")];
  assert.equal(findMatch(pick("Spirited Away (2001)"), results)?.id, 2);
  assert.equal(findMatch(pick("Spirited Away", "tv"), results), null);
  assert.equal(findMatch(pick("Spirited Away: The Return"), results), null);
  assert.equal(findMatch(pick("Amélie"), [result(3, "Amelie")])?.id, 3);
  assert.equal(findMatch(pick("Mission: Impossible"), [result(4, "Mission: Impossible")])?.id, 4);
  assert.equal(findMatch(pick("!!!"), [result(5, "???")]), null);
  assert.equal(findMatch(pick("الفيل الأزرق"), [result(6, "Other"), result(7, "الفيل الأزرق")])?.id, 7);
  assert.equal(findMatch(pick("الفيل الأزرق"), [result(6, "Other")]), null);
});

test("each taste profile field falls back on its own", async () => {
  process.env.GROQ_API_KEY = "test-key";
  const { openai } = await import("../lib/openai.js");
  const { getAiTasteProfile } = await import("../services/aiRecommendation.js");
  const completionApi = openai.chat.completions;
  const originalDescriptor = Object.getOwnPropertyDescriptor(completionApi, "create");
  let reply = "";
  Object.defineProperty(completionApi, "create", {
    configurable: true,
    value: async () => ({ choices: [{ message: { content: reply } }] }),
  });
  const activity = [{ title: "Arrival", genres: ["Drama"], mediaType: "movie", isFavorite: true }];

  try {
    reply = JSON.stringify({
      narrative: 0,
      visual: "85",
      emotional: 140,
      pacing: -3,
      era: 72.6,
      topGenres: ["Drama", 3],
      topMoods: ["tense", "warm", "dark", "funny", "slow", "odd", "extra"],
      personality: "Quiet Thinker",
    });
    const profile = await getAiTasteProfile(activity);
    assert.equal(profile.narrative, 0);
    assert.equal(profile.visual, 50);
    assert.equal(profile.emotional, 100);
    assert.equal(profile.pacing, 0);
    assert.equal(profile.era, 73);
    assert.equal(profile.breadth, 50);
    assert.deepEqual(profile.topGenres, []);
    assert.equal(profile.topMoods.length, 6);
    assert.equal(profile.personality, "Quiet Thinker");
    assert.equal(profile.summary, "Start watching and rating titles to build your taste profile.");

    reply = JSON.stringify({});
    const empty = await getAiTasteProfile(activity);
    assert.equal(empty.narrative, 50);
    assert.equal(empty.personality, "Cinema Wanderer");

    for (reply of ["not json", "[]", "null"]) {
      await assert.rejects(getAiTasteProfile(activity), /taste profile generation failed/);
    }
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(completionApi, "create", originalDescriptor);
    } else {
      delete (completionApi as { create?: unknown }).create;
    }
  }
});
