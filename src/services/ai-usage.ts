import { TRPCError } from "@trpc/server";

/**
 * Usage limits for the model calls: the Ask box (`movie.askAi`), the taste
 * profile's Regenerate button (`movie.regenerateTasteProfile`) and the
 * automatic taste profile build on page load (`movie.getAiTasteProfile`). Every call is one paid model
 * call, so counts live in the database (`ai_usage` table): on Vercel each
 * serverless instance has its own memory, and an in-memory counter (like
 * `rateLimitedProcedure`) would reset on every cold start.
 *
 * Each counter is a fixed window: it starts at the first ask, and the count
 * resets once the window has passed. The checks run in order and stop at the
 * first one that fails, so asks refused by the per-minute check don't use up
 * the daily allowance.
 */
export const ASK_AI_LIMITS = {
  /** Burst guard: a person reading each pick won't ask more often than this. */
  perUserPerMinute: 5,
  /** Plenty for a real evening of picks; stops one account from running up the bill. */
  perUserPerDay: 30,
  /** Backstop for the whole site, so many new accounts can't run up the bill either. */
  allUsersPerDay: 1000,
} as const;

/**
 * Regenerate on the taste profile (`movie.regenerateTasteProfile`). The
 * profile only changes as titles are saved and rated, so a person needs this
 * rarely; it has its own per-person counts so it never eats into Ask box picks.
 */
export const REGENERATE_TASTE_LIMITS = {
  /** One at a time: each regenerate is a full profile from the model. */
  perUserPerMinute: 1,
  /** Room to regenerate after a few rounds of rating titles in one day. */
  perUserPerDay: 5,
} as const;

/**
 * The automatic taste profile build (`movie.getAiTasteProfile`). A built
 * profile is saved for 7 days, so this only counts when there is no fresh
 * saved profile and the model is about to be asked. A failed build is not
 * saved, so the short window doubles as the cooldown after a failure: page
 * loads in the next 10 minutes don't ask the model again.
 */
export const TASTE_BUILD_LIMITS = {
  /** One build, then wait: also the cooldown after a failed build. */
  perUserPer10Minutes: 1,
  /** A person needs about one build a week; this leaves room for a few failures. */
  perUserPerDay: 3,
} as const;

/**
 * The site-wide daily backstop is shared by every model call (Ask box,
 * Regenerate and the taste profile build), so the total bill has one cap. The key keeps its original name
 * so the count already running in production carries on.
 */
export const SITE_AI_DAY_KEY = "askAi:all:day";

const MINUTE_MS = 60_000;
const TEN_MINUTES_MS = 10 * MINUTE_MS;
const DAY_MS = 24 * 60 * 60_000;

export type UsageScope = "user-minute" | "user-cooldown" | "user-day" | "all-day";
export type AiFeature = "askAi" | "regenerateTaste" | "tasteBuild";

export interface UsageWindow {
  feature: AiFeature;
  scope: UsageScope;
  key: string;
  windowMs: number;
  max: number;
}

export interface UsageCount {
  count: number;
  windowStart: Date;
}

/**
 * Counts one use of `key` and returns the count in the current window
 * (including this use). Must be atomic across serverless instances.
 */
export interface UsageStore {
  consume(key: string, windowMs: number, now: Date): Promise<UsageCount>;
}

export function askAiWindows(userId: number): UsageWindow[] {
  return [
    { feature: "askAi", scope: "user-minute", key: `askAi:user:${userId}:minute`, windowMs: MINUTE_MS, max: ASK_AI_LIMITS.perUserPerMinute },
    { feature: "askAi", scope: "user-day", key: `askAi:user:${userId}:day`, windowMs: DAY_MS, max: ASK_AI_LIMITS.perUserPerDay },
    { feature: "askAi", scope: "all-day", key: SITE_AI_DAY_KEY, windowMs: DAY_MS, max: ASK_AI_LIMITS.allUsersPerDay },
  ];
}

export function regenerateTasteWindows(userId: number): UsageWindow[] {
  return [
    { feature: "regenerateTaste", scope: "user-minute", key: `regenTaste:user:${userId}:minute`, windowMs: MINUTE_MS, max: REGENERATE_TASTE_LIMITS.perUserPerMinute },
    { feature: "regenerateTaste", scope: "user-day", key: `regenTaste:user:${userId}:day`, windowMs: DAY_MS, max: REGENERATE_TASTE_LIMITS.perUserPerDay },
    { feature: "regenerateTaste", scope: "all-day", key: SITE_AI_DAY_KEY, windowMs: DAY_MS, max: ASK_AI_LIMITS.allUsersPerDay },
  ];
}

export function tasteBuildWindows(userId: number): UsageWindow[] {
  return [
    { feature: "tasteBuild", scope: "user-cooldown", key: `tasteBuild:user:${userId}:10min`, windowMs: TEN_MINUTES_MS, max: TASTE_BUILD_LIMITS.perUserPer10Minutes },
    { feature: "tasteBuild", scope: "user-day", key: `tasteBuild:user:${userId}:day`, windowMs: DAY_MS, max: TASTE_BUILD_LIMITS.perUserPerDay },
    { feature: "tasteBuild", scope: "all-day", key: SITE_AI_DAY_KEY, windowMs: DAY_MS, max: ASK_AI_LIMITS.allUsersPerDay },
  ];
}

/** "about 3 hours", "about 25 minutes", "20 seconds" */
export function describeWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.ceil(minutes / 60);
  return `about ${hours} hour${hours === 1 ? "" : "s"}`;
}

export function limitMessage(window: UsageWindow, retryAfterMs: number): string {
  const wait = describeWait(retryAfterMs);
  if (window.feature === "tasteBuild") {
    switch (window.scope) {
      case "user-minute":
      case "user-cooldown":
        return `Your taste profile couldn't be built a moment ago. It will try again in ${wait}.`;
      case "user-day":
        return `Your taste profile couldn't be built today. It will try again in ${wait}.`;
      case "all-day":
        return `Taste profiles are paused for today because of high demand. Try again in ${wait}.`;
    }
  }
  if (window.feature === "regenerateTaste") {
    switch (window.scope) {
      case "user-minute":
      case "user-cooldown":
        return `Your taste profile was just regenerated. Try again in ${wait}.`;
      case "user-day":
        return `You've regenerated your taste profile ${window.max} times today. You can do it again in ${wait}.`;
      case "all-day":
        return `Regenerating is paused for today because of high demand. Try again in ${wait}.`;
    }
  }
  switch (window.scope) {
    case "user-minute":
    case "user-cooldown":
      return `You're asking a little fast. Try again in ${wait}.`;
    case "user-day":
      return `You've used your ${window.max} AI picks for today. You can ask again in ${wait}.`;
    case "all-day":
      return `AI picks are paused for today because of high demand. Try again in ${wait}.`;
  }
}

/**
 * Counts this ask against each window in turn. Throws TOO_MANY_REQUESTS with
 * a message the Ask box can show as-is when any limit is reached.
 */
export async function enforceUsageLimits(
  windows: UsageWindow[],
  store: UsageStore,
  now: Date = new Date(),
): Promise<void> {
  for (const window of windows) {
    const { count, windowStart } = await store.consume(window.key, window.windowMs, now);
    if (count > window.max) {
      const retryAfterMs = windowStart.getTime() + window.windowMs - now.getTime();
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: limitMessage(window, retryAfterMs),
      });
    }
  }
}

/** Same semantics as the database store; for tests and local experiments. */
export function createMemoryUsageStore(): UsageStore & { rows: Map<string, UsageCount> } {
  const rows = new Map<string, UsageCount>();
  return {
    rows,
    async consume(key, windowMs, now) {
      const row = rows.get(key);
      const next =
        !row || row.windowStart.getTime() <= now.getTime() - windowMs
          ? { count: 1, windowStart: now }
          : { count: row.count + 1, windowStart: row.windowStart };
      rows.set(key, next);
      return { ...next };
    },
  };
}

/**
 * One atomic upsert per check: Postgres serialises concurrent asks on the
 * row, so two instances can't both read the same count.
 */
export const prismaUsageStore: UsageStore = {
  async consume(key, windowMs, now) {
    const { default: prisma } = await import("../../lib/prisma.js");
    // Epoch milliseconds, as in Better Auth's "rateLimit" table.
    const nowMs = BigInt(now.getTime());
    const cutoffMs = BigInt(now.getTime() - windowMs);
    const rows = await prisma.$queryRaw<{ count: number; windowStart: bigint }[]>`
      INSERT INTO "ai_usage" ("key", "count", "windowStart")
      VALUES (${key}, 1, ${nowMs})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "ai_usage"."windowStart" <= ${cutoffMs} THEN 1 ELSE "ai_usage"."count" + 1 END,
        "windowStart" = CASE WHEN "ai_usage"."windowStart" <= ${cutoffMs} THEN ${nowMs} ELSE "ai_usage"."windowStart" END
      RETURNING "count", "windowStart"`;
    const row = rows[0];
    if (!row) throw new Error("ai_usage upsert returned no row");
    return { count: Number(row.count), windowStart: new Date(Number(row.windowStart)) };
  },
};

let activeStore: UsageStore = prismaUsageStore;

/** Lets router tests count in memory instead of the database. */
export function setUsageStoreForTests(store: UsageStore | null): void {
  activeStore = store ?? prismaUsageStore;
}

export function enforceAskAiLimit(userId: number, now: Date = new Date()): Promise<void> {
  return enforceUsageLimits(askAiWindows(userId), activeStore, now);
}

export function enforceRegenerateTasteLimit(userId: number, now: Date = new Date()): Promise<void> {
  return enforceUsageLimits(regenerateTasteWindows(userId), activeStore, now);
}

export function enforceTasteBuildLimit(userId: number, now: Date = new Date()): Promise<void> {
  return enforceUsageLimits(tasteBuildWindows(userId), activeStore, now);
}
