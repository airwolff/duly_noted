# Handoff — `main` — 2026-11-05

Read `CLAUDE.md` and `SPEC.md` first, then this file. Treat `docs/sprint.md` as out of date: it
predates PRs #20–#31 and still lists flipping `public_read` as outstanding.

---

## ▶ Resume here

**The neutral public demo is live, and nothing is mid-deploy.** It's at
<https://duly-noted.pages.dev/demo>: publication "Duly Noted Demo", `public_read = true`, 10
meetings published. `main` is at `bcf0847`, with no open PRs.

**Single next action:** when the user returns, ask whether to make the GitHub repo private (first
open decision below). They chose to leave it public for now, so do not change it unprompted.

**No blocker.** The worker is believed suspended, so no new meetings get processed; that is
deliberate and the demo does not need it.

## What happened this session

The user wants to show the product to other publications, including through a contact selling in
another state, so the previous client's identity had to come out of the app and current files.

- **[PR #30](https://github.com/airwolff/duly_noted/pull/30), `d3cb487`:** renamed the publication
  through `supabase/migrations/20261105120000_rename_publication_to_demo.sql`, which matches on id
  so the old name never enters the file. Updated the seed and test fixtures. Replaced client, staff
  and region-specific wording in docs and comments, and renamed ADR 0015 to
  `docs/adr/0015-marker-taxonomy.md`. No behavior changes.
- **[PR #31](https://github.com/airwolff/duly_noted/pull/31), `bcf0847`:** pinned `supabase/setup-cli`
  to `2.122.1` in `migrate.yml` and `deploy-functions.yml`. On `version: latest`, CLI 3.0.0 failed
  both workflows on the #30 merge with:
  `[inbucket] in supabase/config.toml is no longer supported. Use [local_smtp] instead.`

Old `/{previous-slug}/...` links now return 404 by design. There is no redirect, because one would
keep the name in the code.

## What's verified vs assumed

**Verified on 2026-11-05 (queried or probed):**

- Cloud `publications` has one row: `eaad9df3-6404-4372-a238-6321704405f5`, slug `demo`, name
  `Duly Noted Demo`, `public_read = true`.
- On `bcf0847`, Migrate, Deploy Edge Functions, CI and Cloudflare Pages all succeeded. The Migrate
  log shows the migration applied.
- Signed out: `/demo`, `/demo/lincolnville`, `/demo/lincolnville/select-board` and `/demo/rockport`
  return 200, `/demo/admin/members` returns 307 to `/login`, and the old slug returns 404.
- The old client name has 0 matches across the 17 public pages linked from `/demo`.
- `segments.title`, `segments.description`, `meetings.title` and `meetings.summary` have no case-
  insensitive match for the client's short name. Transcripts were not searched.
- `git grep` found no client, staff or county names in tracked files before #30 merged.
- The repo is `PUBLIC`.

**Assumed or not checked:**

- Render worker suspended and worker-cron running: from the user's notes on 2026-11-05, not seen in
  the dashboard. The newest `meetings` row was created `2026-10-31T21:14Z`, which doesn't prove the
  cron is alive.
- Supabase on the Free plan: from the same notes. `SPEC.md` and `CLAUDE.md` still say Pro.
- Supabase Auth email templates and site name: not checked, and they may still carry the old name.
- `supabase db reset` was **not** run with the migration, because Docker was down. It applied
  cleanly in cloud, but the local no-op path and reseed are unexercised.
- Why the Cloudflare build failed on `d3cb487`: logs never read. It passed on the next commit.

## Live state

Meeting counts: 10 `published`, 36 `discovered`, 30 `failed`, 1 `extracting`, 1 `review`. All 4
boards have `auto_promote = false`, across towns `lincolnville` and `rockport`.

Published:

| Meeting ID                             | Date       | Title                                          |
| -------------------------------------- | ---------- | ---------------------------------------------- |
| `c84f2c62-fc1e-46ce-86ef-64c326c1c8f6` | 2026-10-22 | 2026 10 22 Planning board                      |
| `31161e9f-137c-4b1e-b523-742e7e1fcdb8` | 2026-09-14 | 2026-09-14 - Select Board Meeting              |
| `8e31c6df-c776-4776-b390-c4889fbb9e71` | 2026-08-10 | Select Board - August 10, 2026                 |
| `df477ae6-63a9-4191-be53-c88d983b0bd5` | 2026-08-03 | 2026-08-03 Select Board Meeting                |
| `16c73397-06b5-4752-b328-050c96347dd9` | 2026-07-13 | Select Board Meeting - July 13, 2026           |
| `0f9de9ed-a956-4e17-ab23-b75bf32e71e4` | 2026-06-25 | Planning Board - June 25, 2026                 |
| `6796cf74-170e-4a51-b268-01e8e064d0dc` | 2026-06-22 | Select Board - June 22, 2026                   |
| `fdb16791-9833-476f-b179-5b107010bcaa` | 2026-05-28 | 2026.05.28 - Planning Board Meeting            |
| `3b7a0e53-4cc6-4d1c-b8f7-2250ce2cf432` | 2026-05-11 | Select Board - May 11, 2026                    |
| `24dd1b5f-0327-4f1f-ad44-cc23ba6be2b9` | 2026-03-25 | Planning Board Public Hearing - March 25, 2026 |

Stuck:

- `74f94b16-3ef6-47c2-a2e2-12c7b2579eeb`, Sept 21 2026: `extracting` since `2026-10-31T17:32Z`,
  orphaned.
- `a669dadb-816f-44a2-8d6c-54a6e2197ca1`: `review` since `2026-10-31T17:21Z`, no meeting date.
- `17ca2eb0-174a-4b02-9483-8875f7f6be59`, Apr 13 2026: `failed` with
  `storage upload failed for meetings/17ca2eb0-174a-4b02-9483-8875f7f6be59/audio.opus: The object exceeded the maximum allowed size`.
  It has not been retried since #26 and #27 shrank the audio.
- Many of the other failures sampled are yt-dlp errors such as `HTTP Error 429: Too Many Requests`
  and `HTTP Error 403: Forbidden`. Only a sample was read.

## Next steps

1. **Check the Supabase dashboard** for the old name in Auth email templates and site name. The user
   has to do this. It's free.
2. **Search transcripts** for the old name if the demo will go to anyone who could look deeper.
   Reader pages already came back clean. Free.
3. **Full code audit** of PRs #20–#31 with `/code-audit`. The user planned this for their return.
4. **Refresh `docs/sprint.md`** and fix the Free-vs-Pro discrepancy in `SPEC.md` and `CLAUDE.md`.
5. **Rotate the ProxyWing `pkg-private2` password**, which was pasted into a past chat. The user has
   to do this.
6. **Pipeline leftovers,** all needing the worker and paid credits, so ask first: `17ca2eb0…`,
   the orphaned `extracting` row, numeric-date title parsing, and a "Naperville" ASR error from the
   user's notes (it isn't in any `last_error` now, so it needs locating first).

**Open decisions the user has not made**

- **Make the repo private?** The old name is still in past commits and PR text, publicly. Going
  private hides that and is reversible; check Cloudflare and Render deploys afterwards. Recommended
  before sharing the link widely. Left public on 2026-11-05 by the user's choice.
- **What the outside contact gets.** App link only, or code? A collaborator on the private repo can
  read the full history, so sharing code would need a fresh-history copy.
- **What to tell the previous client.** Their old links now 404. Their membership is unchanged, and
  they see the renamed publication.
- **Whether to serve boards outside the current region.** This is separate work:
  - LLM prompts hard-code "municipal selectboard" (`packages/shared/src/segmentation/prompts.ts`,
    `packages/shared/src/summarization/prompts.ts`).
  - The ADR 0015 taxonomy is built around selectboards.
  - `MEETING_TIME_ZONE` in `apps/worker-cron/src/meeting-date.ts` is fixed to `America/New_York`.
  - A second publication needs `CLAUDE.md` §7 changed first.
- **Process more meetings?** Earlier estimates are ~$1.10–1.55 per meeting when ASR must be paid.
  Re-check these before quoting them. Anthropic credits are prepaid and separate from the user's
  Max plan.

## Gotchas

- **Do not reintroduce the old client's name** in code, docs, migrations, commits or PR text. The
  repo is public. Check with `git grep -I -i` for the name before opening a PR. Local-place names
  inside meeting content are genuine and were left alone deliberately.
- **Don't undo the CLI pin casually.** Renaming `[inbucket]` to `[local_smtp]` fixes CLI 3.x but
  makes the local 2.98.2 fail with `'config.config' has invalid keys: local_smtp`. Move CI and local
  to 3.x together, in their own change.
- **A 404 on a reader route is RLS, not auth.** A 307 to `/login` on a reader route is a different
  bug: the `ADMIN_PATH` regex in `apps/web/src/middleware.ts` has stopped being anchored to the
  second path segment.
- **Middleware must live at `apps/web/src/middleware.ts`.** A wrong location fails silently.
  `apps/web/CLAUDE.md` §3.
- **Render takes ~18–20 minutes from merge to live code**, with no CLI visibility. A short wait once
  produced a false failure.
- **`pnpm -r test` can pass locally while CI fails.** The worker resolves `@duly-noted/shared` to its
  built `dist`, so run `pnpm -r build` first.
- **Never run `supabase db push --linked`** (`CLAUDE.md` §6). Migrations reach cloud only through the
  Migrate workflow.
- **The Docker daemon is usually off here.** Ask the user to start it if a local build or
  `supabase db reset` matters.
- **`git grep` `\b` is unreliable on this machine.** It silently missed matches this session. Use
  `-w` instead.
- **`packages/db/src/types.ts` is hand-maintained.**
- **`service_role` cannot read `memberships`**, by design. Use
  `check_invite_conflicts(p_email, p_publication_id)`.
- **Failed meetings are never retried automatically** (`CLAUDE.md` §7). Reset manually to the stage
  that failed, never to `pending`, which re-runs extraction and re-pays ASR.
- **Commits here carry no `Co-Authored-By: Claude` trailer**, at the user's request.
