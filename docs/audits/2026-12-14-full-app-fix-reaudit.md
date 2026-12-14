---
date: 2026-12-14
scope: Re-audit of the 2026-12-11 full-app audit fixes (PRs #48–#58). Checks each fix-brief item against the code at HEAD and looks for regressions the fixes introduced
commit_range: 52f3a65..40b7b51
head_sha: 40b7b51dcb6f38395a265222063b47173aaa456a
prior_audit: 2026-12-11-full-app.md
known_non_issues_consulted: true
audit_method: parallel-subagents-with-verification (P1 split into P1a fix-brief landing check and P1b docs pass + SPEC compliance; verification batched by area, four verifiers; F1 also reproduced directly by the orchestrator)
passes_run: P1a, P1b, P2, P3, P4, P5, P6
findings_count: 4
questions_count: 6
findings_dropped_by_verification: 4
findings_filtered_by_known_non_issues: 0
---

# Audit: full-app fix re-audit

This audit checks the fixes for `docs/audits/2026-12-11-full-app.md` against its fix brief
(`docs/audits/2026-12-11-full-app-fix-brief.md`). The range covers 11 commits and 88 files (+3123 / −692).

Seven review passes produced 20 raw items. After merging duplicates, 15 candidates remained, and each
went to a verifier whose job was to disprove it.

**Model:** Opus 5.5 throughout.

**Overall:** The brief's work stream A has 29 items. Its own summary says 31, but only 29 are listed.
- **24 landed.** That includes A8, whose text-block wording differs from the brief in a way the
  verifier showed doesn't matter.
- **A1** is partial, and the gap is a security regression (F1).
- **A13** and **A2** are partial.
- **A14** and **F-NIT-8** deviate from the brief with recorded reasons.

Work stream B (the docs pass) landed. It left three small doc contradictions, two of which it
introduced. Every accepted wont-fix (Q7, Q9, Q11) is registered as NI-020 to NI-022.

## Mechanical pass results

| Check | Result |
| --- | --- |
| `pnpm -r typecheck` | pass. Test files are now included (A13) |
| `pnpm -r lint` | pass |
| `pnpm format:check` | pass |
| `pnpm -r test` | pass: web 112, worker 74 (+2 skipped), worker-cron 71, shared 97, db 7 (+46 skipped locally; they run in CI `db-tests`) |
| `pnpm functions:check` | pass: asr-webhook 9, invite-user 10, search 11 Deno tests |
| CI / Migrate / Deploy Edge Functions on main | green for every push 8a8ccbe..40b7b51 |
| Diff | 88 files, +3123 / −692. 24 files added, 11 of them tests (plus the `_test` fake) |
| TODO/FIXME/XXX | none added. The asr-webhook TODO is removed (A6) |
| `console.*` outside `apps/worker*` | Edge Function structured logs (expected). Three new `console.warn` calls on `resolve_pending_invitations` failure in `auth/callback/route.ts`, `login/page.tsx` and `auth-hash-handler.tsx` (intended, A10 step 4) |
| Hardcoded URLs (non-test) | vendor endpoints, the THS origin and the `redirect.invalid` sentinel only |
| Secret-shaped strings | none. Only `test-*-key` fixtures in Deno tests |
| Files > 500 LOC / grew > 200 LOC | none in code. The fix brief itself is +376 |

## Fix-brief landing

### Work stream A

| Item | Status |
| --- | --- |
| A1 open redirect | **Partial.** Backslash and control-character variants are closed and tested. Returning the parsed pathname lets dot segments through, a new bypass (F1) |
| A18 explicit caller predicate | Landed |
| A19 invite-form shared client | Landed |
| A2 concurrency groups | **Partial.** Groups, `workflow_run` after Migrate, `head_sha` checkout and the coverage grep are fine. The new `workflow_dispatch` has no main-only guard (Q2) |
| A13 typecheck tests | **Partial.** Tests typecheck and `build` uses `tsconfig.build.json`, but `prepare` still emits tests into dist (F-NIT-1) |
| A14 function default privileges | **Deviated, with a recorded reason.** No global revoke and no `defaclobjtype='f'` check. Replaced by a CI `has_function_privilege` check on SECURITY DEFINER functions (Q1) |
| A15 render.yaml `ANTHROPIC_API_KEY` | Landed |
| A16 unused deps | Landed |
| F-NIT-8 db subpath exports | **Deviated, with a recorded reason.** `./browser`, `./server` and `./service` removed. `./types` kept, because apps/web's declaration emit needs it (TS2742; 5667c3f message) |
| F-NIT-9 `@types/node` ^24 | Landed |
| A10 invitations (steps 1–7) | Landed. Trigger wrapper kept, grants preserved, conflict ordering correct, `existing_account` end to end, resolve at callback, password login and hash handler, list relabelled, DB and Deno tests. Its edges are in Q3 and Q4 |
| A11 authenticated column grants | Landed. Every column apps/web selects or embeds, and every column an RLS predicate reads, is granted |
| A17 `_scaffold_health` | Landed |
| A4 reaper | Landed. `meetings_set_updated_at` bumps `updated_at` on every update, `failed_at` is set, service_role only, runs at boot and every 15 min, `maxShutdownDelaySeconds: 300` |
| A7 retry-after | Landed. `retry-after-ms`, then seconds or HTTP-date, capped at 60 s, with tests |
| A8 adaptive thinking | Landed. `max_tokens` raised; extraction takes the text block (see dropped V-N) |
| A9 stop reasons | Landed. `refusal` and `max_tokens` throw before `JSON.parse`; `stop_details` included |
| F-NIT-1, F-NIT-2, F-NIT-3 | Landed |
| A5 Edge Functions under CI | Landed |
| A6 shared ASR schemas | Landed |
| F-NIT-4, F-NIT-7 | Landed |
| A12 THS chunklist URL | Landed. Doc wording question in Q6 |
| A20 trim exports | Landed. NI-014 marked resolved (#55) |
| F-NIT-5 types.ts header | Landed |
| Q15 error 153 label | Landed |
| A3 distance cut-off | Landed. `< 0.75` on the semantic CTE only; signature and grants unchanged; tests |

### Work stream B (#57)

**Landed.** F7, F8, F9, F18–F25, F-NIT-6, Q6, Q10, Q13, Q14, the root CLAUDE.md admin-check wording
and the SPEC updates for A3, A4, A8, A10 and Q15 are all present and match the code. The exceptions:
- F-NIT-2 and F-NIT-3 below.
- Q5: a wording slip in Q10's SPEC line.

### Wont-fixes and follow-ups

- **Wont-fixes:** Q7, Q9 and Q11 are registered as NI-020, NI-021 and NI-022 (#58).
- **`rls_auto_enable` follow-up:** not a code item, and not checked here.

## Findings

### F1 · MEDIUM · P1a · `apps/web/src/lib/redirect-to.ts:26-35`

**Finding:** The A1 fix reopens the open redirect through dot segments. The `//` check runs on the
raw value, but the function returns the URL parser's normalized pathname. So `/..//evil.com` becomes
`//evil.com`, which every sink resolves off-origin.

**Evidence:**
- **The code:**
  - `:26` `if (!value.startsWith('/') || value.startsWith('//')) return '/';`
  - `:30` `url = new URL(value, BASE)`
  - `:34` `if (url.origin !== BASE) return '/';`
  - `:35` `` return `${url.pathname}${url.search}${url.hash}` ``

  `new URL('/..//evil.com', 'https://redirect.invalid')` keeps the sentinel origin and has pathname
  `//evil.com`, so both checks pass.
- **Reproduced at HEAD** (Node 24, the repo's own function):
  - `sanitizeRedirectTo('/..//evil.com')` → `//evil.com` → `new URL(out, 'https://app.example/auth/callback')` = `https://evil.com/`
  - `/.//evil.com`, `/a/..//evil.com` and `/%2e%2e//evil.com` give the same result.
- **Sinks:**
  - `login/page.tsx:36` `window.location.assign(redirectTo)` after password sign-in. Exploitable
    with `/login?redirectTo=%2F..%2F%2Fevil.com`.
  - `auth/callback/route.ts:31` `NextResponse.redirect(new URL(redirectTo, request.url))`
  - `account/password/password-form.tsx:41,91` `<Link href={next}>`
- **This is a regression of the fix, not a leftover.** Before the fix (52f3a65), the function
  returned the raw value, and `/..//evil.com` resolved same-origin to `https://host//evil.com`.
- **Test gap:** `redirect-to.test.ts` has no dot-segment case.

**Verification:** Reproduced directly by the orchestrator as well as P1a. Severity matches the
original F1: phishing only, with no tokens in the URL.

**Confidence:** 98

### F-NIT-1 · NIT · P4+P6+P1a · `packages/db/package.json:24`, `packages/shared/package.json:16`

**Finding:** The A13 change moved `build` to `tsconfig.build.json`, but `"prepare": "tsc"` still uses
`tsconfig.json`, which no longer excludes tests. So every `pnpm install` that runs lifecycle scripts
emits `*.test.js` into `packages/db/dist` and `packages/shared/dist`.

**Evidence:**
- Local dist holds 20 `*.test.js` files, dated 2026-12-12 08:35, during #49's development.
- **Cron:** `render.yaml:30` runs a plain `pnpm install` and then `pnpm -F worker-cron build`, which
  doesn't rebuild the packages, so the deployed cron artifact carries them.
- **Worker:** the image is clean (`Dockerfile` `--ignore-scripts`, then `build`).
- The 5667c3f message says "dist is unchanged". That holds for `build` only.

**Verification:** Confirmed. Harmless at runtime: the files aren't in any `exports`, nothing imports
them, and vitest excludes `**/dist/**`. The fix is one line per package:
`"prepare": "tsc -p tsconfig.build.json"`.

**Confidence:** 85

### F-NIT-2 · NIT · P1b · `SPEC.md:1054` vs `SPEC.md:1027`

**Finding:** SPEC Stage 9 now gives two different empty-state strings.
- **Failure modes (`:1054`):** "No segments matched. Try different keywords."
- **Page composition (`:1027`, edited in #57):** "No agenda items matched. Try different words.",
  which matches `apps/web/src/app/[publication]/search/page.tsx:76`.

**Verification:** Confirmed. The `:1054` line was already stale (since #22), but #57 wrote the
current copy into `:1027` and missed the duplicate 27 lines below. That turned a stale line into an
internal contradiction. Cosmetic.

**Confidence:** 85

### F-NIT-3 · NIT · P1b+P6 · `docs/adr/0019-yt-dlp-residential-proxy.md:72`

**Finding:** The F21 amendment says the worker retries "a blocked attempt up to 3 times". The code
makes 3 attempts in total, so at most 2 retries.

**Evidence:**
- `apps/worker/src/pipeline/extract.ts:89` `EXTRACT_ATTEMPTS = 3`
- `:193-195` `attempts = proxyUrl ? EXTRACT_ATTEMPTS : 1; for (attempt = 1; attempt <= attempts; …)`
- SPEC.md:238 gets it right ("up to 3 attempts").

**Verification:** Confirmed. Wording only.

**Confidence:** 82

## Questions for human

### Q1 · Ratify A14's deviation, or apply the brief as written?

**Evidence:**
- **The brief:** a global `alter default privileges for role postgres revoke execute on functions from
  public` (no `in schema`), plus a `defaclobjtype = 'f'` CI check.
- **What landed in #49:**
  - `supabase/roles.sql:13-21` was rewritten. It now says cloud's global default was never read and is
    assumed to keep PUBLIC EXECUTE, so each migration must revoke from public itself.
  - A new CI step, `has_function_privilege`, fails if anon or authenticated can execute any SECURITY
    DEFINER function. `resolve_pending_invitations` is allowlisted for authenticated.
  - `ci.yml:88` still checks `defaclobjtype = 'r'` only.

**Assessment:** The verifier judged the deviation sound, arguably better than the brief. If cloud does
grant PUBLIC EXECUTE globally, a local global revoke would make local stricter than cloud, which hides
exactly the forgotten-revoke risk F13 named. The new check tests the real exposure. It covers SECURITY
DEFINER only; invoker functions run under the caller's RLS.

**Why human:** The brief said otherwise. A one-time read-only query would settle the assumption:
`select defaclrole::regrole, defaclacl from pg_default_acl where defaclnamespace = 0 and defaclobjtype = 'f';`

**Verification confidence:** 30 (verifier routed it here as a decision, not a defect)

### Q2 · Guard the new `workflow_dispatch` on Deploy Edge Functions to main?

**Evidence:**
- `.github/workflows/deploy-functions.yml:12` adds `workflow_dispatch:`.
- `:20` lets any dispatch through.
- Checkout falls back to `github.sha`, so a dispatch from a non-main branch would deploy that
  branch's functions to production and skip the Migrate-first ordering.
- The comment at `:6` says "redeploys main by hand", and the 5667c3f message lists it under F4.

**Assessment:** It takes a deliberate branch pick by someone with write access on a single-maintainer
repo, so it's a footgun, not a privilege boundary. `if: github.ref == 'refs/heads/main'` on the
dispatch path would make the code match the comment.

**Why human:** Whether the guard is worth adding.

**Verification confidence:** 30 (routed here as a decision)

### Q3 · Should "Invited, not signed in yet" include expired invitations, and do legacy rows need a backfill?

**Evidence:**
- **The filter:** `apps/web/src/app/[publication]/admin/members/page.tsx:40` still has
  `.gt('expires_at', nowIso)`.
- **What an expired row means now:** after A10, `handle_new_auth_user` creates the membership at
  invite time and `accepted_at` means "signed in". So an expired, unaccepted row is a member who
  hasn't signed in. They still can, through "Email me a sign-in link" (`shouldCreateUser: false`).
  `resolve_pending_invitations` marks such rows accepted even after expiry
  (`invitations.test.ts:134`).
- **The empty state:** after 7 days the row drops off the list, and the empty state at `:76`
  ("Everyone invited has signed in.") can be false.
- **Documented, but incomplete:** SPEC.md:898 documents the `expires_at > now()` filter, and SPEC.md:683
  defines "open" as unexpired. But SPEC.md:889 doesn't mention expiry.
- **Related (P5):** `20261212120000` doesn't backfill. Invitations that the old trigger stamped
  `accepted_at` at account creation, for invitees who never signed in, stay hidden. That affects only
  rows created in the 7 days before 2026-12-12, so they all expire by about 2026-12-19. A read-only
  check:
  `select i.email, i.created_at from public.invitations i join auth.users u on lower(u.email) = i.email where i.accepted_at is not null and u.last_sign_in_at is null and i.revoked_at is null;`
  Zero rows closes that half.

**Why human:** The brief's Q4 decision was "the pending list must show the real state of each
invitation". Whether expired-but-member rows count is a product call, and so is the backfill.

**Verification confidence:** 60 (list), 35 (backfill)

### Q4 · Reword SPEC.md:889 on re-inviting after expiry?

**Evidence:**
- SPEC.md:889: "An expired one that was never accepted is revoked when the admin invites again."
- **The common case (a new email):** the membership exists from invite time, so after expiry
  `check_invite_conflicts` returns `already_member`. `invite-user/handler.ts:102-107` then returns 409
  before the stale-invitation revoke at `:113-127`.
- **When the revoke is reached:**
  - `existing_account` invites that expired before sign-in
  - the `ok` path: deleted account, swallowed trigger failure, or bootstrap invitations
  - a removed membership

  The code is fine, and the person already has access.

**Why human:** Doc wording only. Suggested wording: "An expired one that never produced a membership
is revoked when the admin invites again; if the trigger already gave the person access, a re-invite
returns 409 `already_member`."

**Verification confidence:** 60

### Q5 · Fix SPEC.md:197 "Only yt-dlp is pinned"?

**Evidence:**
- **Added for Q10 in #57.** `apps/worker/Dockerfile:18` `ARG DENO_VERSION=2.9.5` pins Deno too.
- **ADR 0011's amendment** from the same PR says "Only yt-dlp (and Deno, ADR 0019) are pinned by
  build arg".
- **SPEC's container list** (`:193-197`) doesn't mention Deno at all. That gap predates #57.

**Why human:** It's a trivial wording fix, routed here only because the verifier scored it 78.

**Verification confidence:** 78

### Q6 · Add "shape" to the chunklist URL wording?

**Evidence:**
- **The wording:**
  - SPEC.md:257 says the check covers "the master's VOD path".
  - `packages/shared/src/ths/urls.ts:41-42` says "the same CDN host and VOD path".
  - `playlist.ts:21-22` says "an .m3u8 under the master's VOD path".
- **The code:** `thsChunklistUrlSchema` checks the general THS VOD path shape and never compares the
  chunklist URL to the master URL.
- **This matches the brief:** the code delivers what A12 asked for ("https, the THS CDN host, and an
  .m3u8 path, matching thsHlsUrlSchema"), and the dae2cad message says "the master's VOD path
  shape". The host is still pinned, so there's no security impact.

**Why human:** "The master's VOD path" can be read either way. Decide whether to add "shape", or to
add a same-path check.

**Verification confidence:** 55

## Reopen candidates

None. NI-014 was resolved by #54/#55 as the brief directed. Nothing in this range touches the scope
of the other entries (NI-001 to NI-022) in a way that fires a revisit trigger.

## What NOT to fix (this audit)

### Intentional, with a recorded reason

**F-NIT-8: `./types` kept in packages/db exports.**
- The 5667c3f message: "apps/web's declaration emit needs it to name the client types, TS2742".

**Exported tuning constants in `apps/worker/src/pipeline/reap.ts:8-9` (V-L, P4).**
- No outside consumers, but this is the established apps/worker pattern:
  - `extract.ts` `AUDIO_FORMAT`, `HLS_EXTRACT_TIMEOUT_MS` and `EXTRACT_ATTEMPTS` are exported the same
    way.
  - A20 targeted named barrel exports, not file-local constants.

**ADR 0024:82-85 still says "Supabase Pro" (V-K, P1b).**
- An ADR consequence is dated decision-time context.
- F8's scope named SPEC and CLAUDE.md only. ADR 0001:48 is the same kind of text.
- The point still holds on Free.

### Dropped because the finding was wrong

**V-M: reaper vs. an in-flight extraction on a second instance leaves a silent no-op (`run.ts:104-114`).**
- It needs a Render deploy overlap (at most 300 s) during an extraction more than 55 minutes in.
- Realistic extraction takes minutes (a 4-hour THS meeting takes about 12 minutes), and a THS run at
  its 60-minute timeout fails anyway.
- A worker never reaps its own row: the reap runs before the pipeline step in the same sequential
  tick.
- The outcome would be benign: the row is correctly `failed`.

**V-N: A8 text extraction uses `find` (first text block), not "the final text block".**
- The request has no tools, and interleaved text needs tool use.
- With structured outputs the response carries exactly one text block after the thinking blocks, so
  first and final are the same block.

### Seen and suppressed by the registry

None. Several passes checked NI-003, NI-014, NI-016, NI-018/019 and NI-020 to NI-022 and found the
range consistent with them.

## Suggested fix order

1. **F1:** a security regression on the live sign-in path. Reject the value if the normalized
   `url.pathname` starts with `//`, or return the raw value once the origin check passes. Add
   dot-segment tests (`/..//evil.com`, `/.//evil.com`, `/a/..//evil.com`, `/%2e%2e//evil.com`).
2. **F-NIT-1:** a one-line `prepare` change per package.
3. **Doc batch:** F-NIT-2, F-NIT-3, plus whatever Q4, Q5 and Q6 become.
4. **Decisions:** Q1 (ratify A14, optionally after the read-only query), Q2, and Q3 (product call,
   plus the read-only backfill check).

## Summary

| Category | Count |
| --- | --- |
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 1 (F1, a regression introduced by the A1 fix) |
| LOW | 0 |
| NIT | 3 (F-NIT-1 – F-NIT-3) |
| Questions | 6 (Q1–Q6; Q3 merges two candidates) |
| Reopen candidates | 0 |
| Dropped by verification | 4 (V-L and V-K intentional; V-M and V-N wrong) |
| Suppressed by registry | 0 |
| Fix-brief items | 29 A-items: 24 landed (A8 with a harmless wording difference), 3 partial (A1, A2, A13), 2 deviated with a recorded reason (A14, F-NIT-8). Work stream B landed |
