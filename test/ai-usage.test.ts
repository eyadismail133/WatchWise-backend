import assert from "node:assert/strict";
import test from "node:test";
import { TRPCError } from "@trpc/server";

// Point Prisma at a dead loopback port before anything imports it: the router
// test below must be refused before it reads anything from the database.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.GROQ_API_KEY = "test-key";

const {
  ASK_AI_LIMITS,
  REGENERATE_TASTE_LIMITS,
  TASTE_BUILD_LIMITS,
  askAiWindows,
  regenerateTasteWindows,
  tasteBuildWindows,
  createMemoryUsageStore,
  describeWait,
  enforceUsageLimits,
  setUsageStoreForTests,
} = await import("../src/services/ai-usage.js");

const start = new Date("2026-12-14T08:00:00Z");
const at = (ms: number) => new Date(start.getTime() + ms);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

async function ask(store: ReturnType<typeof createMemoryUsageStore>, userId: number, now: Date) {
  try {
    await enforceUsageLimits(askAiWindows(userId), store, now);
    return "ok";
  } catch (error) {
    assert.ok(error instanceof TRPCError);
    assert.equal(error.code, "TOO_MANY_REQUESTS");
    return error.message;
  }
}

test("the limits are the documented ones", () => {
  assert.deepEqual(ASK_AI_LIMITS, { perUserPerMinute: 5, perUserPerDay: 30, allUsersPerDay: 1000 });
});

test("a sixth ask within a minute is refused, and allowed again a minute later", async () => {
  const store = createMemoryUsageStore();
  for (let i = 0; i < 5; i++) assert.equal(await ask(store, 1, at(i * 1000)), "ok");
  assert.equal(await ask(store, 1, at(10_000)), "You're asking a little fast. Try again in 50 seconds.");
  assert.equal(await ask(store, 1, at(MINUTE)), "ok");
});

test("asks refused by the per-minute check don't use up the daily allowance", async () => {
  const store = createMemoryUsageStore();
  for (let i = 0; i < 5; i++) await ask(store, 1, at(i));
  for (let i = 0; i < 20; i++) await ask(store, 1, at(1000 + i));
  assert.equal(store.rows.get("askAi:user:1:day")?.count, 5);
  assert.equal(store.rows.get("askAi:all:day")?.count, 5);
});

test("the 31st ask in a day is refused until the day window has passed", async () => {
  const store = createMemoryUsageStore();
  // 30 asks spread over 6 hours, 5 per minute-window.
  for (let i = 0; i < 30; i++) {
    assert.equal(await ask(store, 7, at(Math.floor(i / 5) * HOUR + (i % 5))), "ok", `ask ${i + 1}`);
  }
  assert.equal(
    await ask(store, 7, at(6 * HOUR)),
    "You've used your 30 AI picks for today. You can ask again in about 18 hours.",
  );
  assert.equal(await ask(store, 7, at(24 * HOUR - MINUTE)), "You've used your 30 AI picks for today. You can ask again in about 1 minute.");
  assert.equal(await ask(store, 7, at(24 * HOUR)), "ok");
  // Another person is never affected by user 7's limit.
  assert.equal(await ask(store, 8, at(6 * HOUR)), "ok");
});

test("the site-wide daily cap refuses everyone once reached", async () => {
  const store = createMemoryUsageStore();
  store.rows.set("askAi:all:day", { count: ASK_AI_LIMITS.allUsersPerDay, windowStart: start });
  assert.equal(
    await ask(store, 3, at(2 * HOUR)),
    "AI picks are paused for today because of high demand. Try again in about 22 hours.",
  );
  assert.equal(await ask(store, 3, at(24 * HOUR)), "ok");
});

async function regenerate(store: ReturnType<typeof createMemoryUsageStore>, userId: number, now: Date) {
  try {
    await enforceUsageLimits(regenerateTasteWindows(userId), store, now);
    return "ok";
  } catch (error) {
    assert.ok(error instanceof TRPCError);
    assert.equal(error.code, "TOO_MANY_REQUESTS");
    return error.message;
  }
}

test("Regenerate limits are the documented ones", () => {
  assert.deepEqual(REGENERATE_TASTE_LIMITS, { perUserPerMinute: 1, perUserPerDay: 5 });
});

test("a second Regenerate within a minute is refused, and allowed a minute later", async () => {
  const store = createMemoryUsageStore();
  assert.equal(await regenerate(store, 1, at(0)), "ok");
  assert.equal(
    await regenerate(store, 1, at(20_000)),
    "Your taste profile was just regenerated. Try again in 40 seconds.",
  );
  assert.equal(await regenerate(store, 1, at(MINUTE)), "ok");
  // Refused attempts don't use up the daily allowance.
  assert.equal(store.rows.get("regenTaste:user:1:day")?.count, 2);
});

test("the 6th Regenerate in a day is refused until the day window has passed", async () => {
  const store = createMemoryUsageStore();
  for (let i = 0; i < 5; i++) assert.equal(await regenerate(store, 4, at(i * HOUR)), "ok", `regenerate ${i + 1}`);
  assert.equal(
    await regenerate(store, 4, at(5 * HOUR)),
    "You've regenerated your taste profile 5 times today. You can do it again in about 19 hours.",
  );
  assert.equal(await regenerate(store, 4, at(24 * HOUR)), "ok");
  assert.equal(await regenerate(store, 5, at(5 * HOUR)), "ok");
});

test("Regenerate and the Ask box keep separate per-person counts", async () => {
  const store = createMemoryUsageStore();
  for (let i = 0; i < 5; i++) await ask(store, 2, at(i));
  assert.equal(await regenerate(store, 2, at(10)), "ok");
  assert.equal(store.rows.get("askAi:user:2:day")?.count, 5);
  assert.equal(store.rows.get("regenTaste:user:2:day")?.count, 1);
});

test("Regenerate counts toward the shared site-wide daily cap", async () => {
  const store = createMemoryUsageStore();
  await ask(store, 2, at(0));
  await regenerate(store, 2, at(1));
  assert.equal(store.rows.get("askAi:all:day")?.count, 2);
  store.rows.set("askAi:all:day", { count: ASK_AI_LIMITS.allUsersPerDay, windowStart: start });
  assert.equal(
    await regenerate(store, 6, at(2 * HOUR)),
    "Regenerating is paused for today because of high demand. Try again in about 22 hours.",
  );
});

async function build(store: ReturnType<typeof createMemoryUsageStore>, userId: number, now: Date) {
  try {
    await enforceUsageLimits(tasteBuildWindows(userId), store, now);
    return "ok";
  } catch (error) {
    assert.ok(error instanceof TRPCError);
    assert.equal(error.code, "TOO_MANY_REQUESTS");
    return error.message;
  }
}

test("taste profile build limits are the documented ones", () => {
  assert.deepEqual(TASTE_BUILD_LIMITS, { perUserPer10Minutes: 1, perUserPerDay: 3 });
});

test("a second taste profile build within 10 minutes is refused, and allowed after", async () => {
  const store = createMemoryUsageStore();
  assert.equal(await build(store, 7, at(0)), "ok");
  assert.equal(
    await build(store, 7, at(4 * MINUTE)),
    "Your taste profile couldn't be built a moment ago. It will try again in about 6 minutes.",
  );
  assert.equal(await build(store, 7, at(10 * MINUTE)), "ok");
});

test("the 4th taste profile build in a day is refused until the day window has passed", async () => {
  const store = createMemoryUsageStore();
  for (let i = 0; i < TASTE_BUILD_LIMITS.perUserPerDay; i++) {
    assert.equal(await build(store, 7, at(i * 15 * MINUTE)), "ok");
  }
  assert.equal(
    await build(store, 7, at(3 * HOUR)),
    "Your taste profile couldn't be built today. It will try again in about 21 hours.",
  );
  assert.equal(await build(store, 7, at(24 * HOUR)), "ok");
});

test("taste profile builds keep their own per-person counts", async () => {
  const store = createMemoryUsageStore();
  assert.equal(await build(store, 7, at(0)), "ok");
  assert.equal(await ask(store, 7, at(1_000)), "ok");
  assert.equal(await enforceUsageLimits(regenerateTasteWindows(7), store, at(2_000)), undefined);
  assert.equal(store.rows.get("tasteBuild:user:7:10min")?.count, 1);
  assert.equal(store.rows.get("askAi:user:7:minute")?.count, 1);
  assert.equal(store.rows.get("regenTaste:user:7:minute")?.count, 1);
});

test("taste profile builds count toward the shared site-wide daily cap", async () => {
  const store = createMemoryUsageStore();
  store.rows.set("askAi:all:day", { count: ASK_AI_LIMITS.allUsersPerDay, windowStart: at(0) });
  assert.equal(
    await build(store, 9, at(HOUR)),
    "Taste profiles are paused for today because of high demand. Try again in about 23 hours.",
  );
  assert.ok(tasteBuildWindows(9).some((w) => w.key === "askAi:all:day"));
});

test("wait times read naturally", () => {
  assert.equal(describeWait(0), "1 second");
  assert.equal(describeWait(1_500), "2 seconds");
  assert.equal(describeWait(59_000), "59 seconds");
  assert.equal(describeWait(61_000), "about 2 minutes");
  assert.equal(describeWait(HOUR), "about 1 hour");
  assert.equal(describeWait(HOUR + 1), "about 2 hours");
});

test("askAi is refused before it reads the database or calls the model", async () => {
  const { openai } = await import("../lib/openai.js");
  const { appRouter } = await import("../src/router.js");
  const completionApi = openai.chat.completions;
  const originalDescriptor = Object.getOwnPropertyDescriptor(completionApi, "create");
  let modelCalls = 0;
  Object.defineProperty(completionApi, "create", {
    configurable: true,
    value: async () => {
      modelCalls++;
      throw new Error("the model must not be called");
    },
  });

  const store = createMemoryUsageStore();
  store.rows.set("askAi:user:42:minute", { count: ASK_AI_LIMITS.perUserPerMinute, windowStart: new Date() });
  setUsageStoreForTests(store);
  try {
    const caller = appRouter.createCaller({ session: null, user: null, userId: 42 });
    await assert.rejects(
      caller.movie.askAi({ prompt: "something cosy for tonight" }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === "TOO_MANY_REQUESTS" &&
        error.message.startsWith("You're asking a little fast."),
    );
    assert.equal(modelCalls, 0);

    // Invalid input is rejected by Zod and never counted.
    await assert.rejects(caller.movie.askAi({ prompt: "hi" }));
    assert.equal(store.rows.get("askAi:user:42:minute")?.count, ASK_AI_LIMITS.perUserPerMinute + 1);

    // Signed-out callers are refused before anything is counted.
    const anon = appRouter.createCaller({ session: null, user: null, userId: null });
    await assert.rejects(anon.movie.askAi({ prompt: "something cosy" }), /Sign in required/);
    assert.equal(store.rows.size, 1);
  } finally {
    setUsageStoreForTests(null);
    if (originalDescriptor) {
      Object.defineProperty(completionApi, "create", originalDescriptor);
    } else {
      delete (completionApi as { create?: unknown }).create;
    }
  }
});

test("regenerateTasteProfile is refused before it clears the profile or calls the model", async () => {
  const { openai } = await import("../lib/openai.js");
  const { appRouter } = await import("../src/router.js");
  const completionApi = openai.chat.completions;
  const originalDescriptor = Object.getOwnPropertyDescriptor(completionApi, "create");
  let modelCalls = 0;
  Object.defineProperty(completionApi, "create", {
    configurable: true,
    value: async () => {
      modelCalls++;
      throw new Error("the model must not be called");
    },
  });

  const store = createMemoryUsageStore();
  store.rows.set("regenTaste:user:42:minute", { count: REGENERATE_TASTE_LIMITS.perUserPerMinute, windowStart: new Date() });
  setUsageStoreForTests(store);
  try {
    // The database points at a dead port: reaching it would fail with a
    // connection error, not TOO_MANY_REQUESTS.
    const caller = appRouter.createCaller({ session: null, user: null, userId: 42 });
    await assert.rejects(
      caller.movie.regenerateTasteProfile(),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === "TOO_MANY_REQUESTS" &&
        error.message.startsWith("Your taste profile was just regenerated."),
    );
    assert.equal(modelCalls, 0);

    // Signed-out callers are refused before anything is counted.
    const anon = appRouter.createCaller({ session: null, user: null, userId: null });
    await assert.rejects(anon.movie.regenerateTasteProfile(), /Sign in required/);
    assert.equal(store.rows.get("regenTaste:user:42:minute")?.count, REGENERATE_TASTE_LIMITS.perUserPerMinute + 1);
    assert.equal(store.rows.size, 1);
  } finally {
    setUsageStoreForTests(null);
    if (originalDescriptor) {
      Object.defineProperty(completionApi, "create", originalDescriptor);
    } else {
      delete (completionApi as { create?: unknown }).create;
    }
  }
});
