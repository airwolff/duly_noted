# Handoff — `refactor/b9-edge-shared-embedding` — 2026-12-11

Read `CLAUDE.md` and `SPEC.md` first, then this file. For the Town Hall Streams work, also read
`docs/spikes/ths-build-prompt.md` (the task brief), ADR
`docs/adr/0026-town-hall-streams-source.md`, and the approved plan at
`/Users/andywolff/.claude/plans/glittery-bouncing-pillow-of-0c836c76-69af-42fd-8ac9-15fef4841f93.md`.
The plan lists the files for each PR and holds the board-seed SQL. `docs/sprint.md` holds the
ordering to v1-done (refreshed 2026-12-10): THS, then B9, then B7, then a full-app audit last.

---

## ▶ Resume here

**B9 (the search Edge Function imports `packages/shared/src/embedding/`) is open as a PR. THS is
finished but paused: the cron is suspended until a buyer is interested.**

- **THS is fully merged:**
  - #32 to #35
  - #36 (`1c13f2b`), the contract migration: `claim_pending_meeting()` dropped, Migrate green
  - The seed is in cloud (boards 141, 140 and 175, 30 days, auto_promote on).
- **The cron build was broken from Aug 12 to Dec 10, and #37 (`9570e3a`) fixed it.**
  - `corepack enable` hit EROFS on Render's Node 24.24 image, so every cron deploy failed and
    the cron kept running the August build `c7a1ac8`.
  - That old build ran once on 2026-12-10 at 19:53 UTC and misfiled 54 YouTube rows onto the
    Select Board boards. They were deleted with the user's OK at 20:48 UTC. All were
    `discovered`, and nothing was spent.
  - The cron is now live on `1c13f2b` and **suspended by the user** (2026-12-10, before its
    21:00 run). The user wants no transcription spend until a buyer is interested. When the
    cron resumes, its first run inserts the 5 THS meetings and they process at once (about
    $7), if the date is still before about Jan 8. After that, the 30-day window drops them.
    YouTube rows land `discovered` only.
- **Migrate race (B12 evidence):** #37 and #36 were merged 3 s apart, and #37's Migrate run
  failed with "Remote migration versions not found … repair --status reverted 20261210200000".
  - It was harmless: #36's run applied the migration.
  - **Never run that repair command.**
  - Merge migration PRs one at a time. A `concurrency:` group on the Migrate workflow would fix
    this; it was proposed but not done.
- **Worker:** running on Render and idle (nothing `pending`).

**B9 (this branch).**

- **What changed:**
  - `supabase/functions/search` imports `EMBEDDING_MODEL` and `openaiEmbeddingResponseSchema` from
    `packages/shared/src/embedding/index.ts` by relative path. `zod` is mapped in `search/deno.json`.
  - Shared embedding files use `.ts` relative imports. `rewriteRelativeImportExtensions` in
    `tsconfig.base.json` emits `.js`.
  - The deploy step for search uses `--use-api`. The Docker bundler doesn't upload out-of-tree
    files.
- **Verified locally:**
  - `deno check` passes.
  - A Deno smoke run validates and rejects correctly.
  - The `--use-api` CLI, run with a fake token, listed all four shared files plus `deno.json` for
    upload.
- **Not yet verified:** the real CI deploy, and a search round trip against cloud after merge.

**Single next action:**

1. After the user merges B9, check that Deploy Edge Functions is green.
2. Run one search round trip against cloud: POST `functions/v1/search` with the anon key and a
   query such as "budget", expecting 200 with results.
3. On success, ask the user how NI-009 should be marked Resolved. `_known-non-issues.md` is
   hook-protected against Edit/Write.
4. Note that **NI-020 was never written to the registry**. It exists only in
   `docs/audits/2026-05-11-slice-6-hybrid-search-fix-brief.md`, so there's nothing to close.
5. Then move to B7.

**On deploy failure:** the old search function stays deployed, because a failed deploy doesn't
replace it. Revert the PR.

**Browser check (PR4, 2026-12-10):** a scratch page ran the hls.js light build in Chrome
against the real Union 2026-11-17 stream.

- **Playback:** it played from 0 without the keyframe stall.
- **Seeking:** after a seek to 754 s, it played on to 758.96 s within 5 s.
- **Native HLS:** Chrome's own HLS did the same. That Chrome reports `canPlayType` non-empty,
  so the real page uses the native path there.
- **Dead stream:** a 404 playlist gave `manifestLoadError` (fatal) on hls.js and MediaError 4 at
  readyState 0 natively. Both trigger the fallback.
- **Not checked:** Safari, and the real meeting page with a THS row, since none exists before
  the seed.

## What happened 2026-12-10

- Refreshed `docs/sprint.md`: THS is item 3a ahead of B9 and B7, and the final audit is scoped
  to the **full app** (the user's decision).
- Merged #32 at the user's request, then verified cloud (above).
- Built PR2. ffmpeg accepted the exact HLS argv in a 30 s local pull of the Union 2026-11-17
  stream: exit 0, mono opus, 30.0 s.
- **Don't call worker RPCs to "check" them.** `claim_pending_meeting_v2` really claims a row and
  moves it to `extracting`. Verify a migration with read-only selects only.

## What happened this session (2026-12-01 → 12-03)

- **Step 0 (Render egress gate) passed on 2026-12-02.** Two one-off jobs ran on the suspended worker
  service `srv-d7t5s867r5hc738samb0`, with no proxy:
  - `job-dc80j4mk1f9s73bg2sg0`: `curl -sI -A Mozilla/5.0 https://townhallstreams.com/towns/union_me`
    returned `HTTP/2 200`.
  - `job-dc80j4om7kps73f9r4b0`: `ffmpeg -nostdin -t 30 -i https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8 -vn -ac 1 -c:a libopus -b:a 24k /tmp/t.opus`
    gave `size= 82kB time=00:00:30.01 bitrate= 22.4kbits/s speed=20.4x`, exit 0.
  - The user ran the Render API calls from their own Terminal, so the key never entered the session.
    The worker was not resumed.
- **Plan approved.** Four PRs, each stopping for review, then the board seed, then a contract
  migration. Details are in the plan file and in the PR #32 description.
- **PR #32 opened**, containing:
  - Migration `supabase/migrations/20261202120000_ths_source_expand.sql`. It adds
    `boards.ths_location_id`; on `meetings` it adds `source`, `ths_location_id`, `ths_stream_id`,
    `ths_hls_url` and a generated `ths_page_url`, and makes `youtube_id` nullable. It restricts the
    legacy `claim_pending_meeting()` to YouTube, adds `claim_pending_meeting_v2()`, and grants anon
    the new columns.
  - ADR 0026.
  - SPEC updates: the Stage 3 THS section, "THS source schema deltas", and the Stage 8 player
    section.
  - `CLAUDE.md` §6 and §7 edits, and `apps/web/CLAUDE.md` §5 "Video players".
  - The `packages/db/src/types.ts` delta, and a temporary `notFound()` in
    `apps/web/src/app/[publication]/[town]/[board]/[meeting]/page.tsx` when `youtube_id` is null.

## What's verified vs assumed

**Verified (observed):**

- On #32, the four repo gates exit 0. Tests: shared 61, worker-cron 44, worker 46, web 57, db 2
  passed with 9 skipped (live-Supabase suites).
- GitHub checks on #32 pass: CI `build`, `functions-deploy-coverage`, Cloudflare Pages and
  GitGuardian.
- **Migration logic: 30 of 30 checks** pass in scratch PGlite (Postgres 16 WASM). The setup was
  the current `boards`/`meetings` subset plus Supabase roles and grants, with the file applied
  verbatim. The checks cover:
  - the CHECKs and the unique key
  - v1 skipping a THS row and v2 claiming it
  - anon column grants
  - function EXECUTE limited to service_role, even with simulated Supabase default grants
- **Cloud has not been touched by #32.** `meetings.source` doesn't exist.
- **Live THS site, 2026-12-02:**
  - `town.php?id=141|140|175` serves 646, 371 and 50 rows.
  - The archive-row markup, the static "(EST)", `:443` in some stream URLs, the `sample.mp4` on a
    `streamlock.net` host, and `#EXT-X-ENDLIST` on finished chunklists, all as recorded in ADR 0026.
- **The seed regexes** were run against every real title. They match 145, 138 and 30 rows. All
  candidate nights and Searsport's `test` row are excluded.

**Assumed or not checked:**

- **The PR1 migration has never run on real Supabase.** CI Migrate on merge is its first apply.
  There's no Docker on PATH here, so `supabase db reset` wasn't run.
- **Render bandwidth billing for worker downloads.** render.com/docs/outbound-bandwidth (read
  2026-12-02) lists inbound as free and "service-initiated" as billed. It's unclear which applies.
- **Worker suspended, cron running:** both from the user, not seen. The cron evidence suggests it
  isn't running (Live state).
- **Supabase plan.** It's on the Free plan per the user. `SPEC.md` and `CLAUDE.md` still say Pro.

## Live state (cloud, queried 2026-12-03)

**Counts:** 10 `published`, 36 `discovered`, 30 `failed`, 1 `extracting`, 1 `review`, unchanged since
2026-11-05.

**Boards:** four, all with `auto_promote = false` and `ingest_since_days = 365`:

| Town           | Board            | Board id     |
| -------------- | ---------------- | ------------ |
| `lincolnville` | `select-board`   | `f1e36030-…` |
| `lincolnville` | `planning-board` | `18e32f42-…` |
| `rockport`     | `select-board`   | `cfa658b5-…` |
| `rockport`     | `planning-board` | `6d369b40-…` |

There are no THS towns or boards yet; the seed is the on-switch, after PR4.

**Published (publication `demo`, <https://duly-noted.pages.dev/demo>):**

| Meeting id                             | Date       | Board                       |
| -------------------------------------- | ---------- | --------------------------- |
| `24dd1b5f-0327-4f1f-ad44-cc23ba6be2b9` | 2026-03-25 | lincolnville/planning-board |
| `3b7a0e53-4cc6-4d1c-b8f7-2250ce2cf432` | 2026-05-11 | lincolnville/select-board   |
| `fdb16791-9833-476f-b179-5b107010bcaa` | 2026-05-28 | rockport/planning-board     |
| `6796cf74-170e-4a51-b268-01e8e064d0dc` | 2026-06-22 | lincolnville/select-board   |
| `0f9de9ed-a956-4e17-ab23-b75bf32e71e4` | 2026-06-25 | lincolnville/planning-board |
| `16c73397-06b5-4752-b328-050c96347dd9` | 2026-07-13 | lincolnville/select-board   |
| `df477ae6-63a9-4191-be53-c88d983b0bd5` | 2026-08-03 | rockport/select-board       |
| `8e31c6df-c776-4776-b390-c4889fbb9e71` | 2026-08-10 | lincolnville/select-board   |
| `31161e9f-137c-4b1e-b523-742e7e1fcdb8` | 2026-09-14 | rockport/select-board       |
| `c84f2c62-fc1e-46ce-86ef-64c326c1c8f6` | 2026-10-22 | rockport/planning-board     |

**Cron looks dead.** The newest `meetings.created_at` is `2026-10-31T21:14:16Z`. With four YouTube
boards at 365-day horizons, a live hourly cron should have catalogued November meetings by now. It
may be failing (for example on env or `YOUTUBE_API_KEY`), or suspended alongside the worker. This
isn't verified, and only the Render dashboard can settle it. Rechecked 2026-12-10, and the user confirmed the cron is suspended on purpose: the newest
`created_at` is still `2026-10-31T21:14:16Z`, `demo.public_read` is `true`, and `17ca2eb0` is
still `failed`.

**Stuck since 2026-10-31, pre-existing and not touched this session:**

- `74f94b16-3ef6-47c2-a2e2-12c7b2579eeb` (Sept 21 2026, lincolnville/select-board): `extracting`
  since `2026-10-31T17:32Z`, orphaned. Note that a PR2 worker claiming through v2 won't pick it up
  either, because it's past `pending`.
- `a669dadb-816f-44a2-8d6c-54a6e2197ca1` (lincolnville/select-board): `review` since
  `2026-10-31T17:21Z`, with `meeting_date` null.

**Failed (30, all lincolnville/select-board, `failed_at` 2026-05-09 → 2026-09-29):**

- 26: `[youtube] <id>: Sign in to confirm you’re not a bot.`
- 2: `unable to download video data: [SSL: CERTIFICATE_VERIFY_FAILED]`
- 1: `unable to download video data: HTTP Error 403: Forbidden`
- 1: `storage upload failed for meetings/17ca2eb0-174a-4b02-9483-8875f7f6be59/audio.opus: The object exceeded the maximum allowed size`

## Next steps

**THS build, in order, stopping for user review after each PR:**

1. ~~**When #32 is merged, verify cloud.**~~ Done 2026-12-10. Run this with the service-role key from
   `apps/worker/.env.local`:
   `curl "$SUPABASE_URL/rest/v1/meetings?select=source,ths_page_url&limit=1"`
   It should return rows, not `42703`. A green Migrate workflow alone isn't proof. Free.
2. **PR2 `feat/ths-worker`.** Merged 2026-12-10 (#33).
   - New `packages/shared/src/ths/`: `urls.ts`, `stream-page.ts`, `playlist.ts`, `fetch.ts`, with
     Zod.
   - Real trimmed fixtures in `packages/shared/src/ths/__fixtures__/`. Re-fetch them; the session
     scratchpad copies are gone, and the brief forbids hand-written HTML. Add `**/__fixtures__/**`
     to `.prettierignore`.
   - `apps/worker/src/pipeline/claim.ts` moves to `claim_pending_meeting_v2`, with a Zod
     discriminated union.
   - In `extract.ts`: `extractYouTubeAudio` (renamed, unchanged), `extractHlsAudio`, and
     `buildTranscodeArgs(in, out, inputArgs)`.
   - New `ths-source.ts`, which re-scrapes once on 404.
   - Branch in `run.ts`.
   - No money is spent; the worker stays suspended.
3. **PR3 `feat/ths-cron`.** Merged 2026-12-10 (#34). The archive parser went in
   `apps/worker-cron/src/ths-archive.ts`, not shared, since only the cron uses it.
   - `apps/worker-cron/src/ths-discover.ts`: one archive fetch per location, first-matching-board,
     a cap of 20 probes per location per run, insert only on master 200 plus `#EXT-X-ENDLIST`.
   - Export `dateFromText` from `meeting-date.ts`.
   - Resolve the dead-cron question first; otherwise PR3 can't be observed working.
4. **PR4 `feat/ths-reader`.** Built 2026-12-10, open for review. Chrome check passed (below).
   - `hls-player.tsx` with a dynamic `import('hls.js')` (a new dependency; justify it in the PR).
   - `hls-error.ts` and the dead-stream panel.
   - A `video` prop on `MeetingPlayer`.
   - Remove PR1's `notFound()` guard.
   - Browser-check one stream for the keyframe-prefix stall.
   - Put the final board-seed SQL in the PR description.
5. **The user runs the seed** in the SQL Editor, only after PR2–PR4 are live: Select Boards only,
   `ingest_since_days = 30`, `auto_promote = true`. That's roughly 6–8 meetings, about $12, but
   only once the worker is resumed.
6. **PR5, contract migration:** open 2026-12-10 on `chore/ths-contract`. The worker build was confirmed at
   `27d04a3` before it was written. Original note: only after the user confirms on
   Render that the worker's latest successful build includes PR2.

**Carried over from 2026-11-05, still open:**

- Check Supabase Auth email templates and site name for the old client name (the user does this).
- Search transcripts for the old name before wider sharing.
- **Full-app code audit** with `/code-audit`, scoped to the whole codebase rather than a PR range
  (user decision, 2026-12-10). It runs last, after THS, B9 and B7. See `docs/sprint.md` item 6 for
  how to scope the skill.
- Fix Free vs Pro in `SPEC.md` and `CLAUDE.md`. (`docs/sprint.md` was refreshed 2026-12-10.)
- Rotate the ProxyWing `pkg-private2` password (the user does this).
- Pipeline leftovers. All need the worker and paid credits, so ask first:
  - `17ca2eb0…`
  - the orphaned `extracting` row
  - the `review` row
  - numeric-date title parsing
  - the "Naperville" ASR error, which needs locating first

## Open decisions the user has not made

- **Older worker RPCs may be anon-executable** (flagged in #32). Every SECURITY DEFINER worker RPC
  before this PR revokes only `from public`. To check, run the query in the #32 description in the
  SQL Editor. Fixing it needs a new migration revoking `from anon, authenticated`, and only with the
  user's go-ahead.
- ~~**Is worker-cron meant to be running?**~~ Answered 2026-12-10: suspended on purpose. THS
  discovery stays off until the user resumes it.
- **When to resume the worker.** THS meetings and any manually-promoted YouTube meetings only
  progress then, and that's when ASR and LLM money is spent (about $1.70 per two-hour meeting).
- **Make the repo private?** The old client name is in past commits and PR text. Left public by the
  user's choice on 2026-11-05.
- **What the outside contact gets** (app link vs code); **what to tell the previous client**;
  **whether to serve boards outside the current region.** All unchanged from 2026-11-05. See git
  history of this file (`c8b2a12`) for the detail.

## Gotchas

- **Render one-off jobs don't use a shell.** `startCommand` is split on spaces and exec'd: pipes,
  `;`, `&&` and `sh -c "…"` all break (exit 2 or 127). Use one plain command per job. The API key
  needs the `services.read_write` scope. Jobs do run against a suspended service without resuming
  it.
- **No Docker on PATH here** as of 2026-12-02, so no `supabase start` or `db reset`. Test SQL in
  scratch PGlite: `npm i @electric-sql/pglite@0.2.17` in the scratchpad, recreate the relevant
  table subset plus `anon`/`authenticated`/`service_role`, and apply the migration file verbatim.
  Keep it out of the repo.
- **After editing `packages/db/src/types.ts`, run `pnpm -F @duly-noted/db build`** before typecheck.
  The apps read the built `dist`. The same goes for `packages/shared` (`pnpm -r build`).
- **Postgres vs JS regex.** `title_pattern` is matched by both Postgres `~*` and JS `RegExp(…, 'i')`.
  Avoid `\b` (Postgres uses `\y`); `(?!…)` lookahead works in both.
- **No proxy for THS** (`CLAUDE.md` §6). If THS starts blocking Render, stop and raise it as a cost
  decision.
- **Render takes ~18–20 minutes from merge to live code**, with no CLI visibility.
- **Never run `supabase db push --linked`.** Migrations reach cloud only through the Migrate
  workflow.
- **Don't undo the Supabase CLI 2.122.1 pin in CI** casually (the `[inbucket]` vs `[local_smtp]`
  config split).
- **Do not reintroduce the old client's name** anywhere. The repo is public.
- **Failed meetings are never retried automatically.** Reset manually to the failed stage, never to
  `pending` (that re-pays ASR).
- **Commits carry no `Co-Authored-By: Claude` trailer**, at the user's request.
- **`git push origin` pushes to both GitHub and GitLab** (two push URLs). PRs are opened on GitHub.
