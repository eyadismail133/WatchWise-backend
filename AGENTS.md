# WatchWise backend agent instructions

Read [README.md](README.md) for setup and [instructions.md](instructions.md) for
acceptance criteria. Run Git/npm commands in this repository. In the paired local
workspace, also read the parent `AGENTS.md`. Current user instructions take
precedence over repository defaults.

## Coding workflow

1. Codex investigates requirements, architecture, existing changes, and actual
   verification commands; write a bounded implementation brief.
2. Antigravity implements through the installed `agy-delegate` skill and global
   `implement` lane. Read the skill first; use its configured default model unless
   the user chooses another. Include scope, files, context, API/schema effects,
   acceptance criteria, commands, baseline failures, and no-commit instructions.
3. GPT-6.1 Sol (`gpt-6.1-sol`) reviews the actual diff and independently verifies
   relevant gates. A GPT-6.1 Sol orchestrator may review directly; otherwise use
   a GPT-6.1 Sol review subagent or the `codex-delegate` relay with that explicit
   model and `--lane review --read-only`. Use only this model for review.
   Reviewers only report: no edits, delegation, or commits.
4. Require `APPROVED` or `CHANGES_REQUESTED` with evidence. Return findings to the
   same Antigravity conversation using its recorded ID; use `--resume-last` only
   when unambiguous. Repeat until criteria and relevant gates pass. An
   implementer's self-report is not approval.
5. Only Codex lands approved changes within user scope. Review approval does not
   authorize pushing, publishing, or deploying.

Setup, investigation, and documentation-only work do not require implementation
dispatch. If Antigravity is unavailable, unauthenticated, or permission-blocked,
diagnose and report the blocker; do not bypass permissions or silently substitute
another implementer. On this machine the fleet config is
`C:/Users/dell/.config/delegate-skills/config.json`, and the skill is
`C:/Users/dell/.codex/skills/agy-delegate/SKILL.md`. If PATH is stale, prepend
`C:/Users/dell/AppData/Local/agy/bin` to the child PATH, preserving other entries.
Workspace file permissions and shell command permissions are separate.

## Architecture boundaries

- `server.ts`: dotenv and local listener. `app.ts`: Express composition/default
  export. `api/[...path].ts`: serverless export; keep imports free of listeners.
- `src/router.ts`: `AppRouter` contract; `src/routers/`: feature procedures.
- `src/context.ts`, `src/trpc.ts`: identity, SuperJSON, auth/rate middleware.
- `lib/auth.ts`: Better Auth, trusted origins, cookies.
- `lib/prisma.ts`: adapter/client; `lib/openai.ts`: Groq-compatible SDK client.
- `services/`: TMDB and AI; `src/services/activity.ts`: activity recording.
- `prisma/schema.prisma`, `prisma/migrations/`: model and migration history.
- `generated/prisma/`: generated artifacts; never hand-edit them.

## Required guardrails

- Start with `git status --short --branch`; preserve unrelated changes.
- Preserve `/api/auth`, `/api/trpc`, credentialed CORS, SuperJSON, and existing
  procedures unless contract changes are explicitly in scope.
- Validate inputs with Zod; derive acting user IDs from session context. Enforce
  ownership/privacy in all relevant procedures, including following feeds.
- TMDB identity is `(tmdbId, mediaType)` with `movie`/`tv`; internal `Title.id`
  and display `TitleType.series` are distinct.
- Use `.js` extensions in runtime relative imports under NodeNext. No shared type
  package exists; do not couple frontend and backend through sibling imports.
- Never commit `.env`, credentials, dependency/build folders, or user data.
- Schema changes need reviewed migrations and client generation. Preserve the
  appended repair and verified historical preflight workflow; never silently
  reset a database, use production for tests, or run backfills as routine validation.
- Gates: `npm run build`, `npm test`, `npm exec -- prisma validate`, `npm run contract:check`.
  There is no lint script. Schema validation does not check migration drift.
- Contract synchronization: `scripts/generate-contract.ts` generates a standalone
  declaration snapshot (`app-router.d.ts`) using the TypeScript compiler API closure rooted
  at `src/router.ts`. Run `npm run contract:generate` to regenerate and `npm run contract:check`
  to verify zero drift. The generator executes no runtime server listeners, touches no `.env`,
  and makes no database or provider calls. Inputs are normalized to LF before hashing.
- Mock provider calls; add relevant auth/ownership/privacy tests. Report blocked
  database integration separately from successful unit/build checks.
- Do not treat the process-local limiter as distributed protection. New queries
  need bounds; upstream calls need deliberate failure handling and AI output
  needs validation. Avoid blanket suppressions or unexplained `any`.
- Every code/configuration/user-visible changeset must update `README.md` and
  the relevant workflow in `AGENTS.md` or `instructions.md` in the same change.
  If workflow semantics need no change, still add a verification/change record
  to the relevant workflow document. Document actual checks and limitations.
- Treat the local `.env` connection as shared production data if it points to
  the supplied Neon database. Localhost URLs and development cookies do not
  isolate that database. No migrations, backfills, or test writes there.

## Migration delivery workflow: 2026-10-16

Migration changes require `npm run test:migrations` with an explicit disposable
loopback `MIGRATION_TEST_ADMIN_URL`, in addition to build, unit, Prisma validation
and contract gates. Do not use runtime `DATABASE_URL` as the verifier fallback.
Preserve historical SQL, assert fresh-chain schema equality, safe legacy
rejection/upgrade with authoritative TMDB mappings, and unchanged modern data.
Preflight historical targets against the verified legacy comparison schema;
unsupported drift requires separate review. Already-current targets reconcile
history after proving equivalence; they do not execute the corrective DDL again.
Only narrow verified mapping-preparation objects may use guarded `IF NOT EXISTS`.
A Prisma failed-migration metadata resolve is allowed only in
owned QA databases or a separately authorized operator recovery after proving
transaction rollback. An already-current production history reconciliation also
requires separate authorization. Production execution remains outside routine validation.

Codex delivery verification on 2026-10-16 passed build, four unit tests, Prisma
validation, contract drift and all four migration fixture groups on disposable
PostgreSQL 18.4. Complete original-row/sequence preservation and modern
reconciliation were checked alongside guarded rollback and explicit preflight
drift rejection. Original SQL, current model and generated client stayed unchanged.
README records exact scenarios and production limitations.

## TMDB service workflow: 2026-11-06

All TMDB GETs go through `cachedGet` in `services/tmdb.ts` (TTL cache, in-flight
de-duplication, 10 s timeout). Use `getDetails` (lightweight, unchanged shape)
for loops such as watchlists and taste profiles; reserve `getFullDetails` for the
detail page. Bundle related data with `append_to_response` instead of extra
requests. Unit-test service changes by replacing the default axios instance's
`get` and calling `clearTmdbCache()` between tests (see `test/tmdb.test.ts`).
After procedure changes regenerate and check the frontend contract.

Verification on 2026-11-06 (Claude, container): build, 12 tests and contract
check pass; Prisma validation was blocked by the engine download and the schema
is unchanged. GPT-6.1 Sol review was not run in this session.

Second pass 2026-11-06: map upstream errors inside `cachedGet` only; use
`TMDB_BASE_URL` with a fake server for end-to-end checks instead of live keys.
Build, 16 tests and contract check pass.

## Hosting record: 2026-11-27

Documentation-only change (no code or config): README records the production
domains (`watchwise-api.eioverse.com` on Vercel, frontend on Hostinger at
`watchwise.eioverse.com`). When adding a frontend origin, update Vercel
`TRUSTED_ORIGINS` and redeploy; verify CORS and sign-in from the real frontend.

Dependency update 2026-11-27 (Claude, at the user's request; relay not run): use
type-narrowing filters such as `(x) => x !== null`, not `filter(Boolean)`, in
procedure outputs so the generated contract stays accurate. After a Better Auth
upgrade, compare `getAuthTables` with the Prisma auth models before deploying.

Overrides 2026-11-27: remove the `effect`/`minimatch` overrides once Prisma and
nodemon ship patched dependencies. Do not commit `prisma generate` output from a
CLI newer than `@prisma/client`.

## Edge caching workflow: 2026-11-27

When adding or changing a `movie.*` procedure, update `src/cache-policy.ts`;
`test/cache-policy.test.ts` enforces that the list equals the router's public
procedures. Only add procedures whose output is identical for every caller and
that never read `ctx`. Never cache mutations or anything user-specific.

tRPC 2026-11-27: keep `@trpc/server` here and `@trpc/server`/`@trpc/client`/
`@trpc/react-query` in the frontend on the same version; upgrade them together
and regenerate the contract.

MCP 2026-11-27: `src/mcp.ts` must stay read-only and must not read `ctx`,
cookies or user data. When adding or renaming a tool, update the server card in
the frontend's `scripts/prerender.mjs` and `test/mcp.test.ts`.

## Auth rate-limit workflow: 2026-11-27

- Keep `rateLimit.storage = "database"`; memory storage does nothing useful on
  serverless. Keep `"/**"` as the last `customRules` key (first match wins) and
  keep the per-IP guard so a missing IP never creates a shared bucket.
- Changes to the rules need `npm test` plus `npm run test:rate-limit` with a
  loopback `MIGRATION_TEST_ADMIN_URL`.
- Schema changes to `RateLimit` follow the migration workflow above; production
  migrations need the user's explicit approval and run before the code deploy.

## Cold-start workflow: 2026-11-28

Import heavy SDKs used by only one route (MCP SDK, OpenAI client) lazily with
`await import(...)`, not at module top level, so other routes' cold starts stay
small. Measure backend speed in Vercel Observability → Functions. Speed
Insights and Web Analytics are browser-only and stay empty for this API. Keep
the function region co-located with Neon (`iad1` ↔ `us-east-1`).

## Social signals workflow: 2026-11-28

Anything that reveals another user's titles (friend badges, `friendsOnTitle`,
match reasons, suggestions) must apply `isWatchlistPublic`, and anything built
from activity must apply `isActivityPublic`, in the query itself, not only in
the UI. Keep taste scoring in the pure `src/services/taste-match.ts` and cover
it with unit tests. Router privacy tests use the in-memory Prisma fake in
`test/social-privacy.test.ts`; keep its dead-loopback `DATABASE_URL` so tests
can never reach Neon. Avatar uploads stay server-signed: never accept
arbitrary image URLs in `user.updateProfile`.

## Suggestions and notifications workflow: 2026-11-28

Only followers can receive a user's suggestions; keep that check server-side in
`suggestion.send`. Notification side effects live in
`src/services/social-events.ts` and must stay best-effort, deduplicated and
privacy-gated (watchlist + activity public for "friend watched" fan-out).
Router tests for them use `test/helpers/fake-prisma.ts`; extend the fake rather
than pointing tests at a real database. Apply additive migrations to Neon
before deploying code that reads the new tables.

## Stats and reactions workflow: 2026-11-28

Keep stats, badges and Wrapped as pure functions in
`src/services/profile-stats.ts`, with I/O in `src/services/stats-data.ts`.
Bound TMDB lookups (`DETAIL_LIMIT`, limited concurrency). Stats follow
`isWatchlistPublic`; Wrapped needs both flags (or the owner). Never add these
procedures to the public edge-cache allowlist. Reactions follow
`isActivityPublic` and notify only on a first reaction.

## AI usage limit workflow: 2026-12-14

Every procedure that calls the model must count usage in the database through
`src/services/ai-usage.ts` (never `rateLimitedProcedure`, which is
per-instance memory, and never the `rateLimit` table, which Better Auth
prunes). Count after input validation and before any database read or model
call. Keep the error code `TOO_MANY_REQUESTS` and a message the frontend can
show as is. Unit-test limits with `createMemoryUsageStore` and
`setUsageStoreForTests`; check the SQL with `npm run test:ai-usage` and a
loopback `MIGRATION_TEST_ADMIN_URL`. The `ai_usage` migration must reach Neon
before the code deploy, with the user's explicit approval.

2026-12-15: `regenerateTasteProfile` now counts through
`enforceRegenerateTasteLimit` (own per-person keys, shared site-wide key
`SITE_AI_DAY_KEY`). Give each new feature its own per-person keys and its own
messages via `UsageWindow.feature`; share only the site-wide window. Count
before the procedure changes any saved data. Checks are recorded in README.

2026-12-16: `getAiTasteProfile` now counts through `enforceTasteBuildLimit`
(own per-person keys, shared site-wide key). It is the one exception to
"count before any database read": it reads the saved profile and the saved
titles first, so page loads that need no model call are never counted. A
procedure that asks the model on its own (not on a press) must also stop
retrying straight after a failure; here the short per-person window is that
cooldown. Checks are recorded in README.
