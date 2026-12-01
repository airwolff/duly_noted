# Duly Noted Prompt

## Task: Build Town Hall Streams Ingestion (Thomaston, Union, Searsport)

Andy has approved building Town Hall Streams (THS) ingestion, lifting it out of **CLAUDE.md §7** for THS only. Vimeo stays out of scope for this task (separate prompt later). The Phase 0 feasibility findings are in `docs/spikes/vimeo-ths-feasibility-2026-12-01.md` — read it first; this prompt assumes its results and does not repeat its evidence.

Follow CLAUDE.md §5: **plan mode first**, show the plan, wait for approval, then code. Branch from `main`. Conventional Commits. No `Co-Authored-By: Claude` trailer.

## Decisions already made (do not reopen)

- **Deep links via our own player.** Andy approved playing THS HLS streams on duly-noted.pages.dev with hls.js and seeking to each segment's start. THS stream URLs return `Access-Control-Allow-Origin: *`. THS's own pages have no timestamp mechanism, so this is the only path that satisfies trust-by-verification.
- **Render egress test is approved** (Step 0) — under the constraints given there.
- **No ProxyWing for THS.** THS extraction runs direct. If Step 0 shows Render is blocked, stop — do not wire THS through the proxy (full-video pulls are 0.5–2.4 GB per meeting; per-GB proxy billing makes that a cost-model change Andy must approve).
- **Joint meetings:** keep the existing behavior — the first board whose `title_pattern` matches gets the meeting. Record this as a known limitation in the ADR; do not add many-to-many board membership.
- **Short retention (Searsport keeps ~14.5 months):** ingest anyway. The reader must handle a dead stream gracefully (see Step 5) instead of showing a broken player. Record in the ADR.

## Facts from Phase 0 you can rely on

- Archive pages: Thomaston `townhallstreams.com/towns/thomaston_me` (location_id 141), Union `townhallstreams.com/towns/union_me` (140), Searsport `townhallstreams.com/town.php?id=175` (175). Server-rendered HTML, no API/RSS/pagination. Each row: `<a href="/stream.php?location_id=L&id=N"><div class="evbox"><h5>TITLE</h5><p>Month DD, YYYY - hh:mm am to hh:mm pm (EST)</p>`.
- Each `stream.php?location_id=L&id=N` page embeds the meeting's HLS URL: `https://cdn.townhallstreams.com/vod/_definst_/mp4:<town_slug>/<date>_<random>_<title>.mp4/playlist.m3u8`. The page also contains a placeholder `…/sample.mp4/playlist.m3u8` — always exclude it. The random component means the URL cannot be constructed; it must be scraped.
- Upcoming/live rows are listed before a recording exists; their m3u8 returns 404.
- Streams are one muxed video+audio rendition (no audio-only). `ffmpeg -i <m3u8> -vn …` pulls audio directly; yt-dlp has no THS extractor and its generic extractor picks the wrong URL on stream pages — do not use yt-dlp for THS.
- Duration is the sum of `#EXTINF` values in the chunklist (no download needed).

## Step 0 — Render egress test (gate; do this before any code)

Verify that Render's network can reach `townhallstreams.com` and `cdn.townhallstreams.com`. The worker service is **suspended and is production**: do **not** resume it (resuming starts the poll loop, which claims pending meetings and spends ASR/LLM money).

- Preferred: a Render one-off job against the worker service's image, running `ffmpeg -nostdin -t 30 -i <a recent Union m3u8 from the findings file> -vn -ac 1 -c:a libopus -b:a 24k /tmp/t.opus && ls -l /tmp/t.opus`, plus a `curl -sI` of one archive page.
- If one-off jobs cannot run against a suspended service, or need anything beyond that one command, **stop and ask Andy**. Do not improvise another path onto Render.
- Outcome: **pass** → continue. **Blocked / 403 / timeouts** → stop and report; THS ingestion needs a cost decision first.

## Step 1 — Plan (plan mode, wait for approval)

The plan must cover, at minimum:

- **Docs first, same PR as the migration:** new ADR `docs/adr/0026-…` (THS source, own-player deep links, no proxy, joint-meeting and retention limitations); `SPEC.md` updates (deployment topology line that says cron discovers YouTube uploads; Stage 3 discovery; Stage 5 extraction; Stage 8 reader; schema delta section; cost model — THS pulls are full video, no proxy, no new vendor cost, note Render bandwidth); CLAUDE.md §7 edited to remove THS only (Vimeo stays listed); a THS-discovery hard rule in CLAUDE.md §6 alongside the YouTube `playlistItems` rule; `apps/web/CLAUDE.md` §5 extended with an HLS-player section next to the YouTube embed rules.
- **Schema (expand/contract, CLAUDE.md §6):** `meetings` is keyed on `youtube_id` (NOT NULL, UNIQUE); boards carry `youtube_channel_id` + generated `uploads_playlist_id`. Propose a source discriminator (string literal union — no `enum`, no Postgres enum unless justified) and per-source columns (e.g. THS location id on boards; THS stream id + scraped HLS URL + source page URL on meetings), a unique key per source, and relaxing `youtube_id NOT NULL` safely. Every new column readable by the reader needs the matching column-level `GRANT SELECT` for `anon`/`authenticated` (see `20260808214500_public_read_flag.sql`, ADR 0024/0025) and `service_role` grants for worker/cron writes. `claim_pending_meeting()` returns `youtube_id`; changing its return shape needs a deploy order that never lets the old worker claim a THS row it can't handle — spell out that order.
- **Board rows are data, not migrations.** Do not insert Thomaston/Union/Searsport towns or boards in a migration. Produce the SQL (towns, boards, per-board `title_pattern` regexes derived from the real title tallies in the findings file, `min_duration_seconds`, `auto_promote`) as a reviewed snippet for Andy to run, and ask how he wants it applied.
- **PR breakdown** (CLAUDE.md: one vertical slice per session). Suggested: PR1 docs + expand migration; PR2 worker extraction by source; PR3 cron THS discovery; PR4 web HLS player. Stop for review after each PR.

## Step 2 — Worker extraction by source (`apps/worker`)

- `run.ts` calls `extractAudio(meeting.youtube_id, …)`; `claim.ts`, `summarize.ts` carry `youtube_id`. Branch on source. YouTube path unchanged (proxy, yt-dlp, retries).
- THS path: `ffmpeg` reads the stored HLS URL directly and writes mono 24 kbps opus using the existing `buildTranscodeArgs` settings — **no intermediate video file on disk** (meetings are up to ~2.4 GB of video). No proxy.
- If the stored HLS URL 404s at extract time, re-scrape the `stream.php` page once for a fresh URL before failing.
- Failures go through the existing fail path; no automatic retry of `failed` meetings (CLAUDE.md §7).
- Tests: arg builders and the HLS-URL scraper against **real saved fixtures** (trimmed copies of the three archive pages and one stream page — not hand-written HTML).

## Step 3 — Cron discovery (`apps/worker-cron`)

- For each board with a THS source: fetch the town archive page once per run (one request per town, not per board — boards share a town page), parse rows, apply `boards.ingest_since_days` and the board's `title_pattern` as today.
- For each new matching row: fetch its `stream.php` page, extract the meeting HLS URL (excluding `sample.mp4`), fetch the chunklist, and only insert the meeting if the stream exists (200) — skip 404 rows; the next hourly run picks them up. Store duration from summed `#EXTINF`.
- Meeting date: parse from the row's "Month DD, YYYY" (EST); reuse/extend `meeting-date.ts` rather than writing a second parser.
- **Zod-validate every scraped value** (title, date, ids, URLs, playlist durations) — scraped HTML is untrusted external input (CLAUDE.md §2, §6). A layout change on THS must fail loudly in logs, not insert garbage.
- Generic User-Agent; no personal or project identifiers in requests.

## Step 4 — Reader (`apps/web`)

- `meeting-player.tsx` and `page.tsx` are YouTube-only (`YouTubeEmbed`, `youtubeId`, "Watch the full meeting on YouTube"). Add an HLS player for THS meetings behind the same `MeetingPlayer` context so agenda play buttons and search-result `#segment-` links seek the same way.
- hls.js is a **new dependency**: justify it in the PR description, load it only on THS meeting pages (dynamic import), and use native HLS where the browser supports it (Safari). Client component needs the `// client:` comment.
- Seeking: set `currentTime` to the segment start; document why this differs from the YouTube remount pattern in `apps/web/CLAUDE.md` §5.
- "Watch the full meeting" links to the THS `stream.php` page for THS meetings.

## Step 5 — Dead-stream handling

When the HLS manifest fails to load (retention expiry, takedown), show a clear "source video no longer available on Town Hall Streams" state with the timestamp still printed next to each excerpt — mirror the existing YouTube B3 `onError` fallback (`youtube-error.ts`) rather than inventing a second pattern. Transcript, summary and excerpts stay readable.

## Ground Rules

- Don't put tenant data in migrations, don't edit merged migrations, don't run `supabase db push --linked` (CLAUDE.md §6).
- Don't touch Vimeo, Telvue, or Swagit.
- Before declaring any PR done: `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`, with output shown.
- If any Phase 0 fact turns out wrong when you hit the real pages (layout, URL shape, CORS), stop and report rather than adapting silently.

## Deliverables

- Step 0 result (exact command, output, date).
- Approved plan, then one PR per slice in the order above, each with a description that lists migrations, deploy order, new dependencies with justification, and test evidence.
- The board-seed SQL snippet for Andy, unapplied.
