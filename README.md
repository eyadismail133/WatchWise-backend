# WatchWise backend

Express/tRPC API for movie/TV discovery, watchlists, favorites, AI recommendations,
taste profiles, social profiles, follows, comments, and feeds.

- Repository: [eyadismail133/WatchWise-backend](https://github.com/eyadismail133/WatchWise-backend).
- Client: [eyadismail133/WatchWise-frontend](https://github.com/eyadismail133/WatchWise-frontend).
- Contributor rules: [AGENTS.md](AGENTS.md), [instructions.md](instructions.md).

## Stack and layout

TypeScript, Express 5, tRPC 11/SuperJSON, Prisma 7 with PostgreSQL adapter, Better
Auth, Zod, Axios/TMDB, and the OpenAI SDK configured for Groq.

| Path | Responsibility |
| --- | --- |
| `server.ts` | Load environment and listen on `PORT` (default 3000) |
| `app.ts`, `api/[...path].ts` | Express composition and serverless exports |
| `src/router.ts`, `src/routers/` | `AppRouter` and feature procedures |
| `src/context.ts`, `src/trpc.ts` | Sessions, serialization, protection/rate middleware |
| `lib/` | Auth, Prisma adapter, Groq-compatible SDK client |
| `services/`, `src/services/activity.ts` | TMDB/AI and activity recording |
| `prisma/`, `generated/prisma/` | Schema/migrations and generated artifacts |
| `test/` | Node test suites executed with `tsx` |
| `scripts/backfill-usernames.ts` | Database-writing maintenance script; not startup or routine validation |
| `scripts/generate-contract.ts` | Dev-only tool generating reproducible frontend declaration snapshot (`app-router.d.ts`) from compiler closure |

## Local setup

Use Node.js 24.x for this workspace (checked on 24.16.0 with npm 11.13.0).
The repository does not pin a runtime version. Use the committed npm lockfile.

```powershell
git clone https://github.com/eyadismail133/WatchWise-backend.git
cd WatchWise-backend
npm ci
```

Copy the tracked template to an untracked `.env`, then use development values:

```powershell
Copy-Item .env.example .env
```

Do not overwrite an existing local `.env`. Its values are never committed.

```dotenv
DATABASE_URL=postgresql://watchwise:local-password@localhost:5432/watchwise_dev
BETTER_AUTH_SECRET=replace-with-a-long-random-development-secret
BETTER_AUTH_URL=http://localhost:3000
TRUSTED_ORIGINS=http://localhost:5173,http://localhost:4173
TMDB_API_KEY=replace-with-your-tmdb-api-key
GROQ_API_KEY=replace-with-your-groq-api-key
PORT=3000
NODE_ENV=development
```

These are placeholders, not working credentials. Generate a local auth secret:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection for runtime and Prisma CLI |
| `BETTER_AUTH_SECRET` | Private authentication signing secret |
| `BETTER_AUTH_URL` | Backend origin; production startup rejects a missing value |
| `TRUSTED_ORIGINS` | Comma-separated frontend origins for CORS/auth; defaults to `http://localhost:5173` when absent |
| `TMDB_API_KEY` | Server-side TMDB v3 API key |
| `GROQ_API_KEY` | Private Groq key; missing key can prevent app imports/startup |
| `CLOUDINARY_URL` | Optional `cloudinary://<api_key>:<api_secret>@<cloud_name>` for signed profile-picture uploads; or set the three variables below |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Alternative to `CLOUDINARY_URL`. Without either, `user.avatarUploadParams` returns `PRECONDITION_FAILED` |
| `PORT` | Local listener port; defaults to 3000 |
| `NODE_ENV` | `production` enables secure, cross-site session-cookie attributes |

### Local configuration added on 2026-10-15

The ignored `.env` in this workspace uses localhost backend/auth URLs,
`NODE_ENV=development`, frontend/preview trusted origins, supplied provider keys,
and a newly generated development-only auth secret. It contains no frontend Vite
settings. The supplied `TMDB_API_ACCESS_TOKEN` is retained locally, but current
`services/tmdb.ts` authenticates with `TMDB_API_KEY`.

The configured database remains the supplied remote Neon production/shared
database. Running the app locally does not isolate its data; normal signed-in
mutations would affect that database. No migration, backfill, or test write is
permitted against this connection. Replace `DATABASE_URL` with an isolated
development connection before testing writes. Migration verification uses a
separate disposable PostgreSQL cluster on loopback, with fixture data only.
It does not use the installed service or change this runtime connection.
Cloudinary settings belong only in the frontend.

### Database setup and migration repair

The three original migrations are immutable. The appended
`20261016000000_repair_schema` migration supplies the missing auth/profile,
privacy, social/favorite/activity, and TMDB watchlist schema. It runs in one
atomic PostgreSQL operation for a verified historical baseline. It rejects
missing required identities/mappings rather than guessing data. Review the SQL
and verify the target connection before applying it. Unsupported drift requires
separate investigation; ordinary deployment does not detect every untouched
column, default, or constraint difference.

For a newly created, empty, isolated development database:

```powershell
# Set DATABASE_URL to your isolated development database first.
npm exec -- prisma validate
npm exec -- prisma migrate deploy
npm exec -- prisma generate
```

Generation does not create tables. Generated artifacts are tracked; inspect the
diff afterward. `db push`, resets, and `--accept-data-loss` are not the bootstrap
workflow. Nothing runs a migration automatically at app startup.

For an existing historical database, inspect schema and `_prisma_migrations`
first. Replay the original three migrations on an isolated database and compare
their result with the checked-in `scripts/legacy-schema.prisma` snapshot. Before
preparing or upgrading the target, run this read-only preflight:

```powershell
npm exec -- prisma migrate diff --from-config-datasource --to-schema scripts/legacy-schema.prisma --exit-code
```

Exit 0 means no Prisma schema difference; exit 2 means drift to investigate and
exit 1 means an error. Also inspect objects Prisma does not represent, completed
migration history/checksums, and data constraints; use a maintenance window and
backup. Do not run this historical upgrade against a database already matching
the current model. Legacy users need non-NULL names/emails and valid unique identities. Legacy
watchlist rows need verified `(tmdbId, mediaType)` mappings. Internal `titleId`
values are not TMDB IDs. Missing mappings or incompatible shape cause an atomic
failure; no placeholder emails or inferred IDs are used. Only the documented
nullable mapping preparation is supported on top of the historical baseline.

To prepare a supported legacy database, an authorized operator applies
`scripts/prepare-legacy-watchlist.sql`, then fills its nullable mapping columns
using independently verified IDs and `movie`/`tv` values for each watchlist row.
This preparation is separate so verified mappings survive a failed corrective
transaction. Check that no mapping remains NULL before retrying. Preserve the
original title relation and all existing IDs, timestamps, statuses and notes.

If a deploy failed, verify the SQL transaction rolled back and inspect the
database before resolving Prisma's failed-migration metadata. Only after proving
rollback and correcting the reported condition:

```powershell
npm exec -- prisma migrate resolve --rolled-back 20261016000000_repair_schema
npm exec -- prisma migrate deploy
```

Do not mark missing schema changes as applied to skip them, edit original
migration SQL, or rerun blindly after a connection failure. There is no automatic
down migration: after successful deployment, recovery requires a reviewed forward
fix or an authorized backup restore. Production execution/backfill is a separate
operation; the supplied Neon database has not been migrated by this work.

### Already-current database: reconcile history separately

The read-only investigation found the supplied Neon schema already matches
`prisma/schema.prisma`, while its history contains only the original three
completed migrations. Do **not** run the corrective DDL against it. Follow
[Prisma's history reconciliation workflow](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing)
for changes that already exist in a database.

An authorized operator must first prove that the reviewed four-migration chain
replays to the same final schema, compare the target against that proven schema,
inspect migration-specific objects/data invariants, and verify all original
checksums with no unexplained failed/unknown migration records. Record the
reviewed repository revision and corrective SQL checksum. Only after those
checks, and separate production authorization, mark this exact existing change
as applied:

```powershell
npm exec -- prisma migrate resolve --applied 20261016000000_repair_schema
```

This writes migration metadata without executing the corrective SQL. Verify
history and zero schema diff afterward before ordinary deployments. It is not a
substitute for creating missing tables or backfilling legacy rows. The isolated
current-schema fixture tests this reconciliation path; no reconciliation or
other production write was performed against Neon here.

### Reproduce migration checks locally

`npm run test:migrations` requires an explicit `MIGRATION_TEST_ADMIN_URL` for a
disposable PostgreSQL cluster on loopback, whose role can create/drop databases:

```powershell
$env:MIGRATION_TEST_ADMIN_URL="postgresql://watchwise_qa@127.0.0.1:5432/postgres"
npm run test:migrations
```

Use your own local port and credentials. The verifier creates uniquely named
owned fixture databases and removes only those it created. It never falls back
to runtime `DATABASE_URL`. It exercises full bootstrap and repeated deployment,
legacy rollback/preparation/upgrade, already-current history reconciliation and
data preservation, and invalid data/preparation rejection. Historical schema
drift is checked by preflight, not a general-purpose SQL repair engine. It is separate from the service-free unit
suite. A successful schema validation or build alone does not prove migrations.

After configuring database and provider keys:

```powershell
npm run dev
```

Start the frontend separately on `http://localhost:5173`. Its Vite `/api` proxy
targets this service; keep frontend API URL variables unset for local development.
Use `localhost` consistently and update trusted origins if changing ports.

## Endpoints and contract

- `GET /`: `Server is Live!`; liveness only, not database/provider readiness.
- `/api/auth/*`: Better Auth email/password sessions.
- `/api/trpc`: tRPC batch endpoint with SuperJSON; `AppRouter` is exported from
  `src/router.ts`.

Frontend requests include cookies. Preserve auth/cookie/origin alignment. API TMDB
references use `tmdbId` and `mediaType: "movie" | "tv"`; internal title IDs and
display `series` are distinct. No shared frontend/backend type package exists.
The frontend instead checks in a generated declaration snapshot; ordinary
frontend installation/build does not require a sibling checkout.

After changing procedures or inferred types, run `npm run contract:generate`
then `npm run contract:check`. Their default target is sibling
`WatchWise-frontend/src/contracts/app-router.d.ts`; append
`-- --out "C:/path/to/frontend/src/contracts/app-router.d.ts"` for another layout.
Include the frontend declaration with its corresponding consumer change, then
run frontend build, lint, Vitest, and `npm run typecheck:contract`. Check mode is
read-only. Do not manually edit the snapshot. The generator hashes the compiler
source/type closure plus config, lockfile, schema, and itself, normalized to LF;
it starts no API listener and makes no database/provider requests.

## Commands and deployment shape

| Command | Effect |
| --- | --- |
| `npm ci` | Install locked dependencies |
| `npm run dev` | Nodemon with `tsx server.ts` |
| `npm start` | Run `tsx server.ts`, not the compiled bundle |
| `npm run build` | Run `tsc`, emitting ignored `dist/` |
| `npm test` | Run `tsx --test test/**/*.test.ts` |
| `npm run test:migrations` | Verify migrations against owned disposable loopback databases; explicit QA admin URL required |
| `npm exec -- prisma validate` | Validate schema/config, not migration completeness or connectivity |
| `npm exec -- prisma generate` | Regenerate client; may change tracked artifacts |
| `npm run contract:generate` | Generate frontend `app-router.d.ts` declaration snapshot from `AppRouter` closure |
| `npm run contract:check` | Verify frontend contract declaration matches backend source without drift |

There is no backend lint script. `npm start` requires runtime `tsx` even after
building. `api/[...path].ts` exports the app without opening a listener; Vercel
rewrites nested `/api/*` paths to that handler. Local root/rewrite tests do not
prove deployed behavior.

Production needs its backend `BETTER_AUTH_URL`, explicit frontend trusted origins,
and `NODE_ENV=production`; session cookies are HTTP-only, secure, and
`sameSite=none`. Verify browser cookie behavior on intended domains. Deployment,
production migrations, and backfills are separate authorized actions.

### Production domains: 2026-11-27

| Part | Host | Address |
| --- | --- | --- |
| Backend (this repo) | Vercel, custom domain | `https://watchwise-api.eioverse.com` |
| Frontend | Hostinger | `https://watchwise.eioverse.com` |

Both are subdomains of `eioverse.com`, so browsers treat the auth cookies as
same-site. Vercel production env: `BETTER_AUTH_URL=https://watchwise-api.eioverse.com`,
`TRUSTED_ORIGINS=https://watchwise.eioverse.com` (comma-separate further
origins). DNS: `watchwise-api` CNAME to Vercel in the Hostinger zone. A push to
`main` triggers the Vercel production deploy that picks up env changes.

## Assessment baseline: 2026-10-15

Source: `main` at `ed81891`, before these documentation changes.

| Check | Observed result |
| --- | --- |
| `npm ci --no-audit --no-fund` | Pass; vulnerability audit not run |
| `npm run build` | Pass |
| `npm test` | Pass: four tests; Better Auth warns about missing test-environment base URL |
| `npm exec -- prisma validate` | Pass; database connectivity/migrations not checked |

Known source limitations: incomplete migrations; `activity.feed` lacks the
`isActivityPublic` filter used by `userActivity`; a process-local limiter covers
selected procedures; tests are narrow regressions, not database/auth/privacy
integration coverage. No GitHub Actions workflow is checked in.

At this initial assessment, live PostgreSQL/provider flows had not been tested
and no application fixes had been made. Later local checks are recorded below;
production deployment, Groq, and Cloudinary integration remain unverified.
See [instructions.md](instructions.md) for criteria and improvement order.

## Change workflow

Every code, configuration, or user-visible update includes a README update and a
relevant `AGENTS.md`/`instructions.md` workflow update in the same changeset. If
workflow semantics are unchanged, add a verification/change record to the workflow
document anyway. Include
actual validation results and limitations, and obtain GPT-6.1 Sol approval for
code changes. Keep historical checks above distinct from current verification.

## Local setup verification: 2026-10-15

- `npm run build`, `npm test` (four passing tests), and
  `npm exec -- prisma validate` pass with the new local configuration.
- `src/routers/comment.router.ts`: exported `CommentRow` to unblock compiler declaration emit.
  No backend runtime or database/schema changes were made.
- `scripts/generate-contract.ts`: added dev-only contract generator using the TypeScript
  compiler API closure rooted at `src/router.ts`. Normalizes line endings to LF before hashing
  and preserves baseline commit `ed81891c5cfd59afa852bad930fdb9c3b8d14e4b`.
- `npm run contract:generate` emits the standalone `app-router.d.ts` snapshot.
- `npm run contract:check` passed with exit code 0 (zero drift). Tested drift detection on a
  temporarily altered target file; check mode rejected the drift with exit code 1 without
  modifying the target.
- Local backend liveness and proxied anonymous-session requests return HTTP 200;
  the anonymous session is `null`. Proxied TMDB trending returns HTTP 200.
- A read-only `SELECT 1` succeeds on the supplied Neon connection. This proves
  connectivity only, not schema completeness or migration correctness.
- `.env` and `.env.*` are ignored; the placeholder-only `.env.example` is tracked
  by policy. No database migration, backfill, or test write was executed.
- Groq calls and signed-in mutations were not exercised. The local frontend
  homepage renders provider-backed catalog data without browser console errors.
- Independent GPT-6.1 Sol review approved the backend tooling subset after build,
  four tests, Prisma validation, zero-drift/altered-target checks, and independent
  reconstruction of the 23-input source hash under LF and CRLF line endings.
  This does not establish migration or live authenticated-flow correctness.
- Final GPT-6.1 Sol whole-diff review returned **APPROVED** on 2026-10-16,
  carrying this verified tooling subset forward and approving the paired
  frontend fixes, tests, and documentation. At that earlier cleanup approval the
  changes remained local and uncommitted.

## Migration delivery verification: 2026-10-16

Codex independently verified the appended migration and checker against an owned
PostgreSQL **18.4** cluster on loopback, using fixture data only. The complete
`npm run test:migrations` gate passed with exit 0 and removed its owned databases:

| Fixture group | Verified result |
| --- | --- |
| A: Fresh database | All four migrations apply; zero current-model diff; second deploy is a no-op; defaults and sequences work |
| B: Populated historical database | Original-three replay matches the legacy snapshot; missing mappings fail atomically; preparation and authoritative mappings permit retry; zero final diff; every original column/row and sequence preserved before intentional FK/insert checks |
| C: Already-current database | All 12 application tables contain fixture rows; equivalence checked; history resolve plus deploy changes no application data, catalog or sequence state |
| D: Failure/preflight cases | Drift requires diff exit 2; six NULL/duplicate/invalid preparation cases reject and preserve prior application state |

The checker rejects missing/non-loopback admin connections and query/fragment
overrides before connecting. Snapshot comparisons include column definitions,
indexes/constraints, enum labels, sequence parameters/ownership/state and table
rows, excluding expected Prisma history bookkeeping. They verify these fixture
paths, not arbitrary database repair or every possible production custom object.

Backend build, four service-free tests, Prisma validation and the paired frontend
contract check pass. The three historical migration files, current schema and
generated client have no changes. Contract generation was synchronized after the
development dependency metadata update; no API runtime behavior changed here.

Delivery branch: `chore/local-development-setup`. README and workflow documents
are updated with this changeset. The supplied Neon database received no migration,
metadata reconciliation, backfill or test write. Its future history reconciliation
still requires the operator checks and separate production authorization above.
Following-feed privacy, broader auth/provider testing and CI remain separate work.
Independent GPT-6.1 Sol code/test review returned **APPROVED** after rerunning
all backend gates, including the four migration fixture groups, and confirming
that no owned fixture databases remained.

## Rich TMDB API and caching: 2026-11-06

`services/tmdb.ts` gained a per-process TTL cache (10 min default, 600 entries,
in-flight de-duplication) and a 10 s request timeout. List items now carry real
genre names (genre IDs used to be returned as strings), an HD backdrop
(`backdrop_hd`), `voteCount`, `originalLanguage` and a computed
`hidden_gem_score`. TV "upcoming" maps to TMDB `on_the_air` (there is no
`/tv/upcoming`). Existing procedures keep their names and inputs.

New or extended public `movie.*` procedures (all Zod-validated):

| Procedure | Purpose |
| --- | --- |
| `details` (+ optional `region`) | One `append_to_response` call: videos, gallery and logo, keywords, certification, watch providers, recommendations, reviews, external IDs, crew highlights, collection, companies/networks, seasons, next/last episode, budget/revenue |
| `trending` (+ `mediaType`, `page`) | All, movie or TV trending |
| `list` | `popular`, `top_rated`, `now_playing`, `upcoming`, `airing_today`, `on_the_air` |
| `discoverAdvanced` | Genres, excluded genres, year range, minimum rating/votes, runtime, language, streaming providers + region, keywords, people, sort |
| `genres`, `providers` | Filter catalogs |
| `person`, `trendingPeople`, `searchPeople` | People pages and search |
| `season`, `collection`, `reviews` | TV episodes, film sagas, paged reviews |
| `searchAll`, `searchTitles` | Titles + people together, or one media type with pagination |

`watchlist.statusMap` (protected) returns the caller's `{id, tmdbId, mediaType,
status, userRating}` rows so the UI can badge every card from one query.

Checks in this change: `npm run build`, 12 `npm test` tests (8 new TMDB service
tests with a stubbed HTTP client), `npm run contract:generate` and
`npm run contract:check` pass. `npm exec -- prisma validate` could not run in the
build environment (Prisma engine download blocked); `prisma/schema.prisma` is
unchanged. No migration, database write or live TMDB call was made. The cache is
per process, like the rate limiter. Not reviewed by GPT-6.1 Sol; uncommitted.

## Calendar, episode ratings, browse and error mapping: 2026-11-06 (second pass)

New public procedures: `movie.releaseCalendar` (theatrical releases by region
via `with_release_type=2|3`, or TV with episodes airing in the window; ranges up
to ~2 months), `movie.episodeRatings` (all seasons via `append_to_response`
in chunks of 20, plus best/worst/average aired episode) and `movie.browse`
(keyword, company or network header plus paged titles; networks are TV only).
Episodes now include `episodeType` (e.g. `finale`), and `externalIds.imdb` falls
back to the movie `imdb_id`.

Upstream failures are mapped to tRPC errors (`NOT_FOUND`, `TOO_MANY_REQUESTS`,
otherwise `INTERNAL_SERVER_ERROR` "Catalog service unavailable"), so TMDB URLs
and keys never reach clients. `TMDB_BASE_URL` (optional) points the client at a
different TMDB-compatible host for local end-to-end tests.

Checks: build, 16 tests (4 new), contract generate/check. A local end-to-end
sweep ran the real Express app against a fake TMDB server: 33 procedure calls,
including invalid-input (400) and anonymous protected-call (401) cases, all
returned the expected status with no unknown TMDB paths requested. Prisma
validation remains blocked in the build environment; the schema is unchanged.

## Dependency security update: 2026-11-27

`npm audit fix` (non-breaking) upgraded `better-auth` 1.6.11 → 1.7.28 (fixes the
critical OAuth-proxy/magic-link account takeover advisories, patched from 1.7.7),
plus `axios`, `body-parser`, `fast-uri`, `@hono/node-server` and others. Better
Auth 1.7's default tables match `prisma/schema.prisma`, so no migration is needed.
The three list procedures now filter with `(title) => title !== null` instead of
`filter(Boolean)`, so the contract types no longer claim null items (runtime
output is unchanged). Checks: build, 16 tests, `prisma validate`, contract
generate/check, `git diff --check`. Remaining audit items need breaking changes
and are left: `zod` 3 (needs the v4 migration), `effect` via `prisma` (npm's fix
would downgrade Prisma) and `minimatch` via `nodemon` (dev only).

Follow-up 2026-11-27: `package.json` `overrides` pin `effect` 3.22.5 under
`@prisma/config` (Prisma 7.10.1 pins vulnerable 3.20.0) and `minimatch` ^11.0.9
under `nodemon`. Both advisories are cleared; the only remaining audit item is
`zod` 3. Checks: build, 16 tests, `prisma validate`, contract check (only the
source hash changed), `nodemon --version`. Note: the `prisma` CLI is 7.10.1 while
`@prisma/client` and the committed `generated/` client stay 7.8.0; regenerate
only together with a deliberate `@prisma/client` upgrade.

## Edge caching for public data: 2026-11-27

Measured from Europe on the live site: warm API calls took about 0.5 s (the
Vercel function and Neon both run in US East), and cold starts 2.6 to 3 s. Two
changes cut that for public TMDB data:

- `src/cache-policy.ts` lists the public `movie.*` procedures (they never read
  `ctx`). A tRPC batch made only of these skips the Better Auth session lookup
  in `createContext`, so it makes no database round trip.
- Such batches get `Cache-Control: public, max-age=0, s-maxage=300,
  stale-while-revalidate=3600`, so Vercel's edge serves them from the nearest
  region. Mixed or user-specific batches are never cached. A small middleware
  keeps `Origin` in `Vary` (tRPC overwrites the value cors sets), so a cached
  response never carries another origin's CORS header.

`test/cache-policy.test.ts` fails if a movie procedure's public/protected status
and the cache list disagree. Checks: build, 19 tests, contract check, and a local
run confirming headers (public batch cached with `Vary: Origin, ...`, mixed batch
uncached).

## tRPC security update: 2026-11-27

Hostinger's vulnerability scanner flagged `@trpc/server` 11.17.0
(GHSA-wx68-jchj-87rh, WebSocket crash; GHSA-pmm4-m3wj-qm6r, prototype pollution
in `experimental_nextAppDirCaller`). Upgraded to 11.32.2 here and in the
frontend. The regenerated contract only spells out the error shape per router.
Checks: build, 19 tests, contract generate/check.

## Public MCP server: 2026-11-27

`POST /api/mcp` is a stateless, read-only MCP server (Streamable HTTP, JSON
responses) built with `@modelcontextprotocol/sdk`. Tools: `search_titles`,
`get_trending`, `get_title_details`, all backed by the cached TMDB service; no
session or user data is read. GET/DELETE return 405. Links in tool output use
the first `TRUSTED_ORIGINS` entry. The frontend publishes the matching server
card at `/.well-known/mcp/server-card.json`.
Checks: build, 22 tests (new `test/mcp.test.ts`: initialize, tools/list,
tools/call with mocked TMDB, 405 on GET), contract check (hash only).

## Database-backed auth rate limiting: 2026-11-27

Better Auth's default limiter kept counters in each serverless instance's
memory, so on Vercel it gave no real brute-force protection (12 wrong
passwords in 90 s were all accepted). Counters now live in the `rateLimit`
table (`prisma/migrations/20261127000000_add_rate_limit`, additive only).

Rules (`lib/auth.ts`, `authRateLimit`), all per client IP:

| Route | Limit |
| --- | --- |
| `/sign-in/email` | 5 per 5 min |
| `/sign-up/email`, `/change-password`, `/change-email` | 3 per 10 min |
| other auth routes | 100 per min |
| `/get-session` | not limited (called on every page view) |

The client IP comes from `x-vercel-forwarded-for` (set by Vercel), then
`x-forwarded-for`. A request without exactly one IP in those headers is not
limited rather than sharing one global bucket, which would let anyone lock
everyone out. Limiting is on in production; `AUTH_RATE_LIMIT=on` enables it
elsewhere. `@prisma/client`, `@prisma/adapter-pg` and `prisma` are now all
7.10.1 and `generated/` was regenerated with that version.

**Rollout order:** apply the migration to the production database *before*
deploying this code (`npx prisma migrate deploy` with the production
`DATABASE_URL`); with the code first, every auth request would fail. After
deploying, check the logs for Better Auth's "could not determine a client IP"
warning, and confirm a 6th wrong sign-in within 5 minutes returns 429.

Checks: build, 27 unit tests (new `test/auth-rate-limit.test.ts`), `prisma
validate`, contract check (hash only). `npm run test:rate-limit` (new: creates
a loopback disposable database, applies all migrations, runs real sign-in
requests in two processes) and `npm run test:migrations` need
`MIGRATION_TEST_ADMIN_URL`.
Rollout 2026-11-27 (approved by the user): Neon had never applied
`20261016000000_repair_schema`, so `prisma migrate deploy` would also have run
that corrective migration. Instead only this migration's SQL was executed
(`prisma db execute`) and recorded with `prisma migrate resolve --applied
20261127000000_add_rate_limit`. `repair_schema` remains pending on Neon and
needs its own reviewed reconciliation (see the migration workflow). The local
database tests could not run (no local QA password, Docker did not start); the
limiter was verified on the live API instead.
Follow-up 2026-11-28: `prisma migrate diff --from-config-datasource --to-schema
prisma/schema.prisma` against Neon returned an empty migration, so production
already matches the full schema and `repair_schema` must not run its DDL there.
Only its history row is missing; reconcile with
`npx prisma migrate resolve --applied 20261016000000_repair_schema` (metadata
only, no table or data change). Run by the user on 2026-11-28; `prisma migrate
status` now reports "Database schema is up to date!". Run future migrations
with the direct (non-pooler) Neon URL: the pooler can leave Prisma's advisory
lock held on a reused connection.

## Cold-start import trimming: 2026-11-28

Vercel Speed Insights and Web Analytics show no data for this project. That is
expected: both measure browser pages, and this project serves only an API. Use
Observability → Functions (cold start, TTFB, duration) to measure the backend.

Live measurements taken before this change against `watchwise-api.eioverse.com`:
cold requests took about 2.4–2.7 s and warm requests about 0.3–0.5 s.
`X-Vercel-Cache: HIT` showed that public tRPC batches are edge-cached. Functions
run in `iad1`, next to the Neon database in `us-east-1`. Keep that region, since
moving it would add a cross-region round trip to every query.

The change: the MCP SDK (`/api/mcp`) and the OpenAI/Groq client (AI
recommendation and taste-profile calls) now load on first use instead of at
startup. Loading `app.ts` locally (tsx, median of 5 runs) went from about
1,245 ms to about 985 ms. Better Auth is still the largest eager import, at
about 550 ms. It is needed for session checks, so it stays eager.

Checks: `npx tsc --noEmit`, `npm run build` and `npm test` (27/27) pass.
`npm run contract:check` passes after regenerating the frontend contract; only
the source hash in its header changed. Not yet run: the GPT-6.1 Sol review
and a post-deploy cold-start measurement on Vercel.

## Social phase 1: profiles, friends on titles, taste match: 2026-11-28

New and changed tRPC procedures (no schema change, no migration):

| Procedure | Access | What it does |
| --- | --- | --- |
| `user.avatarUploadParams` | signed in, rate-limited | Returns Cloudinary upload parameters signed for `watchwise/avatars/user_<id>` (image formats only, 400×400 face crop). The secret never leaves the server. Missing config → `PRECONDITION_FAILED` |
| `user.updateProfile` | signed in | `image` now only accepts this user's own Cloudinary avatar URL; `null` removes the picture |
| `social.friendsOnTitle` | signed in | People I follow **with a public watchlist** who saved, watched, rated or favorited a title |
| `social.friendSignals` | signed in | Compact index of the same data (latest 1,500 watchlist + 500 favorite rows) so every poster can show friend avatars from one cached query |
| `social.tasteMatch` | signed in | 0–100 match with another user, a label ("Taste twins" … "Opposite tastes"), confidence, shared loves, biggest disagreements, titles you both want to watch and shared genres. A private watchlist contributes only its AI taste profile and no titles (`titlesHidden: true`) |
| `social.suggestedUsers` | signed in | Up to 12 unfollowed users with public watchlists and usernames, ranked by match; falls back to most-followed users when nothing overlaps |
| `activity.feed` | signed in | **Privacy fix:** now leaves out people whose `isActivityPublic` is false (backlog item 2) |

The match score is in `src/services/taste-match.ts` and is a pure function. It
blends rating agreement on titles both people rated or favorited, overlap of
titles both lean towards, and AI taste-profile similarity. Each part is
weighted by how much evidence exists, and it returns `null` instead of a
guess when there is nothing to compare. `movie` and `tv` with the same TMDB id
are different titles.

Deploy note: profile pictures need `CLOUDINARY_URL` (or the three separate
variables) set in Vercel. The live frontend was built without
its old unsigned-upload variables, so uploads were posting to
`api.cloudinary.com/v1_1/undefined`, and sign-up with a photo failed.

Checks: `npx tsc --noEmit`, `npm run build`, `npm test` (47/47, including
`taste-match`, `cloudinary` and `social-privacy` router tests that run against
an in-memory Prisma fake with `DATABASE_URL` pointed at a dead loopback port).
`npm run contract:generate`, `npm run contract:check` and
`npm exec -- prisma validate` pass. Not run: live
signed-in checks against a database (the only configured database is shared
production Neon), a real Cloudinary upload, and the GPT-6.1 Sol review.
Implemented directly by Claude at the user's request.

## Avatar upload fix: 2026-11-28

Profile-picture uploads failed in production after the social phase 1
deploy. The account uses Cloudinary's dynamic folder mode, where the `folder`
upload parameter no longer becomes part of the public ID. The returned URL
therefore lacked `watchwise/avatars/`, and `user.updateProfile` rejected it.
The signed parameters now put the path in `public_id`
(`watchwise/avatars/user_<id>`), which gives the same URL in both fixed and
dynamic folder modes. They also add `invalidate` so a replaced picture is not
served from the CDN cache. Checks: `npm test` 47/47, `npx tsc --noEmit`,
contract regenerated. A real upload still needs to be confirmed on the live site.

## Cloudinary config parsing: 2026-11-28

Live uploads reported "not configured" even though `CLOUDINARY_URL` was set
in Vercel. `readCloudinaryConfig` now also accepts the value exactly as the
Cloudinary dashboard shows it (`CLOUDINARY_URL=cloudinary://...`), with
surrounding quotes and spaces. It still rejects copied placeholders
(`<your_api_secret>`, masked `****`). When config is unusable, the error says
why (not set / wrong form / which variables are missing) and never includes the
secret. Checks: `npm test` 49/49, `npx tsc --noEmit`, contract regenerated.

## Social phase 2: Blend, send to a friend, notifications: 2026-11-28

**Schema change (additive):** migration
`prisma/migrations/20261128000000_add_suggestions_notifications` adds the
`title_suggestions` and `notifications` tables and the `SuggestionStatus` /
`NotificationType` enums. No existing table or column changes. The checked-in
client under `generated/prisma` is regenerated.

| Procedure | Access | What it does |
| --- | --- | --- |
| `social.blend` | signed in | Watch-together view with another user: `bothWant`, `forMe` (they loved, I never saved), `forThem`, `onTheirList`, `onMyList`, plus match % and label. Their watchlist must be public (`FORBIDDEN` otherwise) |
| `suggestion.recipients` | signed in | People who follow me (only they can receive my suggestions), with `alreadySent` for a title |
| `suggestion.send` | signed in, rate-limited | Send a title to up to 10 followers with an optional 280-character note. Re-sending refreshes it (and reopens a dismissed one); people who already watched it are skipped |
| `suggestion.inbox` / `suggestion.sent` | signed in | Received (open or all) and sent suggestions, cursor-paginated, scoped to the caller |
| `suggestion.respond` | recipient only | `add` puts it on the watchlist (never downgrades a watched title); `dismiss` hides it |
| `notification.list` / `unreadCount` / `markRead` | signed in | My notifications only; `markRead` with no ids marks all read |

Notifications are created best-effort in `src/services/social-events.ts`:
- **new follower:** once while unread.
- **suggestion received:** one unread notification per suggestion.
- **suggestion watched:** when the recipient marks it watched; the suggestion becomes `watched`.
- **friend watched a title on your list:** sent to followers who have it as want-to-watch. Only when the watcher's watchlist *and* activity are public, at most 200 recipients, and deduplicated for 30 days.

Checks: `npx tsc --noEmit`, `npm run build`, `npm test` 64/64 (new: `blend`,
`suggestions-notifications` with the in-memory Prisma fake in
`test/helpers/fake-prisma.ts`), `npx prisma validate`,
`npm run contract:generate`. Not run here: `npm run test:migrations`, which
needs the local QA role's password, and live signed-in flows (they need the
migration on Neon). Implemented directly by Claude at the user's request.

**Rollout order:** apply this migration to Neon *before* deploying the code
(`npx prisma migrate deploy` with the production `DATABASE_URL`). Done on
2026-11-28 with the user's approval. It was the only pending migration;
`prisma migrate deploy` applied it and `prisma migrate status` then reported
"Database schema is up to date!". The code was deployed afterwards.

## Social phase 3: reactions, Taste DNA, badges, Wrapped: 2026-11-28

**Schema change (additive):** migration
`prisma/migrations/20261128120000_add_activity_reactions` adds the
`activity_reactions` table (one reaction per person per activity) and the
`ReactionType` enum. It also adds the `activity_reaction` value to
`NotificationType`. No existing rows change.

| Procedure | Access | What it does |
| --- | --- | --- |
| `activity.react` | signed in, rate-limited | Set, switch or clear (`type: null`) my reaction (`fire`, `love`, `laugh`, `wow`, `sad`) on an activity I can see. The owner is notified on a first reaction only, once while unread, and never for their own activity |
| `activity.feed` / `activity.userActivity` | as before | Each item now has `reactions: { counts, mine }` |
| `user.profileStats` | public; owner or public watchlist | Counts, movie hours, average rating and distribution, weighted genre DNA, decades, top directors, languages, a taste personality and 11+ badges with progress |
| `user.wrapped` | public; owner, or watchlist *and* activity public | Year in review: titles watched (from `marked_watched` activity), movie hours, top genres and personality, favorite of the year, busiest month, the "hot take" (rating furthest from TMDB's score), first and latest watch, and the closest taste twin among people they follow with public watchlists |

Pure logic is in `src/services/profile-stats.ts`; data loading is in
`src/services/stats-data.ts`. TMDB details are fetched for at most 120 of the
newest watched or favorite titles, six at a time. The rest still count, and
`sampleSize` says how many had details. TV runtime is per episode, so hours
cover movies only. These responses depend on privacy, so they are not
edge-cached.

Checks: `npx tsc --noEmit`, `npm run build`, `npm test` 78/78 (new:
`profile-stats`, `reactions-stats`), `npx prisma validate`,
`npm run contract:generate`. `npm run test:migrations` still needs the local
QA password.

Rollout 2026-11-28, with the user's approval: `prisma migrate deploy` applied
`20261128120000_add_activity_reactions` to Neon and `prisma migrate status`
reported "Database schema is up to date!". The code was deployed afterwards.

## Profiles for people without a username: 2026-11-30

Profiles were only reachable at `/u/<username>`, so anyone who hadn't picked a
username (Google sign-ins start without one) had no profile page, and links
to them went nowhere. `src/services/profile-handle.ts` resolves a profile
address that is either a username or `user-<id>`. Usernames can't contain
`-`, so the two never collide. `user.getProfile`, `getPublicWatchlist`,
`getFeaturedFavorites`, `profileStats`, `wrapped` and `activity.userActivity`
use it. `social.suggestedUsers` and `suggestion.recipients` no longer leave
out people without a username. Checks: `npm test` 81/81 (new
`profile-handle.test.ts`), `npm run build`, contract regenerated.

## Ask box usage limit: 2026-12-14

`movie.askAi` (the Ask box on Discover) had no limit: every ask is a paid
model call on Groq, and a signed-in account could call it as often as it
liked. It now counts each ask before reading anything or calling the model,
in `src/services/ai-usage.ts`:

| Limit | Value | Why |
| --- | --- | --- |
| per person, per minute | 5 | a person reading each pick won't ask faster; stops scripts |
| per person, per day | 30 | plenty for a real evening of picks |
| whole site, per day | 1,000 | cost backstop if many new accounts are made |

Each counter is a fixed window that starts at the first ask and resets when
the window has passed (so "per day" is 24 hours from the first ask). The
checks run in that order and stop at the first refusal, so asks refused by
the per-minute check don't use up the daily allowance. Over a limit the
procedure throws `TOO_MANY_REQUESTS` with a message the frontend shows as
is, for example "You've used your 30 AI picks for today. You can ask again
in about 5 hours." Invalid prompts (Zod) and signed-out callers are refused
before anything is counted. The limits are constants in `ASK_AI_LIMITS`.

Counters live in the new `ai_usage` table
(`prisma/migrations/20261214000000_add_ai_usage`, additive only), updated
with one atomic `INSERT ... ON CONFLICT` per check, so all Vercel instances
share them. The `rateLimit` table could not be reused: Better Auth deletes
its rows after its own longest window (10 minutes), which would reset a
daily count. `rateLimitedProcedure` is per-instance memory and is not used.
The taste profile (`getAiTasteProfile`, `regenerateTasteProfile`) also calls
the model and is not limited yet (Regenerate is limited since 2026-12-15, see
below).

**Rollout order:** apply the migration to Neon *before* deploying this code
(`npx prisma migrate deploy` with the direct, non-pooler `DATABASE_URL`);
with the code first, every ask fails because the table is missing.

Checks: `npx tsc --noEmit`, `npm run build`, `npm test` 95/95 (new
`test/ai-usage.test.ts`: limits, window resets, the daily allowance kept
when the per-minute check refuses, the site-wide cap, and `askAi` refused
before the database or the model is touched), `npx prisma validate`,
`npm run contract:generate` (hash only). `npm run test:ai-usage` (new) passed
on a disposable local PostgreSQL 16: 40 concurrent asks on one key got counts
1 to 40 with none lost, the window resets on time, and 6 concurrent asks
gave 5 allowed and 1 refused. `npm run test:migrations` passed scenarios A
(fresh deploy of every migration, including this one) and B; scenario C
fails the same way on `main` (it expects 12 model tables, the schema has had
more since 2026-11-27), so that is not caused by this change.

## Regenerate usage limit: 2026-12-15

`movie.regenerateTasteProfile` (Regenerate on the taste profile page) called
the model on every press with no limit, and cleared the saved profile first.
It now counts each press in the same `ai_usage` table, before clearing or
reading anything:

| Limit | Value | Why |
| --- | --- | --- |
| per person, per minute | 1 | each press is a full profile from the model |
| per person, per day | 5 | the profile only changes as titles are rated |
| whole site, per day | 1,000, shared with the Ask box | one cap on the total bill |

Regenerate has its own per-person counters (`regenTaste:user:<id>:minute`,
`regenTaste:user:<id>:day`), so regenerating never uses up Ask box picks, and
asking never blocks Regenerate. The site-wide counter is shared: both count
against `askAi:all:day` (kept under its original key, `SITE_AI_DAY_KEY`, so
the count already running carries on). Over a limit it throws
`TOO_MANY_REQUESTS` with a message such as "You've regenerated your taste
profile 5 times today. You can do it again in about 19 hours."; over a limit
the saved profile is left as it was. The limits are constants in
`REGENERATE_TASTE_LIMITS`. No schema change and no migration: the table and
its columns are unchanged.

Not limited yet: `getAiTasteProfile` calls the model only when there is no
fresh cached profile (7 days), but a failed model reply is not cached, so a
page load after a failure calls the model again. (Limited since 2026-12-16,
see below.)

## Taste profile build limit: 2026-12-16

`movie.getAiTasteProfile` (opening the taste profile page) asks the model
whenever there is no fresh saved profile (7 days). It had no usage count, and a
failed build is not saved, so every page load after a failure asked the model
again (twice per load, with the frontend's one retry). It now counts each
build in the same `ai_usage` table, through `enforceTasteBuildLimit`:

| Limit | Value | Why |
| --- | --- | --- |
| per person, per 10 minutes | 1 | also the cooldown after a failed build |
| per person, per day | 3 | about one build a week is normal; room for a few failures |
| whole site, per day | 1,000, shared with the Ask box and Regenerate | one cap on the total bill |

The count runs only when a build is about to happen: after the saved profile
and the person's saved titles are read (a fresh saved profile, or no saved
titles, never counts), and before the TMDB lookups and the model call. Keys
are `tasteBuild:user:<id>:10min` and `tasteBuild:user:<id>:day`; the site-wide
key is the shared `SITE_AI_DAY_KEY`. When the limit refuses, or the model
fails, an older saved profile (past 7 days) is returned as it is. With no
saved profile, a refusal throws `TOO_MANY_REQUESTS` ("Your taste profile
couldn't be built a moment ago. It will try again in about 6 minutes.") and a
model failure throws `INTERNAL_SERVER_ERROR` with a message the page can show.
If every TMDB lookup fails, a counted build ends without asking the model
(rare). No schema change and no migration. The limits are constants in
`TASTE_BUILD_LIMITS`.

Checks: `npx tsc --noEmit`, `npm run build`, `npm test` 111/111 (new
`test/taste-build-limit.test.ts`: no second model call after a failure, the
older profile kept, fresh profiles and people with no titles not counted, a
successful build counted once and saved; new window tests in
`test/ai-usage.test.ts`), `npx prisma validate`, `npm run contract:check`
after regenerating the frontend snapshot (source hash only, no type change).
`npm run test:ai-usage` not run: the SQL is unchanged.
