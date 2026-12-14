# Sprint — Finish to v1 — opened 2026-08-12

One sprint file, overwritten when the next one opens. It holds ordering and rationale only.
Backlog entries stay in `SPEC.md`; live pipeline state stays in `docs/handoff.md`. If this file
disagrees with either, they win.

**Goal:** carry the build to v1-done — demo link shareable, remaining finish-work closed, then one
full audit as the last gate before calling it finished.

**Not the goal:** new features. Slice 7 was the last one. Everything below is finish-work, plus
one approved exception: Town Hall Streams ingestion (item 3a, approved 2026-12-01, ADR 0026).

**Ordering decision (2026-08-12, user):** the audit moves to **last**. It is the gate on "done,"
not a checkpoint along the way. Nothing below waits on it.

**Status refresh (2026-12-11, later):** items 1–2, 3a (THS; cron paused by the user), 4 (B9, #38)
and 5 (B7, #39–#43) are done. Next is item 5a (login UX), then item 6 (the full-app audit). Item 3 is
not started. Vimeo is out of scope (spike only, root `CLAUDE.md` §7).

---

## 1. ~~Land what's already green~~ — done 2026-08-12

[#15](https://github.com/airwolff/duly_noted/pull/15) (docs) and
[#14](https://github.com/airwolff/duly_noted/pull/14) (middleware into `src/`) both squash-merged
to `main` at 19:01 UTC as `eefd644` and `a2dfee4`.

**Three behaviors now live in production for the first time ever** — none has been observed yet:
signed-in sessions stop expiring at ~1 h, `resolve_pending_invitations()` fires on session
establishment, and admin routes redirect anonymous visitors to `/login` instead of 404ing. Reader
routes are unaffected. Cost: every anonymous reader request now makes a `supabase.auth.getUser()`
round-trip.

Confirm the middleware actually loaded before trusting any of that — see the build check in
`apps/web/CLAUDE.md` §3.

## 2. ~~Flip `public_read` and exercise the anon path~~ — done

`publications.public_read` is `true` for `demo` (queried 2026-12-10), and
`/demo/lincolnville/select-board` returns 200 signed out. The demo link has been shared as the
public demo since 2026-11-05. The original plan is kept below for the record.

```sql
UPDATE publications SET public_read = true WHERE slug = 'demo';
```

Then load `https://duly-noted.pages.dev/demo/lincolnville/select-board` **signed
out**. This is the **first time the anon RLS policies have ever been exercised** — they were
written in #11 and have sat behind a `false` flag since. Check the meeting page too, not just the
list: `select('*, segments(*)')` was narrowed in #11 and the anon policy on `segments` is the one
most likely to be wrong.

**Size:** one row plus ten minutes of clicking. **Blocked on:** a decision about whether the demo
goes public at all.

## 3. ~~Retry the one uncharacterized failure~~ — done 2026-12-14

Meeting `17ca2eb0-174a-4b02-9483-8875f7f6be59` (`aUOt_cjYKpk`, Select Board - April 13 2026) is the
only `failed` row that isn't a pre-proxy yt-dlp bot-detection error:

```
storage upload failed for meetings/17ca2eb0-174a-4b02-9483-8875f7f6be59/audio.opus: The object exceeded the maximum allowed size
```

**Update 2026-12-10:** the full message is now known: the file exceeded the Supabase Free plan's
50 MB upload cap. #27 (re-encode to mono 24 kbps opus before upload) very likely fixes it, but the
row has not been retried. It is still `failed`. Reset it to the stage that failed and watch. It
has not paid ASR, so a retry costs ~$1.70 if it runs the whole way, less if it fails again at
upload.

**Done 2026-12-14.** Reset to `pending`, and it published at 16:01 UTC with all 27 segments
embedded, so #27 fixed the upload. It was also the first meeting with adaptive thinking on. It
cost $0.64 at Anthropic and $0.34 at AssemblyAI (1.47 hr): $0.98 for 88 minutes, about $0.67 per
meeting-hour. SPEC.md's Stage 2 and Stage 4 cost notes have the numbers.

## 3a. Town Hall Streams ingestion (Thomaston, Union, Searsport) — in progress

Approved 2026-12-01 (ADR 0026). Brief: `docs/spikes/ths-build-prompt.md`. Live state and resume
steps: `docs/handoff.md`. Five PRs, each stopping for the user's review:

1. PR1 schema + docs: [#32](https://github.com/airwolff/duly_noted/pull/32), open, CI green.
2. PR2 worker extraction (shared THS parsers, claim v2, ffmpeg HLS). About one session.
3. PR3 cron discovery. About one session. **Blocked on** worker-cron: no meeting has been created
   since 2026-10-31T21:14Z (checked again 2026-12-10). The user needs to check Render.
4. PR4 reader hls.js player. About one session, including a browser check.
5. The user runs the board seed, then PR5 contract migration (small). PR5 waits until Render's
   worker build includes PR2.

**Size:** three to four sessions of build, plus review gaps and ~20 min Render deploys per merge.
Seeing it work end to end needs the worker resumed (about $12 for the first 30 days of meetings).

Sequenced **before** items 4–6 so B7's test sweep and the item 6 audit both cover the THS path.
Stopping partway would leave either a half-applied expand migration (if #32 merges alone) or a
`notFound()` guard on THS meetings in the reader.

**Not in scope: Vimeo** (Rockland, Belfast). Only the feasibility spike exists
(`docs/spikes/vimeo-ths-feasibility-2026-12-01.md`). It needs a Vimeo API token, a datacenter
egress test, and a SPEC/ADR change lifting root `CLAUDE.md` §7 before any build.

## 4. B9 — unify the Edge Function embedding surface — PR open 2026-12-11

`SPEC.md` § B9. `supabase/functions/search/index.ts` redefines the OpenAI embeddings-response Zod
schema (lines 43–55) and the `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` constants (21–22) inline
instead of importing from `packages/shared/src/embedding/`. The `npm:` specifier path is already
proven in that same file (line 15), so NI-009's original "Deno imports are non-trivial" reasoning
has eroded. Closes NI-009 and NI-020.

Sequenced **before** item 5 so the pre-launch sweep exercises the unified surface.

**Size:** one session. No SPEC change beyond deleting the backlog entry.

**Status (2026-12-11):** built on `refactor/b9-edge-shared-embedding`. The approach is relative
`.ts` imports, a per-function `deno.json` and `--use-api` deploy; details are in the handoff.
NI-020 turned out never to have been registered, so only NI-009 needs a status change.

## 5. ~~B7 — pre-launch test sweep~~ — done 2026-12-11

- **#39:** CI `db-tests` job. The db integration tests run against a local Supabase for the first
  time, and every migration is applied from scratch.
- **#40:** tenant-isolation tests (19). The local stack also gets cloud's default privileges
  (`supabase/roles.sql`), plus test-only fixture helpers.
- **#41:** end-to-end pipeline test, from pending to published, with vendors faked.
- **#42:** signed-in readers see public publications (ADR 0027, Andy's decision).
- **#43:** `pnpm smoke` (read-only production check, 16 checks) and `docs/qa/reader-checklist.md`.

**Carry into the audit (item 6):**

- the `asr-webhook`, `search` and `invite-user` Edge Functions have no tests
- nonsense searches return 20 unrelated results (no similarity cut-off on the semantic arm)
- cloud grants anon and authenticated TRUNCATE, TRIGGER and REFERENCES on public tables (not
  reachable through PostgREST)
- search isn't scoped to the URL's publication (ADR 0027)

## 5a. ~~Login UX~~ — minimal version, 2026-12-11

Andy chose the minimal scope: reader pages show "Sign out" to signed-in users and "Admin" to
admins of that publication; signed-out readers see no account links (sign-in stays at `/login`).
Sign-ups are off: `supabase/config.toml` `[auth] enable_signup = false` locally, and the cloud
dashboard setting "Allow new users to sign up" off (Andy, dashboard). `signup-disabled.test.ts`
pins that public sign-up and create-on-OTP fail while `inviteUserByEmail` and `createUser` still
work.

**Follow-up, same day (#45, then the password PR):** the login page says accounts are by invitation;
`docs/workflows/add-admin.md` covers the first admin. Andy then chose password sign-in, with the email
link kept as the fallback (ADR 0028): `/login` uses a password, `/account/password` sets one, and
invite links now sign people in through `AuthHashHandler`. Dashboard: minimum password length 10.

## 6. Full-app `/code-audit` — the gate on "done"

Runs **last**, against the finished system. **Scope: the full app** (user decision, 2026-12-10):
every file in `apps/`, `packages/`, `supabase/` and the CI workflows, not a commit range. That's
about 143 source files. Earlier audits covered one slice each, and the last one
(`2026-05-12-slice-7-invitations`) is older than PR #5. Nothing has ever audited the system as a
whole, and PRs #5 through the end of THS have never been audited at all.

`/code-audit` is built for a commit range. For this run, give it a whole-snapshot scope (root
commit to `HEAD`, or all tracked files), and split each of its six passes by area: web, worker,
worker-cron, db + migrations, Edge Functions, shared. That keeps each subagent's slice of the
repo manageable. Expect more subagents than the skill's 8–20 slice-sized estimate. Expect re-flags
of issues earlier audits already fixed; `_known-non-issues.md` suppresses only the accepted ones.

The case for it, from this arc alone: ADR 0019 was accepted 2026-05-09 and went unimplemented for
three months; `apps/web/CLAUDE.md` contradicted ADR 0024; and `apps/web/middleware.ts` sat in a
location Next.js silently ignores since the initial scaffold, with two consecutive handoffs
asserting false things about its live behavior. Each is a doc/code/ADR drift that no test catches
and no CI job checks — which is exactly the audit's target and exactly why it belongs at the end,
where it can see the whole thing at once.

Then the normal route: triage → `docs/audits/<stem>-fix-brief.md` → `/apply-audit-fixes` →
`/promote-to-non-issue` for anything accepted as wont-fix. Budget a session for the audit and one
to two for the fixes.

**Size:** three to four sessions (one or two for the audit at full-app scale, one or two for
fixes). **Blocked on:** everything above being done.

---

## Costed, undecided — the user's call, not the sprint's

Neither is scheduled. Both are recorded with numbers so the decision can be made without
re-deriving them.

- **Drain the yt-dlp backlog.** 25 real Select Board meetings back to May 2025, 33.1 hours,
  **~$22 for all** at the measured $0.67 per meeting-hour (2026-12-14; the earlier estimate was
  ~$1.70 each, ~$43). They failed only because the ADR 0019 proxy wasn't live; they
  would very likely succeed now. 5 published meetings demos the pipeline — a year of archive demos
  the product, and search is thin at 5. Exceeds the user's own 5-meeting cap.
- **Add a second town.** ~$1.10–1.55/meeting estimated; the 2026-12-14 measurement (~$0.67 per
  meeting-hour, so ~$1.35 for a two-hour meeting) sits inside that range → **~$4.40–6.20 for four, ~$5.50–7.75 for five**
  against a $8 budget. Config only: a `towns` row plus a `boards` row with a channel ID,
  `title_pattern`, and `min_duration_seconds` — no migration, no deploy. A second _town_ under
  `demo` is not a second tenant, so root `CLAUDE.md` §7 doesn't bar it. Expect
  `title_pattern` tuning: every pipeline fix so far is proven against exactly one channel.

## Explicitly out of scope this sprint

- **B10 — demo mode.** Largely superseded by ADR 0024's `public_read` flag. Survives only if a
  reason emerges to demo against insulated content.
- **B4a / B4b — operator review gate and residual admin surfaces.** No trigger has fired. B4b waits
  until the publication operator asks; SQL-correcting an edge case is cheaper than the UI until then.
- **B5 / B6 — transcript-aware summarization, speaker identification.** Both need an eval or an
  audit finding first. Summaries currently look good enough that neither trigger has fired.
- **B1 / B2 / B8** — no trigger fired.
- **B12 — `db push --linked` desync.** Cannot be worked on deliberately; it needs the next CI
  Migrate failure to produce diagnostic data. The precautionary rule in root `CLAUDE.md` §6 bounds
  the surface in the meantime.
- Anything in root `CLAUDE.md` §7.

---

## Verification gate

Nothing in this sprint is done until `pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`
passes — **`build` first**, or the worker tests resolve `@duly-noted/shared` to a stale `dist`. And
CI green, merged, and deployed are three different things separated by ~18–20 minutes of Render
build; see `docs/handoff.md` § Gotchas.
