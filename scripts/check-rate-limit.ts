// End-to-end check for database-backed auth rate limiting.
// Needs MIGRATION_TEST_ADMIN_URL: a loopback PostgreSQL role that can create
// databases (same rules as `npm run test:migrations`). Creates one uniquely
// named database, applies all migrations, runs the app in two separate
// processes (proving counters survive a fresh instance) and drops the database.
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

const dbName = `watchwise_ratelimit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const dbUrl = new URL(adminUrl.toString());
dbUrl.pathname = `/${dbName}`;

const childEnv = {
  ...process.env,
  DATABASE_URL: dbUrl.toString(),
  NODE_ENV: "test",
  AUTH_RATE_LIMIT: "on",
  BETTER_AUTH_SECRET: "rate-limit-check-secret-0123456789abcdef",
  BETTER_AUTH_URL: "http://127.0.0.1",
  TRUSTED_ORIGINS: "http://localhost:5173",
  GROQ_API_KEY: "test-key",
  TMDB_API_KEY: "test-key",
};

function run(args: string[]) {
  const res = spawnSync(process.execPath, args, { env: childEnv, encoding: "utf8", windowsHide: true });
  if (res.status !== 0) throw new Error(`${args.join(" ")} failed:\n${res.stderr || res.stdout}`);
  return res.stdout;
}

function probe(phase: string) {
  const out = run([path.resolve("node_modules/tsx/dist/cli.mjs"), "scripts/rate-limit-probe.ts", phase]);
  const line = out.split("\n").find((l) => l.startsWith("RESULT "));
  if (!line) throw new Error(`probe ${phase} printed no result:\n${out}`);
  return JSON.parse(line.slice("RESULT ".length));
}

const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${dbName}"`);
try {
  run([path.resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"]);

  const first = probe("first");
  const statuses = first.ipA.map((r: { status: number }) => r.status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429], "IP A: 5 attempts allowed, 6th blocked");
  assert.ok(Number(first.ipA[5].retryAfter) > 0, "429 carries Retry-After");
  assert.equal(first.ipB.status, 401, "a different IP is not affected");
  assert.ok(first.sessions.every((s: number) => s === 200), "get-session is never limited");
  assert.ok(first.noIp.every((s: number) => s === 401), "requests without an IP never share a bucket");

  const second = probe("second");
  assert.equal(second.ipAAfterRestart.status, 429, "the block survives a fresh app instance");
  assert.equal(second.ipBAfterRestart.status, 401, "IP B still has attempts left after restart");

  const db = new pg.Client({ connectionString: dbUrl.toString() });
  await db.connect();
  const rows = await db.query(`SELECT count(*)::int AS n FROM "rateLimit"`);
  await db.end();
  assert.ok(rows.rows[0].n >= 2, "counters are stored in the rateLimit table");

  console.log("Rate-limit check passed:", JSON.stringify({ ipA: statuses, rows: rows.rows[0].n }));
} finally {
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.end();
}
