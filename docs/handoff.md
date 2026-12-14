# Handoff — `main` — 2026-12-14

Read `CLAUDE.md` and `SPEC.md` first, then this file. `docs/sprint.md` is the v1 plan. Every item
in it is done except its "Costed, undecided" list. The audit trail for the v1 gate is in
`docs/audits/` (2026-12-11 and both 2026-12-14 files).

---

## ▶ Resume here

**The v1 gate audit is closed.** Here's the chain:

1. The full-app audit (2026-12-11) was triaged and fixed in #48–#58.
2. A re-audit of those fixes was fixed in #59–#61.
3. A second re-audit was fixed in #62–#63. Every fix brief has landed; nothing is open in
   `docs/audits/`.

`main` is at `53ec9a7`. CI, Migrate and Deploy Edge Functions are green on it. There are no open PRs
and the tree is clean.

**The pipeline is idle on purpose:**

- **Worker:** running (Andy resumed it 2026-12-10), with nothing `pending` to claim.
- **Cron:** suspended (THS paused until a buyer is interested), so nothing new is discovered.
- **Last activity:** the newest meeting row is from 2026-10-31.

**The next real step is Andy's call, and it costs money:** process one meeting.

- It would measure the real Anthropic cost of adaptive thinking (#52), which is still unmeasured.
- It would also check that #27 fixed the oversized-upload failure.
- The candidate is `17ca2eb0-174a-4b02-9483-8875f7f6be59` (sprint item 3). It costs about $1.70
  plus adaptive thinking's estimated $0.50–2 (see Next steps).

## What happened this session (2026-12-14)

- **First re-audit fixes, merged and deployed:**
  - #59: re-audit and fix brief.
  - #60: dot-segment open redirect; tests kept out of `dist`; manual deploys only from `main`.
  - #61: Cancel invitation.
- **Andy tested Cancel live:** he cancelled the legacy May invite on `/demo/admin/members`. The row
  disappeared and the never-used account was deleted.
- **Second re-audit** (`docs/audits/2026-12-14-full-app-fix-reaudit-fix-reaudit.md`, #62): one NIT
  and one question.
- **Q1, decided by Claude** (Andy: "your call, let's make it make more sense"): **an invitation
  gives access until an admin cancels it.** #63 implemented it with migration
  `20261214180000_invitation_access_until_cancelled.sql`:
  - `resolve_pending_invitations()` no longer checks `expires_at`.
  - `cancel_invitation()` refuses only when access is in use.
  - The members page dropped its "Link expires" column.

  The reasoning and the rejected alternatives are in
  `docs/audits/2026-12-14-full-app-fix-reaudit-fix-reaudit-fix-brief.md`, and ADR 0023 has a new
  amendment.

- **Follow-ups from the 2026-12-11 audit, checked by Andy's read-only SQL:**
  - **Meeting `74f94b16`:** reaped (below).
  - **`rls_auto_enable`:** returns `event_trigger`, with `prosecdef = true`. Postgres won't let
    anyone call an event-trigger function directly, so anon/authenticated EXECUTE on it is moot.
    Closed.
  - **Cloud `pg_default_acl` for functions:** no global entry. So new functions get built-in
    PUBLIC EXECUTE, and every SECURITY DEFINER migration must revoke it, as the A14 approach
    assumes. CI's `has_function_privilege` check backs that up.
  - **Adaptive-thinking cost:** `meetings where summary_generated_at > '2026-12-12'` returned no
    rows, so it can't be measured yet.

## What's verified vs assumed

**Verified (observed):**

- **`main` at `53ec9a7`:** CI (including `db-tests`, where `invitations.test.ts` ran 17 tests,
  among them the two new ones), Migrate and Deploy Edge Functions all succeeded.
- **Local gate on the #63 branch:** typecheck, lint, format:check, all tests and
  `functions:check` passed.
- **Cloud, read via PostgREST with the service role on 2026-12-14:** everything in Live state
  below.
- **Cancel works end to end in production** (Andy, on #61).

**Assumed, not checked:**

- **That `20261214180000` changed the function bodies in cloud.** Migrate is green, but nobody has
  read the functions back. To check, Andy can run this in the SQL Editor; it should return `false`:
  `select pg_get_functiondef('public.resolve_pending_invitations'::regproc) like '%expires_at%';`
- **That the members page in production has lost the Link column.** It needs an admin login to see.
- **That the worker is running.** The 2026-12-10 resume comes from Andy and earlier session notes;
  it wasn't seen this session. Only the Render dashboard can confirm it.
- **Who reaped `74f94b16`.** It was marked failed at `2026-12-12T17:02:43Z`, 31 s after #52
  merged. That's too soon for a Render rebuild of the worker (~18–20 min), so it was probably a
  manual `reap_stale_meetings` call after Migrate. It doesn't prove a #52 worker was live then.
- **From the 2026-12-11 handoff, never confirmed done:**
  - Supabase Auth minimum password length set to 10, and sign-ups confirmed off.
  - QA checklist section 2 run, including 2.7 (the invite link), in `docs/qa/reader-checklist.md`.

## Live state (cloud, queried 2026-12-14)

**Counts:** 10 `published`, 36 `discovered`, 31 `failed`, 1 `review`, nothing in flight. The newest
`meetings.created_at` is `2026-10-31T21:14:16Z`.

**Publication:** `demo`, with `public_read = true` (<https://duly-noted.pages.dev/demo>).

**Boards:** seven.

- Four YouTube boards (Lincolnville and Rockport, Select and Planning): `auto_promote = false`,
  365-day horizon.
- Three seeded THS Select Boards: locations 141, 140 and 175, `auto_promote = true`, 30-day
  horizon. They have no THS meetings yet, because the cron is suspended.

**Published** (all YouTube):

| Meeting id                             | Date       |
| -------------------------------------- | ---------- |
| `24dd1b5f-0327-4f1f-ad44-cc23ba6be2b9` | 2026-03-25 |
| `3b7a0e53-4cc6-4d1c-b8f7-2250ce2cf432` | 2026-05-11 |
| `fdb16791-9833-476f-b179-5b107010bcaa` | 2026-05-28 |
| `6796cf74-170e-4a51-b268-01e8e064d0dc` | 2026-06-22 |
| `0f9de9ed-a956-4e17-ab23-b75bf32e71e4` | 2026-06-25 |
| `16c73397-06b5-4752-b328-050c96347dd9` | 2026-07-13 |
| `df477ae6-63a9-4191-be53-c88d983b0bd5` | 2026-08-03 |
| `8e31c6df-c776-4776-b390-c4889fbb9e71` | 2026-08-10 |
| `31161e9f-137c-4b1e-b523-742e7e1fcdb8` | 2026-09-14 |
| `c84f2c62-fc1e-46ce-86ef-64c326c1c8f6` | 2026-10-22 |

**Failed (31).** `last_error` begins as quoted below; read the full field before acting on any
row.

- **`74f94b16-3ef6-47c2-a2e2-12c7b2579eeb`** (Sept 21 2026, lincolnville/select-board):
  `stale: no progress in extracting since 2026-10-31 17:32:36.455725+00 (worker interrupted or callback lost); reset manually`
- **`17ca2eb0-174a-4b02-9483-8875f7f6be59`:**
  `storage upload failed for meetings/17ca2eb0-174a-4b02-9483-8875f7f6be59/audio.opus: The object exceeded the maximum allowed size`
  The file was over the Free plan's 50 MB cap. #27 (mono 24 kbps opus) very likely fixes it; ASR
  wasn't paid.
- **25 rows:** `yt-dlp failed for <id>: WARNING: [youtube] Unable to download webpage: HTTP Error 429: Too Many Requests …`
- **2 rows:** `… ERROR: unable to download video data: [SSL: CERTIFICATE_VERIFY_FAILED] …`
- **1 row:** `yt-dlp failed for IkOf5R6I_es: ERROR: unable to download video data: HTTP Error 403: Forbidden`
- **1 row:** `yt-dlp failed for O7RX2QSLQkU: WARNING: Your yt-dlp version (2026.03.17) is older than 90 days! …`

All the yt-dlp failures predate the ADR 0019 proxy.

**Stuck:** `a669dadb-816f-44a2-8d6c-54a6e2197ca1` (lincolnville/select-board) has been in `review`
since `2026-10-31T17:21Z`, with `meeting_date` null.

**Invitations:** one open, `e90e999e-56ce-4fe8-8774-5e7bd65481ce`, created
`2026-12-14T14:07Z`. Presumably Andy's; it wasn't looked into.

## Next steps

All of these are Andy's decisions; none is scheduled.

1. **Process one meeting**, to measure adaptive thinking and test #27. Reset `17ca2eb0` to
   `pending` (it failed before ASR, so nothing is re-paid). Then watch it with
   `/rest/v1/meetings?id=eq.17ca2eb0-174a-4b02-9483-8875f7f6be59&select=status,last_error`.
   - **Cost:** about $1.70 for ASR and LLM, plus adaptive thinking's estimated $0.50–2.
   - **Before resetting:** confirm the worker is running in Render.
   - **After it publishes:** read that day's spend in the Anthropic console, and record it in
     SPEC.md's cost section.
2. **Optional checks:** the `pg_get_functiondef` query above, the auth settings, and QA section 2
   (2.7).
3. **The costed options in `docs/sprint.md`:**
   - drain the yt-dlp backlog (~$43 for 25 meetings)
   - add a second town (~$5–8)
   - resume the cron for THS (the first run inserts about 5 meetings, ~$7)
4. **Meeting `74f94b16`:** reset it by hand only if Andy wants that meeting. The rule is to reset
   to the failed stage (`pending`, since it failed in extracting).

## Open decisions Andy has not made

- **Whether, and when, to spend on processing meetings.** Every item in Next steps costs money.
- **Whether to keep Claude's invitation call** (access until cancelled, no 7-day lapse). The brief
  records the alternatives if he wants expiry back.
- **Carried from 2026-11-05, unchanged:**
  - Make the repo private? It's public by choice; the old client's name is in history.
  - What the outside contact gets.
  - What to tell the previous client.
  - Whether to serve boards outside the region.

  See `c8b2a12`'s version of this file.

- **Carried from 2026-11-05, Andy's own tasks:**
  - Check the Supabase Auth email templates and site name for the old client name.
  - Rotate the ProxyWing `pkg-private2` password.

## Gotchas

- **Merge migration PRs one at a time,** and let Migrate finish in between (B12). Never run the
  "repair" command a failed Migrate suggests.
- **Never run `supabase db push --linked`.** Cloud migrations go only through the Migrate
  workflow.
- **Never call worker RPCs (`claim_*`, `reap_stale_meetings`) against production to "check"
  them.** They change real rows.
- **Cloud reads:** the service-role key is in `apps/worker/.env.local`. Use read-only PostgREST
  `GET`s. Andy prefers to run SQL himself in the SQL Editor; give him click-by-click steps, and
  remind him that the editor runs only the highlighted text.
- **Local DB tests need `supabase start`** (Docker). Without it, `packages/db` skips its live
  suites, and CI's `db-tests` job is the real run.
- **The local test database mirrors cloud's grants** on purpose (CLAUDE.md §6). Fixtures go
  through `packages/db/src/test-sql.ts`.
- **After editing `packages/db/src/types.ts`,** build the package (`pnpm -F @duly-noted/db build`)
  before typecheck.
- **Render takes ~18–20 min from merge to live code,** and there's no CLI visibility. Render
  one-off jobs don't run in a shell: one plain command per job.
- **Audit files are immutable, and fix briefs are append-only once committed.**
  `_known-non-issues.md` is edited only through `promote-to-non-issue`.
- **No proxy for THS** (CLAUDE.md §6). Failed meetings are never retried automatically.
- **Commits carry no `Co-Authored-By: Claude` trailer.** Never reintroduce the old client's name.
  `git push origin` pushes to GitHub and GitLab; PRs are opened on GitHub.
