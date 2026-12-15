// End-to-end check for the Ask box usage counters against real PostgreSQL.
// Needs MIGRATION_TEST_ADMIN_URL: a loopback PostgreSQL role that can create
// databases (same rules as `npm run test:migrations`). Creates one uniquely
// named database, applies all migrations, runs the database store under
// concurrency and drops the database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import pg from "pg";

const raw = process.env.MIGRATION_TEST_ADMIN_URL?.trim();
if (!raw) {
  console.error("MIGRATION_TEST_ADMIN_URL is required (loopback PostgreSQL admin URL).");
  process.exit(1);
}
const adminUrl = new URL(raw);
if (!["postgres:", "postgresql:"].includes(adminUrl.protocol)) throw new Error("Not a PostgreSQL URL.");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(adminUrl.hostname.toLowerCase())) {
  throw new Error(`Refusing non-loopback host "${adminUrl.hostname}".`);
}
if (adminUrl.search || adminUrl.hash) throw new Error("Query strings and fragments are not allowed.");

const dbName = `watchwise_aiusage_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const dbUrl = new URL(adminUrl.toString());
dbUrl.pathname = `/${dbName}`;

const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${dbName}"`);
try {
  const migrate = spawnSync(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: dbUrl.toString() },
    encoding: "utf8",
    windowsHide: true,
  });
  if (migrate.status !== 0) throw new Error(`migrate deploy failed:\n${migrate.stderr || migrate.stdout}`);

  process.env.DATABASE_URL = dbUrl.toString();
  const { default: prisma } = await import("../lib/prisma.js");
  const { prismaUsageStore, enforceUsageLimits, askAiWindows, regenerateTasteWindows, ASK_AI_LIMITS } = await import("../src/services/ai-usage.js");

  try {
    const t0 = new Date("2026-12-14T08:00:00Z");

    // 40 asks at once on one key: every one gets its own count, none lost.
    const counts = await Promise.all(
      Array.from({ length: 40 }, () => prismaUsageStore.consume("check:burst", 60_000, t0).then((r) => r.count)),
    );
    assert.deepEqual([...counts].sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i + 1), "atomic counts");

    // Inside the window the start stays; once it has passed the count resets.
    const inside = await prismaUsageStore.consume("check:burst", 60_000, new Date(t0.getTime() + 59_999));
    assert.equal(inside.count, 41);
    assert.equal(inside.windowStart.getTime(), t0.getTime());
    const after = await prismaUsageStore.consume("check:burst", 60_000, new Date(t0.getTime() + 60_000));
    assert.equal(after.count, 1);
    assert.equal(after.windowStart.getTime(), t0.getTime() + 60_000);

    // The real limits: 5 concurrent asks pass, the 6th is refused.
    const results = await Promise.allSettled(
      Array.from({ length: ASK_AI_LIMITS.perUserPerMinute + 1 }, () => enforceUsageLimits(askAiWindows(9), prismaUsageStore, t0)),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, ASK_AI_LIMITS.perUserPerMinute);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal(refused.reason.code, "TOO_MANY_REQUESTS");

    // Regenerate: 2 at once, 1 passes; it shares the site-wide day count.
    const regen = await Promise.allSettled(
      [0, 1].map(() => enforceUsageLimits(regenerateTasteWindows(9), prismaUsageStore, t0)),
    );
    assert.equal(regen.filter((r) => r.status === "fulfilled").length, 1);

    const rows = await prisma.$queryRaw<{ key: string; count: number }[]>`SELECT "key", "count" FROM "ai_usage" ORDER BY "key"`;
    assert.deepEqual(
      rows.map((r) => [r.key, Number(r.count)]),
      [
        ["askAi:all:day", 6],
        ["askAi:user:9:day", 5],
        ["askAi:user:9:minute", 6],
        ["check:burst", 1],
        ["regenTaste:user:9:day", 1],
        ["regenTaste:user:9:minute", 2],
      ],
    );
    console.log("ai_usage check passed: atomic counts, window reset, 5 asks and 1 Regenerate per minute enforced.");
  } finally {
    await prisma.$disconnect();
  }
} finally {
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.end();
}
