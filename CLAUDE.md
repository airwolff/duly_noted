# CLAUDE.md

Duly Noted — AI-powered local government meeting transcription and summarization tool for a regional newsroom.

This file is conventions only. Architecture, data model, and pipeline design live in `SPEC.md`. If a question is "how does the system work," read `SPEC.md`. If it is "how do we write code in this repo," it is here.

---

## 1. Repo layout

Monorepo. pnpm workspaces. Three apps, two shared packages, plus Supabase Edge Functions.

```
duly-noted/
├── apps/
│   ├── web/           Next.js (App Router). Deploys to Cloudflare Pages.
│   ├── worker/        Node/TS background worker. Deploys to Render
│   │                  Background Worker. Long-running poll loop.
│   └── worker-cron/   Node/TS scheduled job. Deploys to Render Cron Job.
│                      Triggered on a schedule, exits when done.
├── packages/
│   ├── db/            Supabase client factories, the hand-maintained
│   │                  Database types, DB test helpers and tests.
│   └── shared/        Zod schemas, prompt templates, segmentation logic,
│                      domain types, LLM-side helpers.
├── supabase/
│   ├── migrations/    SQL migrations. Append-only.
│   ├── functions/     Edge Functions (Deno runtime). Vendor webhook
│   │                  receivers and other DB-adjacent serverless logic.
│   ├── roles.sql      Local only: sets cloud's default privileges
│   │                  before migrations run (§6).
│   ├── seed.sql       Local-dev seed data.
│   └── config.toml    Supabase CLI config.
├── scripts/           check-edge-functions.sh (Deno checks) and
│                      smoke-prod.ts (production smoke check). Outside
│                      the workspaces, so pnpm lint/typecheck skip them.
├── docs/
│   ├── adr/           Architecture decision records, one file per decision.
│   ├── audits/        Post-session audit reports + _known-non-issues.md.
│   ├── qa/            Reader QA checklist (pnpm smoke covers part of it).
│   └── workflows/     Process docs (build-cycle.md and equivalents).
├── render.yaml        Render blueprint for the worker and cron.
├── SPEC.md            Product + architecture spec. Source of truth.
└── CLAUDE.md          This file.
```

Shared code rule: if a type or helper is touched by more than one app, it lives in `packages/db` (if it touches the database) or `packages/shared` (otherwise). Do not import across apps. Do not import from one app into another's tests.

Edge Functions in `supabase/functions/` run on Deno and have their own dependency surface. They may import from `packages/shared` only if the import is Deno-compatible (no Node-only built-ins). The `Database` types from `packages/db` are safe to consume. The working pattern is `supabase/functions/search` importing `packages/shared/src/embedding/` (B9), and `asr-webhook` importing `packages/shared/src/asr.ts`:

- **Import by relative path.** The function imports the module by relative path with its `.ts` extension.
- **Use `.ts` extensions inside the module.** Deno does not map `.js` to `.ts`. `rewriteRelativeImportExtensions` in `tsconfig.base.json` turns them back into `.js` in `dist`.
- **Map bare specifiers in the function's `deno.json`.** For example, `zod` maps to `npm:zod@<version>`.
- **Deploy with `--use-api`.** It uploads files from outside `supabase/functions`; the Docker bundler does not. Every function deploys this way.
- **Keep the handler testable.** Each function's logic lives in `handler.ts` as `createHandler(deps)`, with its clients, secrets and `fetch` passed in; `index.ts` only reads env and calls `Deno.serve`. Tests (`handler.test.ts`, Deno's `node:assert`) run with no permissions in the CI `edge-functions` job, or locally with `pnpm functions:check`.

---

## 2. Stack

- Runtime: Node 24 LTS for `apps/*`. Pin via `.nvmrc` and `engines.node` in `package.json`.
- Edge Functions: Deno (managed by Supabase). No version pin needed; track Supabase's supported runtime.
- Language: TypeScript, strict mode (`"strict": true`, `"noUncheckedIndexedAccess": true`).
- Web: Next.js (App Router) on Cloudflare Pages via `@cloudflare/next-on-pages`.
- Worker: plain Node/TS service on Render Background Worker (Starter, $7/mo). Custom Dockerfile because yt-dlp + ffmpeg are required.
- Cron: plain Node/TS service on Render Cron Job. Same package layout as `apps/worker`, separate entrypoint, separate deploy.
- DB / Auth / Storage: Supabase, on the Free plan (SPEC.md §Fixed cost lists its limits). Postgres with RLS on every exposed table. pgvector for the search semantic arm (Slice 6).
- Auth: Supabase email + password, with the email (magic) link as the fallback (ADR 0028). Invite-only: sign-ups are closed. No OAuth at v1. Session middleware in `apps/web` validates the Supabase session cookie on every request.
- ASR vendor: AssemblyAI. Async + webhook callback to a Supabase Edge Function.
- LLM vendor: Anthropic Claude (Opus 4.7 for segmentation and summarization). Called from `apps/worker`.
- Embedding vendor: OpenAI `text-embedding-3-small` (1536 dims, native). Called from `apps/worker` for index time and from `supabase/functions/search` for query time.
- Validation: Zod at every API boundary and every external input (YouTube responses, ASR webhook payloads, LLM outputs, embedding-API responses). `.env` is also validated via Zod at boot.
- HTTP client: native `fetch`. No axios.
- Testing: Vitest. Use `vitest run` for CI, `vitest` for watch. Playwright deferred to post-MVP.
- Lint: ESLint + `@typescript-eslint`. Format: Prettier. Both run via pnpm scripts at the repo root.
- Queue: Postgres. The worker polls `meetings.status` for state transitions. No Redis, no SQS.
- Migrations: Supabase CLI. Migrations checked into `supabase/migrations/` and run from a GitHub Action on merge to `main`, never from worker boot.
- Secrets store of record: Dashlane. Manual sync to Cloudflare Pages, Render, and Supabase dashboards. Do not propose Doppler, 1Password, Infisical, etc. — the workflow is locked.

Prefer the listed tools. If a task seems to need something else, raise it before installing.

---

## 3. Commands

Run from the repo root unless noted.

```
pnpm install                       # bootstrap workspace
pnpm -r build                      # build all workspaces
pnpm -r test                       # run all tests
pnpm -r typecheck                  # tsc --noEmit across workspaces
pnpm -r lint                       # ESLint
pnpm format                        # Prettier write
pnpm format:check                  # Prettier check (CI gate)
pnpm -F web dev                    # local Next.js dev server
pnpm -F worker dev                 # local worker (tsx watch)
pnpm -F worker start               # production worker entrypoint
pnpm -F worker-cron start          # one-shot cron entrypoint (also runs locally)
pnpm smoke [base-url]              # read-only production smoke check (docs/qa/reader-checklist.md)
pnpm functions:check               # deno check, lint and test every Edge Function (needs Deno)
supabase start                     # local Postgres + Studio + Edge Functions runtime
supabase migration new <n>         # create a migration
supabase db reset                  # rebuild local DB from migrations + seed
supabase functions serve           # run Edge Functions locally
supabase functions deploy <name>   # deploy a single Edge Function
supabase secrets set KEY=value     # set a secret on the Supabase project for Edge Functions
docker build -f apps/worker/Dockerfile -t duly-noted-worker .  # build the worker container locally (run from repo root)
```

Always run `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check` before declaring a task done, plus `pnpm functions:check` when `supabase/functions/` or a module it imports changed.

---

## 4. Code style

- 2-space indentation. No tabs.
- File and directory names: `kebab-case.ts` for files, `kebab-case/` for directories. React component files are kebab-case too (`search-input.tsx`); the component they export is `PascalCase` (`SearchInput`).
- Type names: `PascalCase`. Variables and functions: `camelCase`. Constants: `SCREAMING_SNAKE_CASE` only for true module-level constants.
- One default export max per file. Prefer named exports.
- Imports: the `@/` alias inside `apps/web`, the only workspace that defines it. Packages and the Node apps use relative imports, with `.ts` extensions where §1 requires them for Deno. No deep cross-app imports — go through `packages/db` or `packages/shared`.
- No `any`. Use `unknown` plus narrowing or define the type. If `any` is genuinely needed, add a one-line comment explaining why.
- No `enum`. Use string literal unions or `as const` objects.
- React: server components by default in `apps/web`. Client components require an explicit reason and a `// client:` comment naming it (interactivity, browser API, etc.).
- DB access: only through the Supabase client factory in `packages/db`. No raw `pg` connections. No new Supabase clients created ad hoc inside an app.
- All times in the database are `timestamptz` (UTC). Display-time conversion happens at the UI layer.

---

## 5. Workflow rules

- Plan mode first for any task that touches more than one file or adds a dependency. Show the plan, wait for approval, then code.
- One vertical slice per session. Slice boundaries are listed in `SPEC.md`. Use `/clear` between slices.
- Conventional Commits. `feat:`, `fix:`, `chore:`, `refactor:`, `docs:`, `test:`. Scope optional.
- Branch from `main`. PR previews on Cloudflare. Merge squashes to `main`.
- Before opening a PR: `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check` must pass locally, and `pnpm functions:check` when Edge Function code changed.
- Migrations are append-only. Never edit a migration that has been merged. Add a new one.
- When adding an external dependency, justify it in the PR description. Default to standard library or existing deps.
- When you are about to add a new vendor key or API surface, check `SPEC.md` first — the architecture may already specify a different path.

---

## 6. Hard rules — do not violate

- `SUPABASE_SERVICE_ROLE_KEY` lives only on `apps/worker`, `apps/worker-cron`, and Supabase Edge Functions in `supabase/functions/`. Never import it from `apps/web`. Never embed it in a client bundle. The web app uses `NEXT_PUBLIC_SUPABASE_ANON_KEY` and relies on RLS.
- `ASR_VENDOR_API_KEY` lives only on `apps/worker` and the `supabase/functions/asr-webhook` Edge Function. The Edge Function fetches the completed transcript from AssemblyAI; no other surface holds the vendor key.
- `OPENAI_API_KEY` lives only on `apps/worker` and the `supabase/functions/search` Edge Function. The worker holds it for index-time embedding generation (Slice 6 pipeline). The Edge Function holds it for query-time embedding generation. The web app does not hold it. Cloudflare Pages env does not include it. `apps/worker-cron` does not hold it.
- `ANTHROPIC_API_KEY` lives only on `apps/worker`. The web app and Edge Functions do not call Anthropic.
- Vendor webhook receivers run as Supabase Edge Functions in `supabase/functions/`. `apps/web` does not host webhook receivers. Receivers verify the auth header against `ASR_WEBHOOK_SECRET` before any side effect (DB write, vendor fetch, Storage upload).
- Webhook-receiving Edge Functions must disable JWT verification at the gateway. Any function under `supabase/functions/` that accepts third-party webhook callbacks must declare `verify_jwt = false` in a `[functions.<name>]` block in `supabase/config.toml`. Authentication is performed inside the function body using the configured webhook auth header (e.g. `X-DulyNoted-Webhook` for AssemblyAI). Without this declaration, Supabase's gateway rejects every callback with 401 before the function code runs — including the in-body auth check.
- User-facing Edge Functions (called from `apps/web` on behalf of an authenticated user, e.g. `supabase/functions/search`) keep JWT verification ENABLED. The web layer forwards the user's JWT in the Authorization header; the Edge Function calls downstream RPCs with the same JWT so RLS gates results by the caller's identity.
- Every new table must have RLS enabled in the same migration that creates it. A table without an RLS policy is a bug.
- Every RLS policy must be paired with the corresponding table-level GRANT (`SELECT`/`INSERT`/`UPDATE`/`DELETE` for `anon`, `authenticated`, or `service_role` as appropriate) in the same migration. RLS without GRANT silently fails to expose the API path; both are required for Supabase.
- Every direct table query from a service-role surface needs a `GRANT` on that table, regardless of whether the table also has RLS or RPC access paths. The rule above handles one direction (RLS → GRANT). The converse also holds: if `apps/worker*/src/**` or `supabase/functions/**/*.ts` contains `from('<table>')` against a table queried as `service_role`, that table needs `GRANT SELECT` (or the appropriate verb) to `service_role` in the migration history. RPC `SECURITY DEFINER` paths bypass role grants and can mask missing direct-table grants in local dev — only cloud `service_role` enforcement surfaces the gap.
- RPCs called from authenticated user surfaces (web app or user-facing Edge Functions) must NOT use `SECURITY DEFINER`. They run as the caller so the membership-aware RLS policies on `publications`, `towns`, `boards`, `meetings`, `segments`, and `memberships` gate the result set. Worker-only RPCs (claim/complete/abandon trios) may use `SECURITY DEFINER` because the worker is service-role and the policy boundary is irrelevant; this is the only safe place for that escalation. **Exception — self-scoped SECURITY DEFINER RPCs.** A `SECURITY DEFINER` RPC may be granted `EXECUTE TO authenticated` when all three conditions hold: (1) the function takes no input parameters that could expand the scope of its reads or writes beyond the calling user's own data; (2) all reads and writes inside the function are bounded to `auth.uid()` (the authenticated caller's identity); and (3) the function returns no row data to the caller (integer count or `void` only). `public.resolve_pending_invitations()` is the canonical example: it reads `auth.users.email` (inaccessible to `authenticated` directly) and writes `memberships` (blocked by RLS under `authenticated`), but both operations are scoped exclusively to the caller's own record and the function returns only an integer count. Any future RPC that does not meet all three conditions must use the Edge Function path.
- **The local test database carries cloud's default privileges.** In cloud, new `public` tables give `anon`, `authenticated` and `service_role` no SELECT/INSERT/UPDATE/DELETE and new functions no EXECUTE, so every privilege comes from a migration `GRANT`. The CLI image's defaults grant everything; `supabase/roles.sql` (local only, applied before migrations) revokes them, and the CI `db-tests` job checks the result. Don't relax it to make a test pass: a test that needs a privilege cloud lacks has found a missing `GRANT`. Test fixtures that need more than service_role's real grants go through `packages/db/src/test-sql.ts`.
- **DROP-side DDL uses `IF EXISTS`.** `drop policy`, `drop table`, and `drop index` statements include `if exists` to tolerate cloud drift from manual SQL Editor edits in the Supabase web UI. CREATE-side DDL remains bare per NI-003 (Supabase CLI applies migrations transactionally, so partial-apply recovery isn't a CREATE-side concern). The asymmetry is intentional: DROP-side `IF EXISTS` is one-way-ratchet defensive and never causes harm; CREATE-side `IF NOT EXISTS` would mask schema-state drift the CLI is supposed to surface.
- Migrations must be backwards-compatible with the previously deployed worker. Additive changes (new column, new table, new index) deploy ahead of the code that uses them. Destructive changes (drop column, drop table, narrow constraint) follow expand/contract across multiple deploys: first deploy code that stops using the old structure, then deploy the migration that removes it. A migration that breaks the running worker on apply is a bug. The migrate workflow runs in parallel with Render's auto-deploy; backwards-compatibility is what makes that race safe.
- **Never run `supabase db push --linked` (or any command that applies migrations to cloud Supabase) from a developer machine.** Migrations apply to cloud through the GitHub Actions Migrate workflow on merge to `main`, exclusively. Local cloud pushes desync the cloud's `supabase_migrations.schema_migrations` table from the migration history CI tracks, surfacing as recurring CI Migrate failures on subsequent merges. This is a precautionary rule pending B12 investigation; once the exact failure mode is characterized the rule may tighten or be replaced. Local development against a local Supabase instance (`supabase db reset`, `supabase start`) is unaffected — only the `--linked` cloud variant is forbidden.
- **New Supabase Edge Functions require an explicit deploy step in `.github/workflows/deploy-functions.yml` in the same PR that introduces the function.** Adding a function under `supabase/functions/<name>/` without a matching `supabase functions deploy <name>` invocation in the workflow leaves the function un-deployed in cloud, silently. Slice 7's `invite-user` shipped this way and the publication operator's admin invite flow was non-functional in production until the gap was caught manually. The `functions-deploy-coverage` job in `.github/workflows/ci.yml` enforces this at PR time: it fails the build if any `supabase/functions/<name>/` directory (leading-underscore shared dirs excepted) has no matching `supabase functions deploy <name>` line in the deploy workflow. Do not work around the job by editing it — add the deploy step.
- `auth.uid()` and `auth.jwt()` claims are the only sources of authorization identity. Do not read user identity from `raw_user_meta_data` — it is user-editable.
- ASR vendor calls, LLM calls, and embedding-model calls run only from `apps/worker`, `apps/worker-cron`, or `supabase/functions/`. The web app does not hold third-party model vendor API keys. If a request from the web needs ASR or LLM work, it inserts a row that the worker picks up. If a request from the web needs an embedding (Slice 6 search), it goes through the `supabase/functions/search` Edge Function, which holds the embedding key and returns search results — not the embedding itself — to the web layer.
- No background work in `apps/web`. Cloudflare Pages cannot run long-lived processes. Anything that takes more than the request lifecycle goes to the worker.
- `apps/worker-cron` must use the `playlistItems.list` + `videos.list` pattern for video discovery; `search.list` (100 quota units/call) is forbidden. The uploads playlist ID is `UU` + the rest of the channel ID, computed at the column level — no `channels.list` call needed at scan time.
- Cron scans honor the per-board `boards.ingest_since_days` horizon: any `playlistItems.list` result with `snippet.publishedAt < now() - boards.ingest_since_days` is skipped, and pagination short-circuits the moment a stale item appears (the playlist orders most-recent-first). Default horizon is 365 days; per-board override is data-only.
- Town Hall Streams discovery in `apps/worker-cron` (ADR 0026):
  - **Archive fetch:** one request per THS location per run (`town.php?id=<boards.ths_location_id>`), shared by every board on that location, never one per board.
  - **Probes:** the `stream.php` page, master playlist and chunklist are fetched only for rows that are new, match a board's `title_pattern` inside its `ingest_since_days` horizon, and are not dated in the future.
  - **Insert condition:** insert only when the master playlist returns 200 and the chunklist ends with `#EXT-X-ENDLIST`. A 404 is skipped and left for a later run.
  - **Validation:** every scraped value (ids, title, date, URLs, `#EXTINF` durations) is Zod-validated. A layout change must throw and insert nothing.
  - **Requests:** use a generic User-Agent with no project or personal identifiers.
- THS discovery and extraction never go through the residential proxy (`YT_DLP_PROXY_URL`). Full-video pulls at per-GB proxy rates are a cost-model change that needs Andy's approval. If THS blocks Render's IPs, stop and raise it.
- yt-dlp version is pinned in `apps/worker/Dockerfile` via build arg; bumps are intentional commits, not lockfile drift. ffmpeg is not pinned: it is Debian bookworm's package on the `node:24-bookworm-slim` tag, so a rebuild can pick up Debian point releases.
- All worker queue reads use `SELECT ... FOR UPDATE SKIP LOCKED` followed by an atomic `UPDATE meetings SET status = ...` on the locked row. Read-then-write without the lock is a bug.
- Do not commit `.env*` files except `.env.example`. Real secrets live in Cloudflare, Render, and Supabase dashboards.
- LLM outputs are untrusted input. Validate with Zod before writing to the database. Never `JSON.parse` an LLM response into a typed value without validation. Anthropic structured outputs guarantee schema conformance via constrained decoding but do not guarantee factual accuracy or enforce length/range bounds — Zod still runs on every parsed object and is the only place schema-extra constraints (`minLength`, `maxLength`, `minimum`, `maximum`) are enforced.
- Embedding-API responses are also untrusted input. Validate the response shape (array of arrays of numbers, expected length per vector) with Zod before persisting. Reject any embedding whose length does not match the configured dimensions for the model in use.
- Triggers on `auth.users` must wrap their entire function body in `BEGIN ... EXCEPTION WHEN OTHERS THEN RAISE WARNING 'function-name: failed, error: %', SQLERRM; RETURN NEW; END;`. A raised exception inside an `auth.users` trigger rolls back the auth subsystem's INSERT and blocks signup, surfacing as a misleading "Database error saving new user" response. Failure to perform the trigger's downstream side effect (e.g., membership resolution from a pending invitation) is recoverable — the user lands at no-membership state and an admin can resolve manually. Blocked signup is not recoverable. The `RAISE WARNING` is the observability surface: failures appear in Supabase Postgres logs without raising. Audits must verify trigger functions defined on `auth.users` include this wrapper.
- User-mutating admin operations that require service-role privileges (e.g. `auth.admin.inviteUserByEmail`, `auth.admin.createUser`, `auth.admin.deleteUser`) execute in a Supabase Edge Function, never in `apps/web` server actions or route handlers. The web layer forwards the user's JWT to the Edge Function; the Edge Function re-verifies the caller's authorization (admin role membership against the requested publication, etc.) before invoking the privileged call. It runs that check as the caller (anon key plus the forwarded JWT) with an explicit `user_id` filter on the caller's id; RLS is defense in depth. This preserves the cross-surface lock that `SUPABASE_SERVICE_ROLE_KEY` is never present in Cloudflare Pages env. The pattern matches the existing `asr-webhook` and `search` Edge Functions' surface placement. `invite-user` (Slice 7) and `cancel-invitation` (audit 2026-12-14 Q3) are the admin functions that follow it.
- Cost discipline: this project runs on a tight budget. Before adding a service, dependency, or paid tier, confirm the cost impact against the figures in `SPEC.md`. If it changes the cost model, update `SPEC.md` in the same PR.

---

## 7. Out of scope for v1 — refuse to build

If a request asks for any of the following, stop and confirm before proceeding. These are deferred to v2 by explicit decision:

- Multi-LLM consensus verification or claim grounding beyond inline transcript excerpts with source-video timestamp links.
- Email digest, alerting, or any push-notification surface.
- Public API or third-party integrations beyond YouTube and Town Hall Streams ingest.
- Video sources other than YouTube and Town Hall Streams (Vimeo, Granicus, CivicPlus, direct MP4). Town Hall Streams was approved 2026-12-01 (ADR 0026).
- Additional publications beyond the single tenant configured at launch. The schema is multi-tenant; the deployment is not.
- Full-text or semantic search backends other than what `SPEC.md` specifies for v1 (Postgres FTS + pgvector + SQL RRF per ADR 0021).
- Embedding models other than OpenAI `text-embedding-3-small` at v1 (ADR 0022). Switching to a different model is a SPEC + ADR change, not a code change.
- AssemblyAI premium add-ons: `auto_chapters`, `sentiment_analysis`, `content_safety`, `iab_categories`, `entity_detection`, vendor-side `summarization`. Segmentation and summarization run on our own LLM pipeline.
- Webhook receivers in `apps/web`. All vendor webhooks land at Supabase Edge Functions.
- Automatic retry of `failed` meetings. Manual reset only.
- Faceted filters with per-value counts on the search route, autocomplete, `ts_headline`-driven snippet highlighting, multi-page search pagination beyond a "show more" affordance. All deferred enhancements per ADR 0021's scope. Plain filters (town, board, date range, item type) shipped 2026-12-14 per ADR 0021's amendment.

Tenant-readiness in the schema does not mean tenant onboarding flows. The Slice 7 invitation form at `/{publication.slug}/admin/members` ships an admin surface for adding members to the configured single tenant; this is the minimum operational autonomy for the publication operator and is not the same as multi-tenant provisioning. Cancel invitation joined it as a ratified B4b expansion (audit 2026-12-14 Q3). Do not build admin tooling for a second tenant, and do not extend the admin surface beyond invite + pending list + cancel invitation without ratifying scope against the narrowed Backlog B4.

---

## 8. When in doubt

- If `SPEC.md` and this file conflict, `SPEC.md` wins for architecture, this file wins for conventions. Flag the conflict in the PR.
- If the KB-derived research in the Claude Project conflicts with `SPEC.md`, `SPEC.md` wins. The KB informed the spec; the spec is the lock.
- If you would need to write more than ~10 lines of "and then…" prose to explain a decision, it belongs in an ADR under `docs/adr/`, not inline.

## Pulling architectural context

For architecture, schema, or stage methodology, read `SPEC.md`. For locked
decisions and their alternatives, read the relevant ADR in `docs/adr/`.
Read these only when the current task requires them — do not pre-load.
