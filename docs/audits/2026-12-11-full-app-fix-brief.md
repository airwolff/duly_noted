# Fix Brief: full-app audit (v1 gate)

- **Source audit:** `docs/audits/2026-12-11-full-app.md`
- **Triage date:** 2026-12-12
- **Triaged by:** Andy, in Claude Code (not the Claude project). Explicit decisions on Q1, Q2, Q4 and
  F8; everything else is Claude's recommended defaults, which Andy approved ("go with those
  defaults").

## Outcome summary

- **Triaged:** all 34 findings, 15 questions, 1 reopen and 1 erratum.
- **Fix now:** 31 code/config items (work stream A) and one docs pass (work stream B).
- **Accepted as wont-fix:** Q7, Q9, Q11. These go to the registry through `promote-to-non-issue`.
- **Reopen NI-014:** trim the exports (A20).
- **Closed by evidence:** C19, the audit's dropped item about SECURITY DEFINER EXECUTE grants.
  Andy's read-only cloud query (2026-12-12) shows every worker and admin RPC with
  `{postgres=X, service_role=X}` only:
  - `handle_new_auth_user`: `supabase_auth_admin`
  - `resolve_pending_invitations`: `authenticated`

**Delivery:** in PRs grouped as below. **Merge migration PRs one at a time** (B12 / F4).

---

## Work stream A: code and config

### PR 1: auth hardening (F1, Q3, Q8)

#### A1: Close the open redirect (F1)

**File:** `apps/web/src/lib/redirect-to.ts`

**Decision:** Fix.

**CC instructions:**
- Resolve the value against a fixed dummy origin and accept it only if the origin is unchanged and
  the raw value has no backslash or control characters. Return `pathname + search + hash` of the
  parsed URL.
- Add tests for:
  - `/\evil.com`
  - `/%5Cevil.com` (decoded)
  - `/\t/evil.com`
  - `/\n/evil.com`
  - `//evil.com`
  - `https://evil.com`
  - `javascript:`
  - normal paths, including query strings and `/account/password?next=%2Fdemo`
- Every caller already routes through this function.

#### A18: Explicit caller predicate on admin checks (Q3)

**Files:** `supabase/functions/invite-user/index.ts:90-95`, `apps/web/src/app/[publication]/admin/members/page.tsx:19-24`, `apps/web/src/lib/viewer.ts:26-31`

**Decision:** Fix. Add `.eq('user_id', <caller id>)` to each membership admin check, keeping RLS as
defense in depth, as apps/web/CLAUDE.md §3 describes. In invite-user, read the caller id via
`userClient.auth.getUser()` first (it's already fetched later for `invited_by_user_id`; move it up).
Root CLAUDE.md:170 "service-role-scoped query" gets fixed in the docs pass (B).

#### A19: invite-form uses the shared browser client (Q8)

**File:** `apps/web/src/app/[publication]/admin/members/invite-form.tsx`

**Decision:** Fix. Use `getSupabaseBrowserClient()`, and read the URL for the fetch from the same
helper module (export the constant) instead of its own `process.env` reads.

### PR 2: CI and infra hygiene (F4, F12, F13, F14, F16, F-NIT-8, F-NIT-9)

#### A2: Concurrency groups (F4)

**Files:** `.github/workflows/migrate.yml`, `.github/workflows/deploy-functions.yml`

**Decision:** Fix.
- Add `concurrency: { group: supabase-<workflow>-main, cancel-in-progress: false }` to each, so
  runs queue instead of racing.
- If Migrate runs on every push to main, make deploy-functions wait for Migrate, using a
  `workflow_run` trigger on Migrate completing successfully on main. Otherwise put both in a shared
  group.
- Keep the `functions-deploy-coverage` check working; it greps the deploy workflow for deploy
  lines.

#### A13: Typecheck test files (F12)

**Decision:** Fix.
- Drop `"**/*.test.ts"` from the `exclude` in the worker, worker-cron, db and shared tsconfigs,
  keeping the build output clean. If tests can't be excluded from emit any other way, use a
  `tsconfig.build.json` for `build`.
- Fix the 8 errors (audit F12 lists them).

#### A14: Local function default privileges (F13)

**Files:** `supabase/roles.sql`, `.github/workflows/ci.yml`

**Decision:** Fix.
- Add a global `alter default privileges for role postgres revoke execute on functions from public;`
  with no `in schema`, so local matches cloud's postgres-only function default.
- Correct the comment.
- Extend the CI default-ACL check to functions (`defaclobjtype = 'f'`).

#### A15: render.yaml declares ANTHROPIC_API_KEY (F14)

**Decision:** Fix. Add `ANTHROPIC_API_KEY` with `sync: false` to the `duly-noted-worker` group, and
drop the "Slice 4 carryover" comment.

#### A16: Remove unused dependencies (F16)

**Decision:** Fix. Remove `@duly-noted/shared` from packages/db and `@supabase/ssr` from apps/web,
then run `pnpm install` to update the lockfile.

#### F-NIT-8 / F-NIT-9

**Decision:** Fix.
- Remove the unused `./browser`, `./server`, `./service` and `./types` subpath exports from
  packages/db.
- Bump `@types/node` to `^24`.

### PR 3: invitations (Q2, Q4)

#### A10: Invitations reflect real state; existing accounts aren't re-emailed (Q2, Q4)

**Decisions (Andy):**
- **Q4:** the pending list must show the real state of each invitation.
- **Q2:** don't send an invite to an email that already has an account; tell the admin clearly.

**CC instructions:**
1. **New migration: `handle_new_auth_user` stops setting `accepted_at`.** It still creates the
   membership, so access is ready at first sign-in.
   - `resolve_pending_invitations()` already inserts the membership with `on conflict do nothing`
     and sets `accepted_at` for the caller's open invitations, so `accepted_at` now means "signed
     in". Confirm it marks accepted even when the membership already exists.
   - `check_invite_conflicts` checks for an open invitation first, so re-inviting someone who hasn't
     signed in returns `invitation_pending` ("An open invitation already exists for that email").
   - Add a new result, `existing_account`, for an email with an `auth.users` row and no membership
     in this publication.
   - Keep the existing grants and the `auth.users` trigger EXCEPTION wrapper (root CLAUDE.md §6).
2. **`invite-user`:** on `existing_account`, insert the invitation and skip `inviteUserByEmail`.
   Return `{ ok: true, existing_account: true }`.
3. **`invite-form`:** on `existing_account`, show "This person already has an account. They'll have
   access the next time they sign in." Also show the function's `detail` on failure.
4. **Apply invitations at sign-in, not up to an hour later.** Call `resolve_pending_invitations`:
   - in `/auth/callback` after the code exchange
   - after `signInWithPassword` on `/login`
   - in `AuthHashHandler` after `setSession`

   Keep the middleware call as the backstop.
5. **Admin page:** label the list "Invited, not signed in yet".
6. **Tests:** extend `invitations.test.ts` for each new path:
   - the trigger leaves the invitation open
   - resolve marks it accepted
   - conflict ordering
   - `existing_account`
7. **Backwards compatibility:** the old invite-user treats any unknown result as "ok", which is
   today's behavior, so the migrate/deploy race is safe.

### PR 4: reader column grants and leftovers (F10, F17)

#### A11: Signed-in users get the same column scope as anon (F10)

**Decision:** Fix.
- First list every column `apps/web` selects from meetings, boards, towns, publications and
  segments, including the admin pages and the root page.
- New migration: revoke table-wide SELECT on `meetings` and `boards` from `authenticated`. Grant
  column-scoped SELECT matching anon's (20260808214500), plus anything the web app needs that anon
  lacks. Check towns and publications the same way.
- Extend `tenant-isolation.test.ts` so the hidden-column checks also run for a signed-in non-member
  and a member.
- Additive for the worker (service_role is unaffected).

#### A17: Drop the leftover anon access to `_scaffold_health` (F17)

**Decision:** Fix. In the same migration: `drop policy if exists "anon can read scaffold health"`
and `revoke select … from anon, authenticated`. The worker reads it as service_role.

### PR 5: worker pipeline (F3, F6, Q1, Q5, F-NIT-1, F-NIT-2, F-NIT-3)

#### A4: Reap stuck meetings (F3)

**Decision:** Fix.
- **Migration:** add a service-role-only SECURITY DEFINER
  `reap_stale_meetings(p_inflight_minutes int, p_transcribing_hours int) returns int`. It marks
  `failed` (with `last_error = 'stale: worker interrupted in <status>'` and `failed_at`) any meeting
  stuck past the window:
  - in `extracting`, `chaptering`, `summarizing_inflight` or `embedding_inflight` for more than
    `p_inflight_minutes` (default 60), going by `updated_at`
  - in `transcribing` for more than `p_transcribing_hours` (default 12)

  Revoke from public, anon and authenticated; grant to service_role. Confirm `updated_at` is bumped
  on every status change.
- **Worker:** call it at boot and every N ticks (about every 15 minutes). Log the count.
- **render.yaml:** set `maxShutdownDelaySeconds` to Render's maximum for the worker.
- Failed rows stay manual-reset (CLAUDE.md §7). The orphaned 74f94b16 row will become `failed`;
  report that to Andy.

#### A7: Honor retry-after (F6)

**File:** `apps/worker/src/pipeline/anthropic.ts`

**Decision:** Fix. In `withRetry`, read `retry-after-ms`, then `retry-after` (seconds or
HTTP-date), from the caught `APIError` headers. Prefer it over `RETRY_DELAYS_MS`, capped at a sane
maximum. Add tests.

#### A8: Adaptive thinking on (Q1)

**Decision (Andy):** Turn it on.
- Add `thinking: { type: 'adaptive' }` to the Opus 4.7 calls in `anthropic.ts`.
- Raise `max_tokens` so thinking has room (step 2: 256, step 3: 1024, summary: 2048 today). Check
  the claude-api skill for current guidance on adaptive thinking with structured outputs and
  `max_tokens`.
- Text extraction must take the final text block, skipping thinking blocks.
- Update the SPEC cost note in pass B.

#### A9: Capture stop reasons (Q5)

**Decision:** Fix.
- If `stop_reason` is `refusal` or `max_tokens`, throw an error naming the stop reason (and
  `stop_details` when present) before `JSON.parse`, so `last_error` records it.
- Add tests.

#### F-NIT-1, F-NIT-2, F-NIT-3

**Decision:** Fix.
- Fix the `summarize.ts` header comment.
- Move the `claimSegmentsSchema.parse` inside the try/abandon block in `embedding/run.ts`.
- Remove `minLength`/`maxLength` from `step3JsonSchema`. Zod keeps them.

### PR 6: Edge Functions under CI (F5, F15, F-NIT-4, F-NIT-7)

#### A5: deno check, lint and tests for supabase/functions (F5)

**Decision:** Fix.
- Add a CI job: set up Deno, then run `deno check`, `deno lint` and `deno test` for each function.
- Restructure each function so its handler is exported with injected dependencies (Supabase
  clients, fetch, env), with the `Deno.serve` entry kept thin.
- **Minimum tests:**
  - **asr-webhook:** rejects a missing or wrong auth header before any side effect; idempotent
    `transcribing` update; failure marking.
  - **invite-user:** forbidden for non-admins; each conflict branch; revoke on vendor failure.
  - **search:** request validation.
- Keep the deploy-workflow coverage check passing.

#### A6: asr-webhook and invite-user use the shared pattern (F15)

**Decision:** Fix.
- asr-webhook imports `assemblyAIWebhookPayloadSchema` / `assemblyAITranscriptSchema` from
  `packages/shared/src/asr.ts` by relative `.ts` path. Make asr.ts Deno-compatible per CLAUDE.md §1.
- Add a `deno.json` mapping `zod` to `npm:zod@3.25.76` for asr-webhook and invite-user.
- Remove the TODO.
- Deploy both with `--use-api`.

#### F-NIT-4, F-NIT-7

**Decision:** Fix the search comments: "runs as the caller's role (anon or authenticated)", and name
the server-side `functions.invoke` caller and why there's no CORS.

### PR 7: THS and exports (F11, Q12, NI-014, F-NIT-5)

#### A12: Validate the THS chunklist URL (F11)

**Decision:** Fix. Run the URL that `parseMasterPlaylist` returns through a Zod schema that requires
https, the THS CDN host, and an `.m3u8` path, matching `thsHlsUrlSchema`. A mismatch throws and
nothing is inserted. Add tests.

#### A20: Trim unused exports (Q12 + NI-014 reopen)

**Decision:** Fix.
- Stop exporting `THS_ORIGIN` and `THS_FETCH_TIMEOUT_MS` from the THS barrel, and `MeetingSource`
  from the db barrel.
- Stop exporting `MARKER_TYPES`, `lookupTToken`, `TTokenInput` and `Step1Output`/`Step2Output`/
  `Step3Output` from the segmentation barrel, keeping them module-internal where they're used.
- NI-014 then needs a manual status edit to Resolved; the registry is edited only by Bash with
  Andy's OK.

#### F-NIT-5

**Decision:** Fix. Update the `packages/db/src/types.ts` header to what the file is: hand-maintained
and covering the current schema. Adding `Relationships` is optional; skip it unless it's cheap.

#### Q15: YouTube error 153 label

**Decision:** Fix. Relabel 153 in `youtube-error.ts` as a player configuration error. SPEC is
updated in B.

### PR 8: search "no results" (F2)

#### A3: Distance cut-off on the semantic arm (F2)

**Decision:** Fix.
- **Migration:** add a distance threshold to `search_segments`' semantic CTE, either
  `and s.embedding <=> query_embedding < <threshold>` or a parameter with a default. Keep the
  signature backwards compatible (a defaulted parameter, or a constant).
- **Choose the threshold from real data:** compare distances for a few on-topic queries ("budget",
  "road", "school") against nonsense ("zzqxvplm") on the production corpus.
  - **Ask Andy before reading cloud data or spending OpenAI calls.** Running the SQL in the
    dashboard editor is the preferred route.
- **Tests:** a nonsense query returns 0 rows, and the existing results still appear.
- Update SPEC Stage 9 in B.

---

## Work stream B: one docs pass (after the code PRs, so it describes the final state)

- **F7:** rewrite SPEC Stage 8/9 auth posture: middleware gates admin routes only, anon and
  signed-in non-members read public_read, search for anon. Fix every `apps/web/middleware.ts` path
  (SPEC 714/852/953, ADR 0023:216 by amendment note).
- **F8:** Supabase **Free** plan (Andy: "stay on Free as long as possible").
  - Update SPEC.md:8, the :112 cost table and total, and :122 (inactivity pause is a Free-plan
    behavior: note that the running worker keeps the project active), plus root CLAUDE.md:59.
  - Record the Free-plan constraints: 50 MB upload cap, 1-week inactivity pause, no Pro daily
    backups, no leaked-password protection.
- **F9:** delete "Search UI. Slice 6." from apps/web/CLAUDE.md §7, and fix the ADR 0020 transition
  text at SPEC.md:976/1042.
- **F18–F25:**
  - SPEC.md:314 coercion behavior, plus the Stage 4 length retry
  - the :76-86 matrix gets `YT_DLP_PROXY_URL`
  - :1009 constant locations
  - :221 and ADR 0019 amendment note (session pinning, Deno reason)
  - Stage 3 discovered-row refresh
  - :874 client fetch
  - :856 embedding grant
  - :29/:167 surfaces
- **F-NIT-6:** root CLAUDE.md §1 layout: what packages/db holds; add `scripts/`, `docs/qa/`,
  `render.yaml`, `supabase/roles.sql`.
- **Q6:** apps/web/CLAUDE.md §2/§3: list `/auth/signout`, `/account/password` (self-gated) and the
  new resolve-at-sign-in behavior from A10.
- **Q10:** soften "pinned base image" in CLAUDE.md:164, SPEC.md:183 and ADR 0011 to say what's true:
  ffmpeg comes from Debian bookworm's package on the `node:24-bookworm-slim` tag, and rebuilds can
  pick up point releases.
- **Q13:** CLAUDE.md §4: component files are kebab-case `.tsx`, exports are PascalCase.
- **Q14:** CLAUDE.md §4: the `@/` alias applies inside apps/web; packages and Node apps use relative
  imports (with `.ts` extensions where §1 requires them).
- **Root CLAUDE.md:170:** the Edge Function re-verifies admin role with the caller's JWT under RLS,
  plus the explicit `user_id` filter (A18).
- **SPEC updates for A3, A4, A8 and A10** (threshold, reaper, adaptive thinking cost, invitation
  states), and SPEC.md:945 for Q15.

---

## Accepted as wont-fix (promote with `promote-to-non-issue`)

- **Q7: first-party Edge Function responses aren't Zod-validated in apps/web**
  (`search/page.tsx:38-45`, `invite-form.tsx:86`).
  - **Reasoning:** these are our own functions, which validate their inputs and build their outputs
    from typed DB rows. A malformed response causes a render error, not a data write.
  - **Revisit when:** a third-party or untrusted function is called from apps/web, or a function's
    response feeds a write.
- **Q9: cloud default TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on public tables for anon and
  authenticated.**
  - **Reasoning:** this is the Supabase platform default. PostgREST and pg_graphql can't issue those
    statements, the API roles lack CREATE, and no invoker RPC runs dynamic SQL.
  - **Revisit when:** an anon- or authenticated-callable function executes dynamic SQL, or the API
    roles gain direct database login.
- **Q11: `YT_DLP_PATH` / `FFMPEG_PATH` read outside the Zod env schema** (`extract.ts:8-9`).
  - **Reasoning:** these are optional local-dev overrides with safe defaults; production never sets
    them.
  - **Revisit when:** production sets either, or they gain non-path semantics.

## Erratum (recorded, no action)

NI-001 cites `apps/web/src/app/login/page.tsx:7-8` and `apps/web/middleware.ts`. The pattern now
lives in:
- `apps/web/src/lib/supabase-browser.ts:5-6`
- `invite-form.tsx:11-12` (A19 removes this occurrence)

The middleware is `apps/web/src/middleware.ts`. The decision stands.

## Follow-ups (not audit findings)

**Supabase-managed `rls_auto_enable`.** The 2026-12-12 read showed this function, which is not in
our migrations, with EXECUTE granted to PUBLIC, anon and authenticated. It is most likely the
platform's auto-enable-RLS event-trigger function, which can't be called directly. Confirm with a
read-only query and record the answer in the next handoff:

```sql
select proname, prorettype::regtype, prosecdef from pg_proc where proname = 'rls_auto_enable';
```

An `event_trigger` return type settles it.
