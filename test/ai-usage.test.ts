import assert from "node:assert/strict";
import test from "node:test";
import { TRPCError } from "@trpc/server";

// Point Prisma at a dead loopback port before anything imports it: the router
// test below must be refused before it reads anything from the database.
process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
process.env.GROQ_API_KEY = "test-key";

const {
  ASK_AI_LIMITS,
  askAiWindows,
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
