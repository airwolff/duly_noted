# SPEC.md — Stage 1: Foundation and Stack

## Deployment topology

Four surfaces:

- **Cloudflare Pages** — Next.js (App Router) web app at `dulynoted.report`. Stateless. Reader UI and admin UI. No webhook receivers, no long-running compute.
- **Supabase (Free plan)** — Postgres (data, RLS, pgvector), Auth (email + password, magic-link fallback; ADR 0028), Storage (audio + transcript artifacts), and Edge Functions (Deno runtime) for vendor webhook receivers and user-facing API endpoints (e.g. search).
- **Render** — `apps/worker` Background Worker (Starter, $7/mo) running the ingestion and pipeline state machine; `apps/worker-cron` Cron Job ($1/mo) discovering new YouTube uploads and new Town Hall Streams archive rows hourly (ADR 0026).
- **AssemblyAI** — managed ASR vendor, Universal-3 Pro tier. Receives signed Supabase Storage URLs; calls back to a Supabase Edge Function on completion.
- **OpenAI** — embedding-model vendor (`text-embedding-3-small`, 1536 dims). Called from `apps/worker` for index-time embedding generation; called from `supabase/functions/search` for query-time embedding generation. Not called from the web app.

Postgres is the queue. The Render worker advances meeting state by polling rows on `meetings.status`; no Redis, SQS, or external queue at v1.

## Background job architecture

State machine on `meetings.status`:

```
discovered → pending → extracting → transcribing → segmenting → summarizing → embedding → published
                                                                                       ↘  failed
```

The `review` enum slot is reserved for the future operator review UI slice (Backlog B4) and slots between `embedding` and `published` in the enum ordering; the pipeline never writes `review` at v1. Because nothing claims it, an operator may park a row there by hand to take it off the reader without deleting it (used for a Planning Board video misfiled under Select Board).

- **Cron Job** writes new `discovered` rows from YouTube Data API responses, filtered by per-board `ingest_since_days` horizon (default 365), then auto-promotes to `pending` based on per-board title pattern + minimum duration.
- **Worker** picks up `pending` rows with `SELECT ... FOR UPDATE SKIP LOCKED`, runs `yt-dlp` to extract audio, uploads to Supabase Storage, submits a signed Storage URL to AssemblyAI, and parks the row at `transcribing`.
- **Supabase Edge Function** (`asr-webhook`) receives the AssemblyAI callback, verifies the `X-DulyNoted-Webhook` auth header, fetches the full transcript JSON from AssemblyAI, writes the artifact to Storage, advances state to `segmenting`. It holds `ASR_VENDOR_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, as the worker does (see the secrets matrix). Vendor webhook receivers run as Edge Functions, never in `apps/web` (CLAUDE.md §6).
- **Worker** picks up `segmenting` rows, runs the LLM segmentation pass, advances to `summarizing`. Picks up `summarizing` rows, runs the meeting-summary pass, advances to `embedding`. Picks up `embedding` rows, generates per-segment embeddings via OpenAI, advances to `published`.

Failure semantics: any step that errors writes `status = 'failed'`, a `last_error` field, and `failed_at`; the worker re-polls `failed` rows only on manual reset (no automatic retry storms). A worker writes `failed` only while the row is still in the in-flight status it claimed; a row that moved on meanwhile (reset by hand, or taken by another worker) is logged as `lost` and left as it is, and the extract step checks that its move to `transcribing` actually landed, since AssemblyAI is already paid by then. Worker invocations are idempotent — picking up the same row twice never double-charges any vendor or double-writes a segment or embedding.

Stuck rows: a worker stopped mid-step (deploy, crash, restart) leaves its row in an in-flight status that nothing claims, and an AssemblyAI callback can fail to arrive. Before a poll, at most every 15 minutes, the worker calls `reap_stale_meetings()`. It fails rows with no progress for 60 minutes in `extracting`, `chaptering`, `summarizing_inflight` or `embedding_inflight`, and for 12 hours in `transcribing`, with a `last_error` naming the stuck status. Recovery is the usual manual reset. On deploy, Render gives the worker up to 300 seconds (`maxShutdownDelaySeconds` in `render.yaml`) to finish its current step before stopping it.

Transient inflight states (`chaptering`, `summarizing_inflight`, `embedding_inflight`) provide the claim/complete semaphore for each LLM- or embedding-call stage. They are implementation detail; the diagram above shows only the public states.

## Repo structure

Monorepo, pnpm workspaces.

```
duly-noted/
├── apps/
│   ├── web/            # Next.js 14+ App Router → Cloudflare Pages
│   ├── worker/         # Node/TS Background Worker → Render (custom Dockerfile)
│   └── worker-cron/    # Node/TS Cron Job → Render
├── packages/
│   ├── db/             # Supabase types, client factories, migrations
│   └── shared/         # Domain types, prompt templates, segmentation schemas
├── supabase/
│   ├── migrations/     # SQL migrations
│   ├── functions/      # Edge Functions (Deno) — vendor webhook receivers, user-facing API
│   ├── seed.sql        # Local + smoke-test seed data
│   └── config.toml
├── .github/workflows/  # CI
├── pnpm-workspace.yaml
├── package.json
└── CLAUDE.md
```

Turborepo is **not** added at v1. Migration path is documented and ~30 minutes when CI runtime warrants it.

## Environment and secrets

Source of truth: Dashlane vault. No secrets in any repo.

> **Matrix scope:** This table documents the _target v1 topology_ — the full
> set of keys each surface will require when all stages are complete. Keys are
> added to a surface's Zod env schema only in the slice that introduces the
> consuming code. `ANTHROPIC_API_KEY` enters the worker's Zod env schema in
> Slice 3 (segmentation pipeline; see Stage 4 below) and is reused in Slice 4
> (summarization; see Stage 6 below) without further env changes.
> `OPENAI_API_KEY` enters the worker's Zod env schema and the Edge Function's
> env in Slice 6 (embedding pipeline + search query embedding; see Stage 9 below).

Per-surface secret list:

| Secret                          | Cloudflare Pages | Render Worker | Render Cron | Supabase Edge Function  |
| ------------------------------- | ---------------- | ------------- | ----------- | ----------------------- |
| `SUPABASE_URL`                  | —                | yes           | yes         | yes (built-in)          |
| `NEXT_PUBLIC_SUPABASE_URL`      | yes              | —             | —           | —                       |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes              | —             | —           | —                       |
| `SUPABASE_SERVICE_ROLE_KEY`     | —                | yes           | yes         | yes (built-in)          |
| `YOUTUBE_API_KEY`               | —                | —             | yes         | —                       |
| `ASR_VENDOR_API_KEY`            | —                | yes           | —           | yes (`asr-webhook`)     |
| `ANTHROPIC_API_KEY`             | —                | yes (Slice 3) | —           | —                       |
| `OPENAI_API_KEY`                | —                | yes (Slice 6) | —           | yes (`search`, Slice 6) |
| `ASR_WEBHOOK_SECRET`            | —                | yes           | —           | yes (`asr-webhook`)     |
| `YT_DLP_PROXY_URL`              | —                | yes           | —           | —                       |

`ASR_WEBHOOK_SECRET` is set on the Render worker (which injects it as the `webhook_auth_header_value` in AssemblyAI submit calls) and on the Supabase Edge Function (which verifies the inbound `X-DulyNoted-Webhook` header against it). Cloudflare Pages does not touch the webhook flow.

`OPENAI_API_KEY` is set on the Render worker (which uses it for per-segment embedding generation during the `embedding` pipeline stage) and on the `search` Edge Function (which uses it for query-time embedding generation for readers, signed in or not). Cloudflare Pages does not hold it; the web app calls the `search` Edge Function and never the OpenAI API directly.

`YT_DLP_PROXY_URL` is the residential proxy for YouTube extraction (ADR 0019), held by the worker only. The env schema treats it as optional, but in production every YouTube extraction fails without it. THS never uses it.

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are exposed automatically inside Edge Functions via `Deno.env.get('SUPABASE_URL')` and `Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')`; no manual secret-set required for those two.

Town Hall Streams ingestion (ADR 0026) adds no secret: THS discovery and extraction use public pages and playlists with no key, and no proxy.

Every app validates its env at startup with Zod and fails loudly. `.env.example` is checked in with placeholders and kept in sync as new keys are added. `.env.local` is gitignored.

## CI/CD

- **Cloudflare Pages**: git integration on `main`. Preview deploys on PRs serve as the only non-prod environment.
- **Render Worker + Cron**: git integration on `main`. Both services redeploy on any push to `main`; path-based deploy filtering is not configured. Acceptable at v1 — Render Starter bills monthly, not per-deploy, and worker-cron's scheduled invocation absorbs mid-deploy restarts. The worker uses a custom `apps/worker/Dockerfile` (yt-dlp + ffmpeg).
- **Supabase Edge Functions**: the Deploy Edge Functions workflow runs after Migrate succeeds on `main`, from the commit Migrate applied, so a function never goes live ahead of the schema it calls. One deploy runs at a time. Each function deploys with `supabase functions deploy <name> --use-api`, which bundles the files it imports from `packages/shared`. Secrets set out-of-band via `supabase secrets set`.
- **GitHub Actions** runs on every PR: install (frozen lockfile), typecheck, lint, test and format check across workspaces (`build`); database and pipeline end-to-end tests against a local Supabase stack, plus checks that local privileges match cloud (`db-tests`); `deno check`, lint and test for every Edge Function (`edge-functions`); and a check that every function has a deploy step (`functions-deploy-coverage`).
- **Migrations**: Supabase CLI run from a GitHub Action on merge to `main`, one run at a time, in parallel with Render's auto-deploy. Migrations are forward-only and must be backwards-compatible with the previously deployed worker — additive changes (new columns, new tables, new indexes) deploy ahead of the code that reads them; destructive changes (drop column, drop table, narrow constraint) follow the expand/contract pattern across multiple deploys, with the destructive step landing only after no running code references the old structure. With backwards-compatibility as the substantive guarantee, the migrate workflow's parallelism with Render's auto-deploy is acceptable: the worker tolerates a brief window where new code runs against the pre-migration schema (additive case) or where post-migration schema is read by old code (destructive case, mid-expand). Rollback is by writing a forward migration that undoes. Tightening to enforced migration-before-deploy ordering (deploy hook, concurrency gate, or worker-side migration-version check) is a Slice 2 concern only if a specific change cannot be expressed as a backwards-compatible step.
- **Branch strategy**: trunk-based on `main`. No `develop`, no `staging`.

## Fixed cost (Stage 1 surface)

| Line                               | Monthly | Annual    |
| ---------------------------------- | ------- | --------- |
| Cloudflare Pages                   | $0      | $0        |
| Supabase (Free plan)               | $0      | $0        |
| Render Background Worker (Starter) | $7      | $84       |
| Render Cron Job                    | ~$1     | ~$12      |
| Domain (dulynoted.report)          | ~$1     | ~$12      |
| **Total fixed**                    | **~$9** | **~$108** |

**Supabase plan.** Production runs on the Free plan, by decision (2026-12-11: stay on Free as long as possible). Its limits shape the design:

- **50 MB per-file Storage upload limit.** The worker's audio transcode is sized to it: about 4 hours of audio fits (Stage 3).
- **Pause after a week of inactivity.** The worker's poll loop and the hourly cron keep the project active. If both are suspended for a week, it can pause.
- **No daily backups**, which are a Pro feature.
- **No leaked-password protection** for Auth, also Pro (ADR 0028).

Moving to Pro adds $25/month ($300/year) and is a cost-model change (CLAUDE.md §6).

Variable cost (ASR, LLM, embeddings, egress) is set in Stages 2, 3 (THS bandwidth), 4, 6, 9.

## Changelog note for KB

`kb_civic-sunlight-mvp-cost-model_2026-04-29_v1.xml` is built on a Vercel + Supabase Pro assumption. The Stage 1 decision moves hosting to Cloudflare Pages and adds a Render line. Net annual fixed cost moved from ~$540/yr to ~$408/yr on Supabase Pro, and is ~$108/yr on the Free plan production runs on. The model's CONFLICT-06 (Vercel ToS) and SS-03 are no longer load-bearing. CONFLICT-07 (inactivity pause) still binds: it is a Free-plan behavior (see Supabase plan above). The cost model file remains the authoritative reference for ASR and LLM lines, with the additional ASR-vendor binding established in Stage 2 and the embedding-vendor binding established in Stage 9.

**Locked decisions:** see ADR 0001 (Render Background Worker for the pipeline) and ADRs 0002–0007 for the remaining Stage 1 decisions.

**Open items inherited by later stages:**

- ~~Stage 2: ASR vendor selection~~ — closed in Stage 2 below.
- ~~Stage 3: audio extraction path~~ — closed in Stage 3 below.
- ~~Stage 4: segmentation methodology~~ — closed in Stage 4 below.
- ~~Operator review step inclusion sets the `review` state semantics.~~ — closed: v1 auto-advances `summarizing → embedding → published` directly (Slice 6). Operator review gate deferred (Backlog B4).
- Stage 5: full DDL for `meetings.status` enum, including index and constraint design (pass 2). Slice 2/3/4/6 deltas in Stage 5 below cover the ingest+segmentation+summarization+search-load-bearing subset; pass 2 still pending.

---

# Stage 2 — ASR vendor

**Vendor: AssemblyAI Universal-3 Pro.** $0.21/hr at 2026-05 list pricing, diarization included in base rate. English-primary; six-language support sufficient for US municipal meetings. Universal-3 Pro selected over Universal-2 ($0.15/hr) for accent, rare-word, and alphanumeric accuracy. The $0.06/hr premium is acceptable cost for the quality delta.

**ToS posture.** AssemblyAI ToS §4.3 grants AssemblyAI a license to train on customer audio with plan-conditional opt-out. Opt-out is by email request to `data-opt-out@assemblyai.com` from the account-tied address; written confirmation establishes the forward-looking effective timestamp. Confirmation must land before the first ASR submission of any kind, including dev/testing.

- Opt-out request sent: 2026-05-07
- Opt-out confirmation received: pending — update this line with the confirmation date when received

**Submit pattern.** Async with webhook callback, called from `apps/worker`:

- `POST https://api.assemblyai.com/v2/transcript`
- Body: `{ audio_url, speaker_labels: true, speech_models: ['universal-3-pro'], webhook_url, webhook_auth_header_name: "X-DulyNoted-Webhook", webhook_auth_header_value: ASR_WEBHOOK_SECRET }`. Required by AssemblyAI's current API; submits without `speech_models` return 400 with `"speech_models" must be a non-empty list`.
- `audio_url` is a Supabase Storage signed URL with 1-hour TTL
- `webhook_url` points at the Supabase Edge Function: `https://{project-ref}.supabase.co/functions/v1/asr-webhook`
- `auto_chapters` is **disabled**. Known SINGLE-SOURCE risk of silent 500s on Universal-3 Pro; chapter generation is downstream Stage 4 work using our own LLM pipeline.
- Other premium add-ons (`sentiment_analysis`, `content_safety`, `iab_categories`, vendor-side `summarization`) are also disabled at v1.

The submit response contains `transcript_id`. The worker writes this to `meetings.asr_transcript_id` and parks the row at `transcribing`.

**Webhook flow** (`supabase/functions/asr-webhook/handler.ts`, served by `index.ts`):

1. Verify `X-DulyNoted-Webhook` header against `ASR_WEBHOOK_SECRET`. Return 401 if mismatch; do not log payload.
2. Parse JSON body: `{ transcript_id, status }`.
3. `SELECT id, status FROM meetings WHERE asr_transcript_id = $1`. If no row found, log and return 200 (stale or duplicate delivery). If status is not `transcribing`, return 200 (idempotency — already processed).
4. If AssemblyAI status is not `completed`, set `meetings.status = 'failed'`, `last_error = payload error message`, `failed_at = now()`, return 200.
5. Fetch full transcript JSON: `GET https://api.assemblyai.com/v2/transcript/{transcript_id}` with `Authorization: Bearer {ASR_VENDOR_API_KEY}`.
6. Upload to Storage at `meetings/{meeting_id}/transcript.json` (private bucket `meeting-artifacts`).
7. `UPDATE meetings SET transcript_url = $1, status = 'segmenting', updated_at = now() WHERE id = $2 AND status = 'transcribing'`. The conditional `WHERE` preserves idempotency under duplicate webhook delivery.
8. Return 200.

The public internet can reach `apps/web` and the four Edge Functions (`asr-webhook`, `search`, `invite-user`, `cancel-invitation`). asr-webhook must validate the auth header before any side effect.

**Cost expectation at v1 scale.** Lincolnville Select Board meets ~24×/year. At ~2 hr/meeting, ~48 hr/year ≈ $10/year ASR variable cost. **Measured 2026-12-14:** 1.47 hr billed $0.34 (about $0.23/hr; `17ca2eb0`). Bounded.

**Locked decisions:** see ADRs 0008–0010.

---

# Stage 3 — Audio extraction + cron discovery

**Path: yt-dlp invoking the YouTube backend, executed in `apps/worker`.** Class A (caption-track retrieval) is closed off — YouTube API ToS classifies `captions.download` as channel-owner-OAuth-gated, and the 30-day data retention rule is incompatible with a permanent transcript archive. yt-dlp for _audio_ extraction (then ASR via Stage 2) is the surviving path.

**Container.** `apps/worker/Dockerfile` is a custom image based on `node:24-bookworm-slim` with:

- `apt-get install -y ffmpeg ca-certificates curl`
- yt-dlp installed as a static binary downloaded to `/usr/local/bin/yt-dlp` and made executable; version pinned via build arg
- ffmpeg from Debian bookworm's package. The base image is the `node:24-bookworm-slim` tag, not a digest, and the apt package is unversioned, so a rebuild can pick up Debian point releases of both. Only yt-dlp and Deno are pinned, each by build arg.
- Deno installed as a static binary (yt-dlp's YouTube extractor needs a JavaScript runtime, ADR 0019); version pinned via build arg

**Extraction command.** `yt-dlp -f 'worstaudio[acodec=opus][format_note*=original]/worstaudio[format_note*=original]/worstaudio[acodec=opus]/worstaudio' -x --audio-format opus -o '{path}' '{youtube_url}'`. The format selector takes YouTube's smallest audio stream (~50 kbps opus, ~22 MB/hour) rather than yt-dlp's default `bestaudio` (~130 kbps, ~58 MB/hour): extraction runs through the per-GB residential proxy (ADR 0019), and long meetings at full bitrate were slow enough to fail partway. Speech transcribes fine at 50 kbps. The worker then re-encodes with `ffmpeg -ac 1 -c:a libopus -b:a 24k -vbr constrained -application voip` (~11 MB/hour) because the Supabase project is on the Free plan, whose 50 MB per-file Storage upload limit is fixed; at ~22 MB/hour, meetings over ~2.2 hours failed upload. About 4 hours fits. AssemblyAI accepts opus natively.

**Original audio track and language guard.** YouTube auto-dubbing adds translated audio tracks, and a bare `worstaudio` can pick one. The format selector therefore prefers the original track (`format_note` contains "original") and falls back to the unfiltered pair. Coverage is English-language meetings, so segmentation refuses any transcript whose AssemblyAI `language_code` is present and does not start with `en` before any LLM call; the meeting is marked `failed` with the detected language in its error.

**Storage.** Bucket `meeting-artifacts`, private. Path `meetings/{meeting_id}/audio.opus`. Audio retained indefinitely at v1; deletion policy revisited when storage cost lands as a real line item.

**Cron discovery quota pattern (per board, per scan):**

- Compute uploads playlist ID by string substitution: `UC{rest}` → `UU{rest}`. Documented YouTube convention; no `channels.list` call needed at scan time.
- `playlistItems.list?playlistId={uploadsId}&part=snippet&maxResults=10` — 1 unit
- For each item in the response, parse `snippet.publishedAt` (RFC 3339 datetime) and compare against the per-board cutoff `now() - boards.ingest_since_days`. Items older than the cutoff are skipped. Because `playlistItems.list` orders the uploads playlist most-recent-first by YouTube convention, pagination short-circuits the moment a stale item appears — subsequent pages would be entirely stale and the `nextPageToken` is discarded for the remainder of this scan.
- `videos.list?id={comma-separated-new-ids}&part=contentDetails,snippet` — 1 unit, batched up to 50 IDs (called only against items that passed the horizon filter)
- Total: 2 quota units per board scan, regardless of how many videos are returned (within batch limits)
- `search.list` is **forbidden** (100 units/call)

Cron schedule: hourly (`0 * * * *`). Lincolnville Select Board meets monthly; hourly is overkill but predictable and cheap.

**Auto-promotion `discovered → pending`.** Per-board rule: cron INSERTs new rows at `status = 'discovered'` (only for items inside the per-board `ingest_since_days` horizon) with title and `duration_seconds`, then updates to `pending` where:

```sql
status = 'discovered'
AND boards.auto_promote
AND duration_seconds >= boards.min_duration_seconds
AND title ~* boards.title_pattern
```

**Refreshing live-stream rows.** A video found while still live has no final duration yet (0 or null), so it can't pass `min_duration_seconds`. Each scan re-reads such rows that are still `discovered` and in the scanned window, and writes back the `title`, `meeting_date` and `duration_seconds` from `videos.list` once the stream has ended. The UPDATE repeats the `status = 'discovered'` predicate, so a row the worker has claimed is left alone. The refresh ids share the `videos.list` batches with new ids (1 unit per call of up to 50 ids), so the scan stays at about 2 units.

`boards.auto_promote` (default true) is the per-board off switch. With it false the cron still catalogs videos at `discovered` (YouTube quota only, no vendor cost) and a meeting enters the pipeline only when an operator sets it to `pending`. This is how the demo set is held to hand-picked meetings.

For Lincolnville Select Board:

- `title_pattern = 'select board'`
- `min_duration_seconds = 600`
- `ingest_since_days = 365` (default)

Town Meeting and Planning Board content on the same channel are separate board entities with their own patterns when added; each can carry its own `ingest_since_days` for cases like historical-reconstruction onboarding. Discovery inserts only playlist items whose title matches the board's `title_pattern` (case-insensitive, mirroring `~*`; patterns stay within the regex subset JS and Postgres share), so sibling boards on one channel each receive their own videos. A board with no pattern receives every video on the channel.

**Failure modes.**

- yt-dlp version drift: pinned in Dockerfile via build arg. Bumps are intentional commits.
- YouTube anti-bot throttling: YouTube answers requests from Render's datacenter IPs with HTTP 429 and a bot check, so every extraction goes through the residential proxy (`YT_DLP_PROXY_URL`, ADR 0019). The proxy URL pins one exit IP for the whole yt-dlp run, because YouTube binds each media URL to the IP that requested it. A blocked attempt retries on a fresh proxy session, up to 3 attempts, before the row fails.
- Video unavailable / private / removed: `meetings.status = 'failed'`, `last_error` records yt-dlp stderr, manual reset required.
- AssemblyAI submission rejected: same handling — `status = 'failed'`, vendor error in `last_error`.

**Locked decisions:** see ADRs 0011–0013. ADR 0019 covers the residential-proxy egress path layered on top of the yt-dlp extraction decision.

## Town Hall Streams source (ADR 0026)

Thomaston, Union and Searsport publish on Town Hall Streams (THS), not YouTube. THS has no API, RSS or pagination; each town has one server-rendered archive page. A meeting's row in `meetings` carries `source = 'ths'` and the THS identity columns instead of `youtube_id` (see "THS source schema deltas" under Stage 5).

**Discovery (worker-cron, hourly, same run as YouTube).** Per THS location, not per board:

- `GET https://townhallstreams.com/town.php?id={boards.ths_location_id}`: one request per location per run, shared by every board on that location.
- Parse each archive row (`stream.php?location_id=L&id=N`, title, "Month DD, YYYY - … (EST)"). The "(EST)" label is static, so only the date is used, parsed by the existing `meeting-date.ts` text parser. Every scraped value is Zod-validated. A page that has stream links but yields no valid rows (a layout change) throws and inserts nothing.
- Skip rows dated after today (America/New_York) without a request.
- Assign each remaining row to the first board, in `created_at` order, whose `title_pattern` matches and whose `ingest_since_days` horizon covers the row's date. Drop rows already in `meetings`.
- For each new row, up to 20 per location per run:
  1. `GET` the `stream.php` page and extract the master playlist URL. Skip the `sample.mp4` placeholder and normalise an explicit `:443`.
  2. `GET` the master playlist. A 404 means no recording yet; skip it, and a later run picks it up.
  3. Check the chunklist URL the master points to (https, the THS CDN host, the THS VOD path shape, ending `.m3u8`; `thsChunklistUrlSchema`, audit 2026-12-11 F11). A mismatch throws before the request. Then `GET` the chunklist and require `#EXT-X-ENDLIST`.
  4. Insert at `status = 'discovered'` with `duration_seconds` = the sum of `#EXTINF`.
- `auto_promote_for_board()` then applies unchanged.
- Requests use a generic User-Agent with no project or personal identifiers.

**Extraction (worker).** `claim_pending_meeting_v2()` returns `source`. For THS, ffmpeg reads the stored master playlist directly, using the same transcode arguments as YouTube audio, mono 24 kbps opus at ~11 MB/hour:

```
ffmpeg -nostdin -rw_timeout 30000000 -i '{ths_hls_url}' -vn -ac 1 -c:a libopus -b:a 24k -vbr constrained -application voip '{path}'
```

There's no intermediate video file, no yt-dlp (the pinned yt-dlp has no THS extractor and its generic extractor picks the wrong URL) and no proxy. If the stored URL returns 404, the worker re-scrapes `ths_page_url` once and retries with the fresh URL before failing through the normal fail path.

**Failure modes (THS).**

- **Recording not yet available (404):** discovery skips it and a later hourly run retries.
- **Stored URL changed (404 at extract time):** one re-scrape, then `failed` with `last_error`, and a manual reset (no automatic retry).
- **Retention expiry or takedown:** after publication the reader shows a "no longer available on Town Hall Streams" state (Stage 8). Before extraction, the meeting fails like the case above.
- **Archive layout change:** the cron run throws for that location and inserts nothing. Other locations and YouTube boards still run.
- **THS blocks datacenter IPs:** extraction and discovery fail. The proxy is not a fallback; routing THS through it is a cost-model decision (full-video pulls at per-GB rates).

**Cost expectation (THS).** No new vendor and no new secret. ASR and LLM cost per meeting are the same as YouTube.

Each extraction downloads the full muxed video (THS offers no audio-only rendition) to produce the opus file: about 0.5–1.2 GB for a recent meeting, up to 2.4 GB for older high-bitrate Union recordings. These downloads go direct, never through the per-GB residential proxy.

Render bandwidth: Render's bandwidth page (render.com/docs/outbound-bandwidth, read 2026-12-02) lists inbound traffic as unbilled. It also lists "service-initiated" traffic as billed. Its stated rates are 5 GB/month included on Hobby and 25 GB on Pro, then $0.15/GB.

The page doesn't say which rule covers the response bytes of a download the worker starts:

- **Worst case**, if they count: about $0.08–0.18 per recent meeting once past the allowance. At three Select Boards' ~6 meetings/month, that's roughly $1/month.
- **How to confirm:** after the first THS extraction, check the worker's Outbound Bandwidth metric, which Render breaks out by traffic type.

---

# Stage 4 — Segmentation

**Method.** Three-step LLM pipeline adapted from Oberoi's March 2024 baseline (citymeetings.nyc).

- **Step 1 — marker extraction.** Sequential transcript chunks (~8K tokens each) processed independently. LLM identifies start markers of one of the five marker types defined below, returning the T-token of the first sentence of each.
- **Step 2 — chapter boundary determination.** Chapters are contiguous: each ends where the next begins, so step 2 runs only for the last chapter, whose end has no following marker. The LLM is given that marker plus the transcript to the end and returns the T-token of the chapter's last sentence. Gaps between segments used to hold motions and vote results (audit 2026-12-18).
- **Step 3 — title and description generation.** Per chapter, LLM produces a marker-type-conditioned title and a 1–2 sentence description. It also sees `STEP_3_CONTEXT_BEFORE` and `STEP_3_CONTEXT_AFTER` (3 each) transcript lines around the chapter, labelled as not part of it.

Single-pass per chunk, per marker, per chapter, with no multi-LLM consensus. Multi-LLM consensus and claim grounding are explicit v2 deferrals (CLAUDE.md §7). The pipeline retries schema-valid output in one case only: the retry gate below (ADR 0014, amendment 2026-12-18).

**Speaker map.** Before step 1, one LLM call over the whole transcript proposes identities for diarization letters, each with quoted evidence. Code (`verifySpeakerMap`, `packages/shared/src/segmentation/speaker-map.ts`) accepts an identity only from a self-introduction or from a call-on immediately followed by that speaker; a wrong identity is worse than a bare letter. Verified identities appear only in the prompt lines ("A (Town Manager):"). The published `transcript_text` and `transcript_excerpt` stay letter-labelled. A failed call falls back to no identities. This is not multi-LLM consensus: it answers a different question, and the checking is done in code.

**Executive-session redaction.** Executive-session utterances are replaced with a placeholder before any LLM call (logged as `exec-session-redacted`).

**Marker de-duplication.** When step 1 puts two markers on one line, the type earliest in `MARKER_PRIORITY` wins (`AGENDA_ITEM`, `PUBLIC_COMMENT`, `VOTE`, `DISCUSSION`, `PROCEDURE`).

**Re-split.** A chapter longer than `LONG_CHAPTER_SECONDS` (1800) gets one extra step-1 call over its own span, returning `DISCUSSION` markers only. If that call fails, the original chapter is kept.

**Vote-result shift.** Deterministic. When the ASR merges a vote result with the next item's opening, the non-`VOTE` marker after a `VOTE` moves one utterance later so the result stays with its vote. It tests `VOTE_RESULT_PATTERN` on the first 300 characters (`VOTE_RESULT_SCAN_CHARS`) of the utterance.

**Quality checks and retry gate.** After step 3 and after the summary (Stage 6), deterministic checks (`packages/shared/src/quality/`) flag ungrounded terms, bare speaker labels and structural problems. A chapter or summary with a `high` `ungrounded-term` flag or a `bare-speaker-label` flag is regenerated once with the problems named, and the retry is kept only if it has fewer trigger flags (logged as `quality-retry`). Structural flags do not trigger a retry. Grounding: a number missing from the source is `high` when its integer part (cents excluded) has 5 or more digits and `warn` when shorter; long numbers are matched by digits only. This reverses ADR 0014's original "no retry on schema-valid output"; see the amendment for why.

**Methodology note.** Oberoi's current (post-summer 2024) production approach is operator section-marking + AI sub-marker extraction, requiring a custom review UI. The three-step automated pipeline used here is Oberoi's earlier (March 2024) baseline, which he acknowledged as overfit to NYC City Council meetings. Small-town selectboard meetings are structurally simpler and more agenda-predictable; the automated baseline is sufficient for v1. The operator section-marking approach supersedes this when the slice that builds the operator review UI lands.

**Marker taxonomy** (`marker_type` enum, per-board tunability deferred to pass 2):

| Marker           | Meaning                                                             |
| ---------------- | ------------------------------------------------------------------- |
| `AGENDA_ITEM`    | Opening of an item from the published agenda                        |
| `PUBLIC_COMMENT` | Start of a member of the public speaking                            |
| `DISCUSSION`     | Board-member discussion of an agenda item                           |
| `VOTE`           | Explicit verbal vote on a motion                                    |
| `PROCEDURE`      | Call to order, adjournment, executive session entry/exit, roll call |

**Timestamp scheme.** `[T{integer}]` synthetic tokens (Oberoi 3/3-corroborated approach). Real timestamps from AssemblyAI's `utterances[]` array (millisecond `start` field) are replaced with sequential `[T0]`, `[T1]`, `[T2]`… tokens injected ahead of every utterance in the LLM input. An out-of-band lookup table maps T-indices back to real timestamps. The LLM is instructed to reference and return only T-tokens. This eliminates the documented hallucination class where LLMs fabricate plausible-looking timestamps not present in the transcript. Token injection logic and lookup table builder live in `packages/shared/src/segmentation/t-tokens.ts`.

**LLM.**

- Model: `claude-opus-4-7` (Anthropic flagship as of 2026-04-16).
- Tokenizer note: Opus 4.7 ships with an updated tokenizer that can produce up to ~35% more tokens for the same input text vs. Opus 4.6. Cost projections in this section are inflated accordingly.
- Adaptive thinking: requested on every call with `thinking: { type: 'adaptive' }`. Opus 4.7 thinks only when the request asks; until 2026-12-12 the worker didn't, so segmentation and summaries ran without thinking (audit 2026-12-11 Q1). The `temperature` parameter is not accepted by the API and is omitted. Effort stays at the default. `effort` (`low`, `medium`, `high`, `xhigh`, `max`) is the lever if thinking cost runs high.
- Output caps: thinking tokens count toward `max_tokens`, so each cap leaves room for them: step 1 16,000, step 2 4,096, step 3 8,192 (`apps/worker/src/pipeline/segment.ts`), summary 8,192 (`summarize.ts`). A cap is a ceiling; billing is for tokens generated. 16,000 stays under the SDK's limit of about 21,333 tokens for a non-streaming request.
- List pricing (2026-05): $5/M input, $25/M output. Prompt caching reduces cached input to $0.50/M (90% off). Batch API: 50% off both legs.
- API surface: `apps/worker` calls Anthropic SDK directly. `ANTHROPIC_API_KEY` enters the worker Zod env schema in Slice 3.

**Output enforcement.** Anthropic native structured outputs (`output_config.format` with JSON schema, GA on Opus 4.7 / Sonnet 4.6 / Sonnet 4.5 / Opus 4.5 / Haiku 4.5; the legacy beta `output_format` and `anthropic-beta: structured-outputs-2025-11-13` header are not used). The `instructor` library Oberoi used with OpenAI is not a dependency. Constrained decoding guarantees schema conformance; it does not guarantee factual accuracy. Per CLAUDE.md §6, every LLM output is also Zod-validated before any DB write. JSON schemas live in `packages/shared/src/segmentation/schemas.ts`; Zod schemas mirror them. T-token validator: rejects any returned token not present in the lookup table for the meeting under processing. Schema-level constraints not supported by Anthropic's structured outputs (`minLength`, `maxLength`, `minimum`, `maximum`, recursive schemas) live in Zod only.

**State transition.** Worker picks up `meetings.status = 'segmenting'` with `SELECT … FOR UPDATE SKIP LOCKED`, runs the three-step pipeline, writes N rows to `segments` in a single transaction with `UPDATE meetings SET status = 'summarizing'`. No operator gate at this transition.

**Failure modes.**

- LLM returns a T-token not in the lookup table: Zod validator rejects, worker writes `status = 'failed'`, `last_error` captures the offending token, manual reset required.
- Step 2 (last chapter only) returns an end token one line before the chapter's start (the model read the chapter as empty): the chapter becomes one line long, logged as `step2-coerce`. An end token any earlier fails the row.
- A chapter whose utterance timestamps round to `end_time_seconds <= start_time_seconds`: the end becomes `start_time_seconds + 1`, logged as `segment-coerce`. Both patches keep a meeting whose ASR is already paid for instead of failing it on a rounding edge.
- Step 3 title or description outside its length bounds: one correction retry with the rejection fed back to the model (`parseWithLengthRetry`, as in Stage 6), then the row fails with the actual length in `last_error`.
- Anthropic stops with `refusal` or `max_tokens`: the row fails with `last_error` `anthropic refusal (category=…): …` or `anthropic response truncated at max_tokens=N`, not a JSON parse error.
- Anthropic API timeout, 429, or 5xx: worker retries up to 3× with exponential backoff (1s, 4s, 16s), then fails the row. When the error response carries `retry-after-ms` or `retry-after` (seconds or an HTTP date), the worker waits that long instead, capped at 60 seconds.
- Empty `utterances[]` array in the transcript artifact: worker fails the row at pickup before any LLM call.
- Step 1 returns zero markers for a chunk: that chunk produces no chapters (acceptable; not a failure).
- Speaker-map call fails or its output fails validation: no identities, logged as `speaker-map-failed`; the meeting continues with letter labels.
- Re-split call fails: the original long chapter is kept, logged as `step1-resplit-failed`.
- Quality retry throws or fails validation: the original output is kept (`quality-retry ... flags_after=failed kept=original`).

**Cost change 2026-12-18 (not yet measured).** Step 2 drops from N calls to 1 per meeting, and step 3's input grows by 6 context lines per chapter. Added calls: one speaker-map call per meeting (a full-transcript read), re-split calls only for chapters over 30 minutes, and retries only for flagged chapters and summaries. The net effect on cost is not yet measured. The eval runs cost about $2.50 for 5.69 meeting-hours before the speaker map, re-split and retry gate were added; the next production re-run should measure the real figure. The figures below predate these changes and are kept as the last measurement.

**Cost expectation at v1 scale.** Lincolnville Select Board ~24 meetings/year × ~2 hr/meeting. Per-meeting estimate: ~100K input + ~15K output tokens across all three passes (after Opus 4.7 tokenizer inflation) ≈ $1.20/meeting ≈ ~$29/year. **Measured 2026-12-14**, the first meeting with adaptive thinking on (`17ca2eb0`, 88 min, 27 segments): **$0.64** in Anthropic charges for segmentation and summary together, about $0.44 per meeting-hour. That is under the token estimate, thinking included. The earlier $0.50–2 estimate for thinking alone is superseded. At ~48 meeting-hours a year: ~$21/year. Bounded.

**Locked decisions:** see ADRs 0014–0018.

---

# Stage 6 — Summarization

**Method.** Single LLM call per meeting producing a meeting-level summary. Input is the meeting's segments (title + marker_type + description + transcript_excerpt per row, ordered by `sequence_order`) plus meeting/board/town metadata. Output is one prose summary stored on the meeting row.

The chapter-level summarization Oberoi performs as a separate prompt is already covered by Stage 4 Step 3 (title + 1–2 sentence description per chapter). Stage 6 does not re-deepen those; reader UI cards consume the Stage 4 output directly. Whether per-chapter description deepening is worthwhile is unproven and deferred until reader UI testing surfaces a quality gap.

The summary input is segments-only at v1 — the handler does not open `transcript.json`. Whether transcript-aware summarization yields meaningfully better quality is an unproven hypothesis; see Backlog B5 for the eval-script approach to test both paths offline before committing to the heavier production handler.

**Hallucination guardrails.** Three layers, in priority order:

1. **Entity grounding (Oberoi pattern, adapted).** The system prompt enumerates the meeting's known entities — board name, town name, meeting title, meeting date, agenda item titles parsed from `AGENDA_ITEM` segments — and instructs the LLM to ground all claims (votes, decisions, dollar amounts, dates) in the supplied segment context only. Person-name handling is stricter at v1: the prompt instructs the LLM to use only names that appear verbatim in a segment's `transcript_excerpt`, never write a bare diarization label ("Speaker A", "A") as a person in the summary (a flagged `bare-speaker-label` triggers the retry gate), and never invent positions or titles for any speaker. Identities come only from the verified speaker map (Stage 4), which is built without a board roster; the full Oberoi pattern (KB `kb_hallucination-mitigation-summarization` C2/C3) with a roster remains Backlog B6. In production the summary does not receive speaker identities, because the map is not stored; identities reach the summary only through the chapter titles and descriptions that step 3 wrote with them.
2. **Schema enforcement.** Anthropic structured outputs constrain the response shape; Zod validates the parsed object before any DB write.
3. **Length bounds.** Zod-enforced (not in the JSON schema, since `minLength`/`maxLength` are not supported by Anthropic's structured outputs). Summary length must fall within configured min/max — out-of-bounds output triggers retry per the failure modes below, and on persistent failure the row goes to `status = 'failed'`.

Heavier post-hoc verification (RAGAS Faithfulness, claim-to-segment alignment scoring, multi-LLM consensus) stays deferred to V2 per CLAUDE.md §7.

**Methodology note.** Oberoi's documented pattern is "a separate prompt generates the meeting summary from chapters plus transcript, with human edit before publication" (KB `kb_transcript-segmentation-methodology` A2). V1 deviates on two axes: (1) segments-only input rather than chapters-plus-transcript (see B5), and (2) no human edit before publication (see B4). Both deviations are deliberate MVP scope cuts with explicit revisit triggers in the Backlog.

**LLM.**

- Model: `claude-opus-4-7`. Same model as Stage 4. Reusing the Slice 3 wiring eliminates per-stage model selection complexity at v1; cost differential vs. Sonnet 4.6 is negligible at ~24 calls/year.
- Tokenizer, pricing, adaptive thinking, structured outputs, retry/header-honoring policy: identical to Stage 4 above.

**Output enforcement.** Native structured outputs with a JSON schema for `{ summary: string }`. Zod schema mirrors it and additionally enforces length bounds. JSON + Zod schemas live in `packages/shared/src/summarization/schemas.ts`.

The prompt target and the enforced bound are deliberately different numbers **and different units**. The prompt asks for 220–280 words (`SUMMARY_TARGET_*_WORDS`); Zod allows 200–3000 characters (`SUMMARY_MIN/MAX_CHARS`). Anthropic does not honor `minLength`/`maxLength`, and a model cannot count its own characters. Production established this in two steps: with prompt and bound both at 2000, summaries landed at 2075, 2268, 2315, and 2352 and failed all four meetings; with the prompt lowered to 1200–1800 characters against a 2500 bound, the next summary came back at 2646 — _longer_ than before. A character target is not an instruction the model can follow, so output length tracks the amount of meeting rather than the stated figure.

Words are a unit the model approximates well. 220–280 words is ~1300–1700 characters, and the 3000-character bound clears the observed 2646 with margin. The worker's single correction retry (`apps/worker/src/pipeline/length-retry.ts`) covers the tail. A summary that still exceeds 3000 fails the row loudly for manual re-run; it is not silently truncated, because shortening published journalism without a human in the loop is worse than a visible failure.

The prompt also asks for two to three blank-line-separated paragraphs with a stated shape (headline outcome, then substantive items in order, then what happens next). The reader splits on blank lines and renders one `<p>` per paragraph.

**State transition.** The worker uses two RPCs paralleling Slice 3's `claim_segmenting_meeting()` / `complete_segmentation()` pair, ensuring the CLAUDE.md §6 lock-then-atomic-update rule holds across the LLM call's duration without keeping a Postgres connection open for the full call:

- `claim_summarizing_meeting()` — opens a transaction, executes `SELECT ... FOR UPDATE SKIP LOCKED` against rows at `status = 'summarizing'` (LIMIT 1), atomically updates the locked row to `status = 'summarizing_inflight'`, commits, returns the row. The transient `summarizing_inflight` state is the semaphore: once claimed, the row is invisible to other workers polling `summarizing`, so concurrent or restarted workers cannot redundantly call the LLM and double-bill Anthropic.
- `complete_summarization(meeting_id uuid, summary text)` — atomically writes the summary, sets `summary_generated_at = now()`, advances status from `summarizing_inflight` to `embedding`, with `WHERE status = 'summarizing_inflight'` providing write-side idempotency under any duplicate-call edge case.

Failure path mirrors Slice 3's: a separate UPDATE (or an `abandon_summarizing_meeting` RPC if Slice 3 has the parallel) sets `summarizing_inflight → failed` with `last_error` and `failed_at` populated.

The user-facing transition advanced by this stage is `summarizing → embedding` (handed off to Stage 9). The `summarizing_inflight` state is a transient implementation detail not shown in the §"Background job architecture" diagram, paralleling Slice 3's transient `chaptering` state.

**Failure modes.**

- Anthropic API timeout, 429, or 5xx: worker retries up to 3× with exponential backoff (1s, 4s, 16s), then fails the row. When the error response carries `retry-after-ms` or `retry-after` (seconds or an HTTP date), the worker waits that long instead, capped at 60 seconds.
- Schema-shape validation failure (Anthropic-side, expected to be impossible with structured outputs but covered defensively): Zod rejects, worker writes `status = 'failed'`, `last_error` captures the validation message, manual reset required.
- Length-bound violation: the worker re-calls once with the rejection fed back to the model (`parseWithLengthRetry`), then fails the row if the correction is also out of bounds, with `last_error` recording the actual length and the configured bounds. This is a retry of a single LLM call inside the stage, not the automatic retry of a `failed` meeting that CLAUDE.md §7 forbids.
- Empty `segments` array at pickup: worker fails the row before any LLM call. Should not occur post-Slice-3 (segmenting writes ≥1 segment or fails the row); guarded defensively because the LLM call without context produces meaningless output.
- Successful call but model-flagged refusal (rare): worker fails the row with `last_error` capturing the refusal reason.

**Cost expectation at v1 scale.** ~24 meetings/year × 1 call/meeting. Per-meeting estimate: ~10K input tokens (segment list with excerpts; well below transcript size) + ~500 output tokens (one prose summary) after tokenizer inflation ≈ $0.06/meeting ≈ ~$1.50/year. Negligible. The 2026-12-14 measurement covers this call and segmentation together: see Stage 4's cost note. A flagged summary is regenerated once (Stage 4, quality checks and retry gate), so a flagged meeting makes a second call of the same size.

**Locked decisions.** No new ADRs required at Slice 4. Stage 6 reuses Stage 4's locked decisions on model choice (ADR 0014), structured outputs surface (ADR 0018), and overall LLM-call discipline. The "v1 auto-advance with no operator gate" stance is a SPEC-level closure of an open item, not an ADR — if that stance becomes contested when Backlog B4 reopens, an ADR captures the resolution then.

---

# Stage 5 — pass 1 schema (as built)

The pre-slice scaffold ships the minimum-viable schema. Pass 2 (after Slice 2) replaces this with the full DDL: indexes beyond primary keys (including FK-side indexes — see Indexes paragraph), soft-delete columns, search columns, real RLS policies paired with the corresponding table-level GRANTs, and a `set_updated_at()` BEFORE UPDATE trigger applied to every table with an `updated_at` column.

**Tables.** Six tables, plus one connectivity-check table. RLS is enabled on every table; no business policies exist beyond an anon SELECT on `_scaffold_health` (the homepage's boot probe). Default-deny applies to everything else until pass 2.

| Table              | Purpose                                        | Notable columns                                                                                                                                                           |
| ------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_scaffold_health` | Connectivity probe seeded with `'scaffold ok'` | `id uuid pk`, `message text`, `created_at timestamptz`                                                                                                                    |
| `publications`     | Tenant root                                    | `id uuid pk`, `slug text unique`, `name text`                                                                                                                             |
| `towns`            | Geographic unit under a publication            | `id uuid pk`, `publication_id uuid fk`, unique `(publication_id, slug)`                                                                                                   |
| `boards`           | Meeting body under a town                      | `id uuid pk`, `town_id uuid fk`, unique `(town_id, slug)`                                                                                                                 |
| `meetings`         | The pipeline state row                         | `id uuid pk`, `board_id uuid fk`, `status meeting_status` (default `'discovered'`), `youtube_id text`, `meeting_date date`, `last_error text`, `created_at`, `updated_at` |
| `memberships`      | User ↔ publication join with role              | `user_id uuid → auth.users`, `publication_id uuid fk`, `role text check in ('reader','editor','admin')`, unique `(user_id, publication_id)`                               |

**Enum.** `public.meeting_status` matches the public-state portion of the state machine in §"Background job architecture": `discovered, pending, extracting, transcribing, segmenting, summarizing, embedding, review, published, failed`. Transient inflight states (`chaptering`, `summarizing_inflight`, `embedding_inflight`) are added in Slice 3, Slice 4, and Slice 6 schema deltas respectively; they are implementation detail and not shown in the documented diagram.

**Identity.** No `public.users` table. `auth.users` is canonical; `memberships.user_id` joins against it directly. A `public.profiles` table can be added in pass 2 if profile fields land on the roadmap.

**Indexes.** Only the primary keys and the `unique` constraints listed above. Postgres does not create indexes on FK referencing columns — only on the referenced (PK) side. The composite UNIQUEs on `towns` and `boards` happen to cover their FK columns as the leading column, which is incidental. FK-side indexes for `meetings.board_id`, `memberships.publication_id`, and any other referencing columns are deferred to pass 2 alongside performance-tuning indexes (status filtering, date ordering, search).

**Grants.** Supabase API access requires both RLS policies and table-level `GRANT`s for the `anon`, `authenticated`, and `service_role` roles. The scaffold migration grants SELECT on `_scaffold_health`; pass 2 grants the rest as policies are written. (Codified in the `*_grant_scaffold_health_select.sql` follow-up migration.)

## Slice 2 schema deltas

Additive, single migration file `NNNN_slice_2_ingestion_schema.sql`, backwards-compatible with the previously deployed worker.

**Boards table additions:**

- `youtube_channel_id text` (nullable; cron skips boards without one)
- `title_pattern text` (nullable; Postgres `~*` regex; cron auto-promote rule)
- `min_duration_seconds int default 0` (cron auto-promote rule)
- `auto_promote boolean not null default true` (per-board off switch for auto-promotion; added 2026-10-31)
- `ingest_since_days int not null default 365` (cron horizon; cron skips `playlistItems.list` entries with `snippet.publishedAt` older than `now() - ingest_since_days`. Per-board so historical-reconstruction boards can override without affecting steady-state.)
- `uploads_playlist_id text generated always as ('UU' || substr(youtube_channel_id, 3)) stored` (computed; eliminates a `channels.list` call per scan). Paired with `CHECK (youtube_channel_id IS NULL OR youtube_channel_id LIKE 'UC%')` so the substr() expression always operates on a valid channel id. (`replace(youtube_channel_id, 'UC', 'UU')` was the original draft; replaced because `replace()` is global and would corrupt the playlist id if `UC` ever appeared mid-string.)

**Meetings table additions:**

- `youtube_id text not null unique` — promoted to NOT NULL and UNIQUE in the Slice 2 follow-up migration (`slice_2_followup`).

  > **Constraint intent note (triaged 2026-05-07):** The Slice 2 initial
  > migration applied `UNIQUE(youtube_id)` globally. This is correct for
  > single-board v1. When a second board targets the same YouTube channel
  > (e.g., Planning Board on `@townoflincolnville`), the global constraint
  > causes the cron's upsert to silently no-op on every video already owned
  > by board #1, preventing board #2 from ever discovering its meetings. The
  > intended long-term constraint is composite: `UNIQUE(board_id, youtube_id)`,
  > accepting that the same video produces two `meetings` rows when multiple
  > boards target the same channel. A follow-up migration changes the
  > constraint when board #2 is added. See `_known-non-issues.md` NI-007
  > and audit `2026-05-07-slice-2-ingestion.md` Q1.

- `transcript_url text` (Storage path)
- `audio_url text` (Storage path)
- `asr_transcript_id text unique` (nullable; populated when worker submits)
- `duration_seconds int` (set by cron from `videos.list` response)
- `title text` (set by cron)
- `failed_at timestamptz`

**Indexes:**

- `meetings_status_idx` on `(status)` — worker poll
- `meetings_board_id_idx` on `(board_id)` — FK side

**Trigger:**

- `set_updated_at()` BEFORE UPDATE on `meetings` only. Other tables receive the trigger when a slice touches them.

**RLS on `meetings`:**

- `service_role` full access (paired with `GRANT ALL`)
- `authenticated` SELECT where `status = 'published'` (paired with `GRANT SELECT`)

  > **Pass-2 note (triaged 2026-05-07):** This policy has no tenant filter.
  > Any authenticated user can read any published meeting regardless of
  > publication membership. This is the SPEC-mandated pass-1 shape;
  > membership-aware policies are deferred to pass 2. The tenant-boundary
  > hole becomes load-bearing the moment a second publication onboards or
  > authenticated reader UI ships — whichever comes first. See
  > `_known-non-issues.md` NI-008. **Slice 5 closes NI-008**: the
  > authenticated SELECT policy on `meetings` is replaced with a
  > membership-aware version. See ## Slice 5 schema deltas below.

**Storage bucket:**

- Create `meeting-artifacts` private bucket. Service-role unrestricted; no public read; signed URLs only for vendor handoff.

Pass 2 still deferred: trigger on remaining tables, FK indexes on `memberships.publication_id`, soft-delete columns, search columns.

Slice 2 follow-up extended `service_role` SELECT grants to `publications`, `towns`, `boards` (surfaced post-audit by cron path against cloud Supabase). Slice 5 landed `authenticated` SELECT grants on `publications`, `towns`, `boards`, `meetings`, `segments`, `memberships` paired with membership-aware RLS policies (see ## Slice 5 schema deltas below). No `anon` grants on any table beyond `_scaffold_health` — the v1 reader was private at this point. ADR 0024 later added column-scoped anon reads for `public_read` publications (Stage 7), and migration `20261212130000` dropped the `_scaffold_health` anon policy and grants (audit 2026-12-11 F17).

## Slice 3 schema deltas

Additive, single migration file `NNNN_slice_3_segmentation_schema.sql`, backwards-compatible with the previously deployed worker.

**New table `segments`:**

```sql
create table public.segments (
  id                  uuid primary key default gen_random_uuid(),
  meeting_id          uuid not null references public.meetings(id) on delete cascade,
  sequence_order      int  not null,
  marker_type         text not null check (marker_type in (
                        'AGENDA_ITEM', 'PUBLIC_COMMENT', 'DISCUSSION', 'VOTE', 'PROCEDURE'
                      )),
  title               text not null,
  description         text not null,
  start_time_seconds  int  not null check (start_time_seconds >= 0),
  end_time_seconds    int  not null check (end_time_seconds > start_time_seconds),
  transcript_excerpt  text not null,
  transcript_text     text,            -- full utterance text for the item (migration 20261215120000); null until written or backfilled
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (meeting_id, sequence_order)
);
```

**Indexes.**

- `segments_meeting_id_idx` on `(meeting_id)` — FK side, reader-UI lookup.
- The unique constraint `(meeting_id, sequence_order)` covers ordered iteration; no separate index needed.

**Trigger.** `set_updated_at()` BEFORE UPDATE on `segments`.

**RLS on `segments`** — enabled in the same migration that creates the table.

- `service_role` full access, paired with `GRANT ALL ON segments TO service_role`.
- `authenticated` SELECT where the parent meeting is `published`:

  ```sql
  create policy "authenticated read segments of published meetings"
    on public.segments for select
    to authenticated
    using (exists (
      select 1 from public.meetings m
      where m.id = segments.meeting_id and m.status = 'published'
    ));
  ```

  Paired with `GRANT SELECT ON segments TO authenticated`.

  > **Pass-2 note:** Same tenant-boundary deferral as `meetings` (NI-008). Any
  > authenticated user can read any published meeting's segments regardless of
  > publication membership. Membership-aware policy lands in pass 2 alongside
  > the meetings-table membership policy. **Slice 5 closes this**: the
  > policy is replaced with a membership-aware version that joins through
  > meetings → boards → towns → memberships. See ## Slice 5 schema deltas
  > below.

**Storage bucket.** No new bucket. Segments live entirely in Postgres; no Storage artifact for segments at v1. Search columns on `segments` ship in Slice 6 (see ## Slice 6 schema deltas below).

Pass 2 still deferred from prior slices: trigger on remaining tables, FK indexes on `memberships.publication_id`, soft-delete columns.

## Slice 4 schema deltas

Additive, single migration file `NNNN_slice_4_summarization_schema.sql`, backwards-compatible with the previously deployed worker.

**Enum addition:**

```sql
alter type public.meeting_status add value 'summarizing_inflight' before 'review';
```

Transient state for the worker's claim/complete pattern (see Stage 6 §State transition), paralleling Slice 3's `chaptering`. Not shown in the §"Background job architecture" state diagram — implementation detail. Postgres 14+ permits `ALTER TYPE ADD VALUE` inside a transaction, so this lands in the same migration file as the column additions.

**Meetings table additions:**

- `summary text` (nullable; populated when summarization succeeds and the row advances out of `summarizing_inflight`)
- `summary_generated_at timestamptz` (nullable; populated in the same `UPDATE` that writes `summary`)

Both columns are nullable indefinitely — historical rows that pre-date Slice 4 (none exist in production at the time of this slice, but the constraint matters for replay) carry NULL values until re-run, and rows that fail the summarization step never receive values. NOT NULL is deferred until and unless backfill completes; no Backlog entry needed because the nullable shape is correct as-is.

**Stored procedures (RPCs).** Mirror Slice 3's claim/complete pair:

- `claim_summarizing_meeting()` — opens a transaction, `SELECT ... FOR UPDATE SKIP LOCKED` on a row at `status = 'summarizing'` (LIMIT 1), atomic UPDATE to `status = 'summarizing_inflight'`, commit, return the row. Match Slice 3's `claim_segmenting_meeting()` shape and naming convention exactly.
- `complete_summarization(meeting_id uuid, summary text)` — atomically writes `summary`, `summary_generated_at = now()`, advances status from `summarizing_inflight` to `embedding`, with `WHERE status = 'summarizing_inflight'` for write-side idempotency. Match Slice 3's `complete_segmentation()` shape. The advance target is `embedding` (Slice 6's new state) rather than `published`; this is the Slice 6 amendment to Slice 4's RPC contract.
- Failure path follows whatever pattern Slice 3 uses for failed segmentation (separate `abandon_*` RPC or inline UPDATE) — match exactly; do not introduce a new failure-path style for this stage.

**Indexes.** None added. The summary column is reader-UI-rendered, not queried. No `WHERE summary IS NOT NULL` filter is needed at the database layer (the existing `WHERE status = 'published'` policy already filters to rows that successfully completed summarization, embedding, and any future post-summary stages).

**Trigger.** `set_updated_at()` already applies to `meetings` from Slice 2; the new columns are covered.

**RLS.** No new policy at Slice 4. The existing `authenticated` SELECT-where-status-published policy on `meetings` covers the new columns. Same pass-2 tenant-boundary deferral applies (NI-008). (Slice 5 replaces that policy with a membership-aware version; the new columns inherit the replacement.)

**Storage bucket.** No new bucket. Summary lives entirely in Postgres.

Pass 2 still deferred from prior slices: trigger on remaining tables, FK indexes on `memberships.publication_id`, soft-delete columns, search columns on `segments` (shipped in Slice 6; see ## Slice 6 schema deltas below).

## Slice 5 schema deltas

Single migration file `NNNN_slice_5_reader_ui_rls.sql`, backwards-compatible with the previously deployed worker (the worker uses `service_role`, which is unaffected by these `authenticated`-scoped changes).

**Policy replacement on `meetings`.**

The existing `authenticated` SELECT-where-status-published policy on `meetings` is replaced with a membership-aware version that adds a JOIN through `boards` → `towns` → `memberships` to constrain reads to the user's publications. Strictly tighter than the prior policy; no row visible under the old policy becomes hidden incorrectly under the new one within the single configured tenant. Closes the NI-008 tenant-boundary deferral.

**New `authenticated` SELECT policies + matching GRANTs on:**

- `publications` — `id IN (SELECT publication_id FROM memberships WHERE user_id = auth.uid())`
- `towns` — `publication_id IN (SELECT publication_id FROM memberships WHERE user_id = auth.uid())`
- `boards` — JOIN through `towns` and `memberships`
- `segments` — replaces the existing published-only policy with a JOIN through `meetings` (which after the meetings-policy replacement above already enforces both `status = 'published'` and the tenant boundary, so segments inherit both gates)
- `memberships` — `user_id = auth.uid()` (flat self-row policy, required for the bootstrap hop where the reader resolves which publication a user belongs to)

Each policy is paired with `GRANT SELECT ON public.{table} TO authenticated`.

**No table-shape changes.** No new columns, no new tables, no enum changes, no new indexes. The migration is RLS + GRANT only. The worker is unaffected: it uses `service_role`, which bypasses RLS.

**Performance note.** The nested-subquery policy shape relies on FK-side indexes on `memberships.publication_id`, `towns.publication_id`, `boards.town_id`, `meetings.board_id`. The first three remain in the pass-2 deferred list (FK-side indexes were always part of pass 2); `meetings.board_id` is already indexed (Slice 2 `meetings_board_id_idx`). At v1 corpus scale (~24 meetings/year, single tenant) the unindexed JOIN cost is irrelevant. The pass-2 FK index work picks the rest up before tenant scale stresses the policy plan.

Pass 2 still deferred from prior slices: trigger on remaining tables, FK indexes on `memberships.publication_id` and other un-indexed FK-side columns, soft-delete columns. Search columns on `segments` are shipped in Slice 6 (see ## Slice 6 schema deltas below). Search columns on `meetings.summary` remain deferred; Slice 6 indexes segments only and the per-meeting summary is rendered at the top of the meeting page where any segment hit lands.

## Slice 6 schema deltas

Single migration file `NNNN_slice_6_search_schema.sql`, backwards-compatible with the previously deployed worker. Additive on `segments`; existing rows have `NULL` for the embedding column until backfilled. The lexical `search_tsv` column is generated stored, so existing rows populate automatically.

**Enum additions:**

```sql
alter type public.meeting_status add value 'embedding' before 'review';
alter type public.meeting_status add value 'embedding_inflight' before 'review';
```

`embedding` is the public-visible state advancing from `summarizing_inflight`; `embedding_inflight` is the transient claim/complete semaphore (paralleling `summarizing_inflight` and Slice 3's `chaptering`). Postgres 14+ permits `ALTER TYPE ADD VALUE` inside a transaction. The Slice 4 `complete_summarization` RPC's advance target updates from `published` to `embedding` as part of this slice (see Slice 4 schema deltas above for the amended RPC contract).

**Segments table additions:**

```sql
alter table public.segments
  add column embedding extensions.vector(1536),
  add column search_tsv tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(transcript_text, transcript_excerpt, '')), 'C')
  ) stored;
```

Weights: A on `title`, B on `description`, C on `transcript_text`, falling back to `transcript_excerpt` where it is null. The semantic arm embeds the unweighted concatenation `title || ' ' || description || ' ' || (transcript_text ?? transcript_excerpt)`, capped at 24,000 characters (`EMBEDDING_INPUT_MAX_CHARS`, margin under `text-embedding-3-small`'s 8,191-token limit); weights are a lexical-arm-only concept.

**Full-text indexing (2026-12-14).** `segments.transcript_text` holds each agenda item's full utterance text, speaker-prefixed with no T-tokens, written by worker segmentation (`transcript_excerpt` stays the short display excerpt). Migration `20261215120000` adds the column, rebuilds `search_tsv` over it and re-creates `complete_segmentation` and `claim_embedding_meeting` with the `transcript_text` key. Dropping `search_tsv` cleared its anon column grant, so the migration re-grants it. Published meetings predating the column are filled by the one-off `pnpm -F worker backfill:transcript-text`, which reads `transcript.json`, writes only `transcript_text` and `embedding`, and re-embeds.

**Indexes:**

- `segments_embedding_hnsw_idx` — `using hnsw (embedding vector_cosine_ops)` for the semantic arm. Cosine distance (`<=>`) is the query operator; OpenAI `text-embedding-3-small` returns L2-normalized vectors so inner product would produce identical ranking, but the cosine operator matches the broader pgvector convention.
- `segments_search_tsv_gin_idx` — `using gin (search_tsv)` for the lexical arm.

**Stored procedures (RPCs).** Mirror Slice 4's claim/complete pair plus a separate failure-path RPC matching whatever Slice 3 settled on:

- `claim_embedding_meeting()` — opens a transaction, `SELECT ... FOR UPDATE SKIP LOCKED` on a row at `status = 'embedding'` (LIMIT 1), atomic UPDATE to `status = 'embedding_inflight'`, commit, return the row plus its segments. Match Slice 4's `claim_summarizing_meeting()` shape; the segments JOIN is the only addition.
- `complete_embedding(meeting_id uuid, segment_embeddings jsonb)` — atomically writes per-segment embeddings, advances status from `embedding_inflight` to `published`, with `WHERE status = 'embedding_inflight'` for write-side idempotency. The `segment_embeddings` argument is shaped as `[{"segment_id": "...", "embedding": [...]}, ...]`; the RPC iterates and writes per segment in a single transaction so partial writes are impossible.
- `abandon_embedding_meeting(meeting_id uuid, error_text text)` — UPDATE from `embedding_inflight` to `failed` with `last_error` and `failed_at` set. Match Slice 3's failure-path style exactly.
- `search_segments(query_text text, query_embedding extensions.vector(1536), match_count int, full_text_weight float default 1.0, semantic_weight float default 1.0, rrf_k int default 50, p_town_slug text default null, p_board_slug text default null, p_date_from date default null, p_date_to date default null, p_marker_types text[] default null)` — returns the top `match_count` segments by Reciprocal Rank Fusion, joined to parent meetings/boards/towns/publications for display context. The RPC runs with the caller's role (no `SECURITY DEFINER`); membership-aware RLS policies on segments and joined parents gate the result set. Implementation follows the Supabase hybrid-search reference pattern with RRF formula `weight_i / (rrf_k + rank_i)` per arm, summed, ordered descending. Since migration `20261213120000` the semantic arm drops segments at cosine distance 0.75 or more (see Stage 9). Since migration `20261215130000` it takes five optional filters (town slug, board slug, inclusive meeting-date range, `marker_type` list), all null by default, applied inside both the keyword and semantic CTEs before the top-N cut; the function stays SECURITY INVOKER and the cut-off and RRF are unchanged. EXECUTE is granted to `authenticated` and, since ADR 0025, to `anon`.

**Trigger.** `set_updated_at()` already applies to `segments` from Slice 3; the new columns are covered.

**RLS.** No new policy at Slice 6. The existing membership-aware `authenticated` SELECT policy on `segments` (Slice 5) covers the new columns. The `search_segments` RPC inherits the same boundary because it runs as the calling role.

**GRANTs.** Worker reads/writes `segments.embedding` via `service_role`, already covered by Slice 3's `GRANT ALL ON segments TO service_role`. The new RPCs require `GRANT EXECUTE` to `service_role` (for the claim/complete/abandon trio) and `authenticated` (for `search_segments`).

**Storage bucket.** No new bucket.

**Pass 2 status.** Remaining deferred from prior slices: trigger on remaining tables, FK indexes on `memberships.publication_id` and other un-indexed FK-side columns, soft-delete columns, search column on `meetings.summary` (intentionally deferred — see Stage 9).

## Slice 7 schema deltas

Single migration file `NNNN_slice_7_invitations_schema.sql`, backwards-compatible with the previously deployed worker and web app. Additive: new `invitations` table, new trigger function and trigger on `auth.users`, new `resolve_pending_invitations()` RPC, and new `check_invite_conflicts(p_email text, p_publication_id uuid)` RPC (service-role only, called from the `invite-user` Edge Function). A test-only `exec_sql_unsafe(sql text)` helper lives in `supabase/seed.sql` (seed-only, never in a migration) to support the invitations test suite. No changes to `memberships`, `publications`, `towns`, `boards`, `meetings`, or `segments` shapes. No changes to existing RLS policies on those tables.

**New table `invitations`:**

```sql
create table public.invitations (
  id                   uuid primary key default gen_random_uuid(),
  email                text not null check (email = lower(email)),
  publication_id       uuid not null references public.publications(id) on delete cascade,
  role                 text not null check (role in ('reader', 'editor', 'admin')),
  invited_by_user_id   uuid references auth.users(id) on delete set null,
  created_at           timestamptz not null default now(),
  expires_at           timestamptz not null default (now() + interval '7 days'),
  accepted_at          timestamptz,
  revoked_at           timestamptz
);
```

Email is stored lowercase, enforced by CHECK. Supabase Auth has stored `auth.users.email` lowercased since gotrue PR #110 (2021), so `NEW.email` arriving in the trigger is already normalized; the CHECK is defense-in-depth.

`invited_by_user_id` is nullable to support the system-bootstrap case (Andy invites the publication operator before Andy has a membership row of his own) and uses `ON DELETE SET NULL` so audit trail of past invitations survives the inviter's removal.

`expires_at` defaults to 7 days per Makerkit's reference pattern for invitation TTLs. An invitation is "open" (pending) while `accepted_at` and `revoked_at` are both null, and it gives the person access until an admin cancels it, whatever its `expires_at` (second re-audit 2026-12-14, Q1). `expires_at` matters in two places only: `check_invite_conflicts()` stops counting an expired invitation as `invitation_pending`, and the account-creation trigger skips one. The trigger fires at invite time in practice, and `resolve_pending_invitations()` applies anything it skipped at the next sign-in.

**Indexes:**

- Partial unique index on open invitations:
  ```sql
  create unique index invitations_open_email_pub_unique_idx
    on public.invitations (email, publication_id)
    where accepted_at is null and revoked_at is null;
  ```
  Enforces "at most one open invitation per email-publication pair" without blocking re-issuance after acceptance or revocation. The `email` column is already lowercased by CHECK, so no `lower()` expression in the index.
- FK-side index on `publication_id`:
  ```sql
  create index invitations_publication_id_idx
    on public.invitations (publication_id);
  ```
  Supports the admin-aware RLS subquery and the pending-list view query keyed by publication.

**Trigger function `public.handle_new_auth_user()`:**

`SECURITY DEFINER`, owner `postgres`. The function body MUST be wrapped in `EXCEPTION WHEN OTHERS THEN RAISE WARNING ...; RETURN NEW;` per the CLAUDE.md §6 defensive-trigger rule — any unhandled exception inside an `auth.users` trigger rolls back the auth subsystem's INSERT and blocks signup with a misleading "Database error saving new user" response. Failure to perform the downstream side effect (membership resolution) is recoverable; blocked signup is not.

Function body (as amended by migration `20261212120000`, audit 2026-12-11 Q2):

1. Inserts a membership for each open invitation matching the new account: `INSERT INTO public.memberships (user_id, publication_id, role) SELECT NEW.id, publication_id, role FROM public.invitations WHERE email = lower(NEW.email) AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ON CONFLICT (user_id, publication_id) DO NOTHING`. The ON CONFLICT clause is idempotent across re-runs and tolerates a membership that already exists.
2. Leaves the invitation open. `accepted_at` records that the invitee has signed in, and `resolve_pending_invitations()` sets it at sign-in. The original Slice 7 trigger set it here, at account creation, so an invitation looked accepted before the invitee had opened the email.
3. On any exception: `RAISE WARNING 'handle_new_auth_user: failed for user_id=%, email=%, error=%', NEW.id, NEW.email, SQLERRM; RETURN NEW;`. Signup completes; the affected user lands at no-membership state; `resolve_pending_invitations()` at their sign-in creates the membership, or Andy corrects it manually.

**Trigger `on_auth_user_created`:**

```sql
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();
```

The trigger fires on every `auth.users` INSERT regardless of `email_confirmed_at` state. Membership is created before the user confirms email ownership; this is structurally safe because the user cannot authenticate (and therefore cannot read RLS-gated rows) until they complete the magic-link click that sets `email_confirmed_at`. The membership exists in advance of authentication, not before authorization.

**Stored procedure `public.resolve_pending_invitations()`:**

```sql
create function public.resolve_pending_invitations() returns int
  language plpgsql
  security definer
  set search_path = public, auth
  as $$ ... $$;
```

Reads `auth.uid()` and resolves the caller's email from `auth.users` directly (`SELECT email FROM auth.users WHERE id = auth.uid()`), not from `auth.jwt() ->> 'email'`. JWT claims are a point-in-time snapshot (up to 1-hour TTL by default); reading from `auth.users` ensures the current authoritative email is used even if the JWT has not yet refreshed after an email change. Consistent with ADR 0023 §"Why Option B over Options C and D." It does two things. It inserts a membership for each of the caller's open invitations, expired or not (`ON CONFLICT DO NOTHING`; migration `20261214180000` dropped the expiry check). Then it sets `accepted_at` on every open invitation for the caller's email whose publication the caller now has a membership in. It returns the number of invitations marked accepted.

It runs at every sign-in, from `/auth/callback` (email links), from `/login` after `signInWithPassword`, and from `AuthHashHandler` (invite and recovery links). `apps/web/src/middleware.ts` also calls it when the session cookie rotates. Each call is idempotent, logged on error, and never blocks sign-in. Besides accepting invitations, it covers an invitation to an email whose `auth.users` row already exists (no INSERT event for the trigger to fire on), such as an account created before the invitation.

**Stored procedure `public.check_invite_conflicts(p_email text, p_publication_id uuid)`:**

```sql
create function public.check_invite_conflicts(p_email text, p_publication_id uuid)
  returns text
  language sql
  security definer
  set search_path = public, auth
  as $$ ... $$;
```

Pre-flight conflict check called from the `invite-user` Edge Function before it writes anything. Returns the first that applies, in this order: `'invitation_pending'` (an open, unexpired invitation for this email and publication), `'already_member'`, `'existing_account'` (the email has an account but no membership here), `'ok'`. The `already_member` and `existing_account` branches read `auth.users`. The `already_member` branch joins `auth.users` to `memberships` on lowercased email — this is the reason for `SECURITY DEFINER`: `auth.users` is not exposed to PostgREST under `authenticated` or `service_role` via the REST API, so the conflict check cannot be expressed as two inline queries from the Edge Function. The `invitation_pending` branch reads `public.invitations` directly. Grant: `service_role` only — the function is never called from an authenticated user surface and never returns row data, only the enum-shaped status string.

**RLS on `invitations`:**

Enabled in the same migration that creates the table.

```sql
alter table public.invitations enable row level security;

create policy "service_role full access invitations"
  on public.invitations for all to service_role using (true) with check (true);

create policy "authenticated admin select invitations"
  on public.invitations for select to authenticated
  using (
    exists (
      select 1 from public.memberships m
      where m.user_id = (select auth.uid())
        and m.publication_id = invitations.publication_id
        and m.role = 'admin'
    )
  );
```

The `authenticated` SELECT policy lets admins see their own publication's invitations (for the pending-invitations list view in the admin UI). No `authenticated` policies for INSERT, UPDATE, or DELETE — all mutations flow through the `invite-user` and `cancel-invitation` Edge Functions under service_role, which re-verify the caller's admin role server-side before any write.

The `(select auth.uid())` wrapping is the documented Supabase performance optimization that hoists the function call into an initPlan, evaluated once per statement rather than once per row.

**GRANTs:**

```sql
grant all on public.invitations to service_role;
grant select on public.invitations to authenticated;
grant execute on function public.handle_new_auth_user() to supabase_auth_admin;
grant execute on function public.resolve_pending_invitations() to authenticated;
```

The grant of `handle_new_auth_user()` to `supabase_auth_admin` is required because the trigger fires under that role's identity. Without the grant, the trigger raises permission-denied and signup breaks (the failure mode the EXCEPTION wrapper specifically defends against, but the grant prevents the failure in the first place).

**`memberships.user_id` FK verification:**

Verify the existing FK `memberships.user_id → auth.users.id` has `ON DELETE CASCADE`. If not, the same migration alters it. Without cascade, deleting a user from `auth.users` (Supabase Dashboard, admin SDK) orphans the membership row and produces FK violations as "violates foreign key constraint memberships_user_id_fkey on table memberships." Widely-reported Supabase footgun.

**Storage bucket.** No new bucket.

**Pass 2 status.** No change. Remaining deferred from prior slices unchanged.

## THS source schema deltas

Migration `20261202120000_ths_source_expand.sql` (ADR 0026), backwards-compatible with the previously deployed worker, cron and web. Every new column is nullable or has a constant default. Existing rows are all YouTube rows and satisfy the new CHECKs unchanged.

**boards.**

```sql
alter table public.boards add column ths_location_id int;
-- boards_ths_location_id_positive: ths_location_id is null or > 0
-- boards_single_source: youtube_channel_id is null or ths_location_id is null
```

**meetings.**

```sql
alter table public.meetings add column source text not null default 'youtube';  -- check in ('youtube','ths')
alter table public.meetings
  add column ths_location_id int,
  add column ths_stream_id int,
  add column ths_hls_url text;                       -- scraped master playlist URL
alter table public.meetings add column ths_page_url text generated always as (
  case when ths_location_id is not null and ths_stream_id is not null
    then 'https://townhallstreams.com/stream.php?location_id=' || ths_location_id::text || '&id=' || ths_stream_id::text
  end) stored;
alter table public.meetings alter column youtube_id drop not null;
-- meetings_source_ids: youtube rows have youtube_id and no ths_*; ths rows have
--   ths_location_id, ths_stream_id and ths_hls_url and no youtube_id
-- meetings_ths_stream_unique: unique (ths_location_id, ths_stream_id)
```

`source` is text with a CHECK, not a Postgres enum, so a later source is a constraint swap. `meetings_youtube_id_unique` stays.

**RPCs.**

- **`claim_pending_meeting()`** kept its signature, security mode and grants in the expand step, but claimed only `source = 'youtube'`, so a pre-THS worker build could never claim a THS row.
- **`claim_pending_meeting_v2()`** (new, SECURITY DEFINER, service_role only) uses the same `FOR UPDATE SKIP LOCKED` claim. It returns `(id, board_id, source, youtube_id, ths_hls_url, ths_page_url, title, duration_seconds)`.
- **Contract step (done):** `20261210200000_ths_source_contract.sql` drops `claim_pending_meeting()`. It shipped after the live worker build (27d04a3, confirmed 2026-12-10) was calling v2.
- **Unchanged:** `claim_summarizing_meeting()` (its `youtube_id` is null for THS rows and unused) and `auto_promote_for_board()`.

**GRANTs.**

```sql
grant select (source, ths_hls_url, ths_page_url) on public.meetings to anon;
revoke all on function public.claim_pending_meeting_v2() from public, anon, authenticated;
grant execute on function public.claim_pending_meeting_v2() to service_role;
```

`authenticated` has table-level SELECT on `meetings` and `service_role` has ALL, so both cover the new columns. `ths_location_id` and `ths_stream_id` stay internal for anon, because `ths_page_url` carries them.

**Data, not migration.** THS towns and boards (`ths_location_id`, `title_pattern`, `min_duration_seconds`, `ingest_since_days`, `auto_promote`) are applied by hand in the SQL Editor. They go in only after the worker, cron and reader changes are live; the board rows are the on-switch.

---

# Stage 7 — auth subset (as built)

Email + password, with the magic link as the fallback for a forgotten or never-set password (ADR 0028, 2026-12-11; previously magic-link only). No OAuth at v1.

**Supabase Auth → URL Configuration.**

- **Site URL.** `https://duly-noted.pages.dev` (production Cloudflare Pages domain). Will move to `https://dulynoted.report` once the apex domain is wired in. Until DNS resolves for the apex domain, the Site URL must remain on `pages.dev` — premature switching breaks magic-link delivery (the link emails out with an unresolvable hostname).
- **Redirect URLs (allowlist).**
  - `https://duly-noted.pages.dev/auth/callback` — production
  - `https://*.duly-noted.pages.dev/auth/callback` — Cloudflare Pages preview deploys
  - `http://localhost:3000/auth/callback` — local dev

**Email provider.** Supabase's built-in SMTP at v1 (rate-limited; sufficient for the small allowlist). Custom SMTP / Resend deferred to a later stage if rate limits become a problem.

**Web env vars (Cloudflare Pages).**

| Var                             | Purpose                                    |
| ------------------------------- | ------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`      | Project URL (publishable)                  |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Anon publishable key. RLS enforces access. |

The service-role key, the ASR vendor key, the embedding vendor key (`OPENAI_API_KEY`), and the webhook secret never reach Cloudflare. Webhook receivers run on Supabase Edge Functions (Stage 2); the search query-embedding surface runs on Supabase Edge Functions (Stage 9). Cloudflare Pages env is publishable-keys-only.

**Flow (since ADR 0028).** `/login` signs in with `signInWithPassword`. Its "Email me a sign-in link" fallback is the magic-link flow below, redirecting through `/auth/callback` to `/account/password`, where a signed-in user sets a password with `updateUser` (minimum 10 characters, set in Supabase Auth and in the form). Invite emails land on the Site URL with the session in the URL fragment (implicit flow, because `inviteUserByEmail` is admin-initiated). `AuthHashHandler` in the root layout sets the session in the browser and sends invite and recovery links to `/account/password`.

**Magic-link flow.** `apps/web/src/app/login/page.tsx` calls `signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: window.location.origin + '/auth/callback' } })`. Closed signup: only emails that already have an `auth.users` row (created by `inviteUserByEmail` at invitation time) can request a magic link. Random emails entered at the login form receive a generic auth error; the form copy directs unrecognized users to contact their administrator. The user clicks the email, lands at `/auth/callback?code=…`, the route handler exchanges the code for a session via `exchangeCodeForSession`, and the Supabase cookie is written by the SSR helpers. The callback then calls `resolve_pending_invitations()`, as password sign-in and `AuthHashHandler` do (see Slice 7 schema deltas). `apps/web/src/middleware.ts` refreshes the session cookie on every non-asset request. `POST /auth/signout` clears the cookie.

**Public read, per publication (ADR 0024).** `publications.public_read boolean not null default false` opts a single publication into anonymous reading. Anon SELECT policies on `publications`, `towns`, `boards`, `meetings`, and `segments` mirror the membership-scoped authenticated policies with the membership subquery replaced by the flag; meetings keep the `status = 'published'` gate. `search_segments` is granted to `anon` and, being SECURITY INVOKER, scopes its results through the same policies. Since ADR 0027 (2026-12-11) the four public-read policies apply to `authenticated` as well, so a signed-in non-member sees a public publication exactly as a signed-out visitor does; members' access is unchanged.

The default is load-bearing: every existing and future publication is private unless someone deliberately flips the flag, so the paid, invitation-only path is what happens when nobody does anything. Turning public access off again is one `UPDATE` — no deploy, no migration. Grants to anon are column-scoped. On `meetings` they leave out `audio_url`, `asr_transcript_id`, `transcript_url`, `last_error`, `failed_at`, `ths_location_id` and `ths_stream_id`. On `boards` they leave out the ingestion settings (`youtube_channel_id`, `uploads_playlist_id`, `title_pattern`, `min_duration_seconds`, `auto_promote`, `ingest_since_days`, `ths_location_id`). `segments.search_tsv` and `segments.embedding` are granted, because `search_segments` reads them as the caller (ADR 0025); the `search_tsv` grant is re-issued in migration `20261215120000`, which rebuilt the column. Since 2026-12-12, `authenticated` holds the same column lists on `meetings` and `boards` in place of table-wide SELECT, so a signed-in reader sees no more of a meeting or board than a signed-out one (audit 2026-12-11 F10).

The signed-out root route falls through to a `public_read` publication before showing the no-access empty state, so an anonymous visitor lands on readable content rather than a dead end. Admin surfaces remain authenticated and membership-gated regardless of the flag.

Since 2026-12-15, `authenticated` also holds anon's column list on `segments` in place of table-wide SELECT (migration `20261215140000`). `segments.transcript_text`, each agenda item's full transcript text, is in neither reader role's list. Search indexes it through `search_tsv`, the worker reads it as `service_role`, and no reader selects it. The same F10 rule applies: a signed-in reader sees no more of a segment than a signed-out one. Granting it to both roles is one line if a reader surface ever needs it.

**Invitations and admin onboarding (Slice 7).**

Membership provisioning is invitation-based, not self-serve. The invitation lifecycle:

1. An admin of a publication (or, for the initial bootstrap, Andy with service-role access) creates a pending invitation by calling the `invite-user` Edge Function. The Edge Function inserts a row into `public.invitations` (email + publication_id + role + invited_by_user_id).
   - **New email:** it calls `supabase.auth.admin.inviteUserByEmail(email)`. Supabase creates the `auth.users` row (with `email_confirmed_at = NULL`) and sends the default Supabase Invite email template.
   - **Email that already has an account:** no email is sent, since Supabase won't invite an existing account. The form tells the admin to have the person sign in; the invitation applies at their next sign-in.
2. For a new account, the `on_auth_user_created` trigger on `auth.users` fires at INSERT time. Its function `handle_new_auth_user()` inserts a `memberships` row for each open invitation matching the email (idempotent via `ON CONFLICT DO NOTHING`) and leaves the invitation open. Membership exists in the database before the user authenticates; authentication is gated by the email-click confirmation.
3. The invitee follows the email link. `AuthHashHandler` sets the session and sends them to `/account/password`. At sign-in, `resolve_pending_invitations()` creates any missing membership and marks the invitation `accepted_at = now()`. RLS opens to them through the membership row.

An invitation gives the person access until an admin cancels it: a new account from step 2, an existing account from its next sign-in, however long after. Until step 3, the admin page lists the invitation under "Invited, not signed in yet". If the emailed link has expired (Supabase's email-link lifetime, not `expires_at`), the person signs in by "Email me a sign-in link". A pending invitation for the same email and publication blocks a second one (409 `invitation_pending`). Re-inviting after the link expires returns 409 `already_member` when the trigger already gave the person a membership; the admin cancels the invitation first (below). An expired one that never produced a membership is revoked when the admin invites again.

**Cancelling.** The admin can cancel any invitation that hasn't been signed into (`cancel-invitation` Edge Function, below; audit 2026-12-14 Q3). Cancelling revokes the invitation, removes the invitee's membership in that publication, and deletes the account if it has never signed in and has no membership or open invitation left, so a later invite starts clean and sends a fresh email. It is refused only when it would take away access in use: the invitation is accepted, or the invitee has signed in since it was created and holds a membership in that publication.

Schema, trigger, RPC, RLS, and grants are detailed in §"Slice 7 schema deltas" above.

**Admin UI surface (Slice 7).**

A single admin route ships at `/{publication.slug}/admin/members`. Server component, authenticated, with an additional admin-role check on the requested publication (server-side `SELECT role FROM memberships WHERE user_id = auth.uid() AND publication_id = $? AND role = 'admin'`; on no match the page returns `notFound()` to hide the route from non-admins). Page content:

- Invite form: email input (validated lowercase), role selector (`reader` | `editor` | `admin`), submit. A client component (`invite-form.tsx`) that posts directly to the `invite-user` Edge Function with the caller's JWT. Server Actions are not used: the Cloudflare Pages adapter did not route their POSTs (apps/web/CLAUDE.md §3).
- "Invited, not signed in yet" table: rows from `invitations WHERE publication_id = $? AND accepted_at IS NULL AND revoked_at IS NULL`, whatever their `expires_at`, ordered by `created_at DESC`. Columns: email, role, created_at, and a Cancel button. RLS-filtered to the current publication's admins per the `authenticated admin select invitations` policy.
- Cancel button: a client component (`cancel-invitation-button.tsx`) that confirms inline, then posts to the `cancel-invitation` Edge Function with the caller's JWT and refreshes the page.

The admin UI does NOT ship at v1: member list view (active memberships), role change UI, removal of members who have signed in, resend invitation UI, audit log view. These residual surfaces stay in Backlog B4. Cancelling a pending invitation (B4b's "revoke pending invitation UI") shipped with audit 2026-12-14 Q3. The admin surface is narrowly scoped to "invite a new member, see what's pending, and cancel it," which is the minimum that gives the publication operator self-service ability without an admin chokepoint at Andy.

**Edge Function `invite-user`.**

Lives at `supabase/functions/invite-user/`. Receives `POST { email: string, role: 'reader' | 'editor' | 'admin', publication_id: uuid }`. JWT verification ENABLED at the gateway (user-facing function, not a vendor webhook). Body:

1. The gateway verifies the JWT. The function requires a `Bearer` header and validates input: email (lowercased), role in the allowed set, publication_id a uuid.
2. Re-verify admin role with a client that runs as the caller (anon key plus the caller's JWT): resolve the caller's id with `auth.getUser()`, then `SELECT role FROM memberships WHERE user_id = <caller id> AND publication_id = req.publication_id AND role = 'admin'`. The explicit `user_id` filter is the check; RLS on `memberships` is defense in depth. Return 403 if no match. (The web layer's role check is the first gate; the Edge Function never trusts the web client's claim about the caller's role.)
3. Check for conflicts by calling `public.check_invite_conflicts(p_email, p_publication_id)` with the service-role client. `'invitation_pending'` and `'already_member'` return 409. `'existing_account'` and `'ok'` proceed.
4. Revoke any expired, never-accepted invitation for the same email and publication, so the partial unique index doesn't block the new one.
5. `INSERT INTO invitations (email, publication_id, role, invited_by_user_id)` with the caller as inviter.
6. For `'existing_account'`, return 200 with `existing_account: true` and send nothing. Otherwise call `supabase.auth.admin.inviteUserByEmail(email)`. On vendor error, mark the just-inserted invitation `revoked_at = now()` and return 502 with the vendor error.
7. Return 200 with the invitation id.

The handler lives in `handler.ts` with its clients injected; `index.ts` builds them from env. Tests run under Deno in CI (`edge-functions` job).

The Edge Function is the only surface that calls `auth.admin.inviteUserByEmail` in the system. `apps/web` does not hold the service-role key and cannot call admin APIs directly — per CLAUDE.md §6's service-role boundary preserved via Edge Function intermediation.

**Edge Function `cancel-invitation`** (audit 2026-12-14 Q3).

Lives at `supabase/functions/cancel-invitation/`. Receives `POST { invitation_id: uuid }`. JWT verification ENABLED at the gateway. Called from the browser by the Cancel button, so it answers the CORS preflight. Body:

1. Require a `Bearer` header, validate the input, and resolve the caller's id with `auth.getUser()` on a client that runs as the caller.
2. Read the invitation's `publication_id` with the service-role client. The request never names a publication.
3. Re-verify admin role on that publication as the caller, with the explicit `user_id` filter, as in `invite-user`. An unknown invitation and one the caller doesn't administer both return 404 `not_found`, so the response reveals nothing about which ids exist.
4. Call `public.cancel_invitation(p_invitation_id)` with the service-role client (migrations `20261214120000` and `20261214180000`; SECURITY DEFINER, `service_role` EXECUTE only). In one transaction it locks the invitation, refuses an accepted one, or one whose invitee signed in since it was created and holds a membership in that publication (409 `already_signed_in`), revokes it, and deletes the invitee's membership in that publication. It returns `delete_account = true` when the account has never signed in and has no membership or open invitation left. The result is Zod-validated.
5. If `delete_account`, call `supabase.auth.admin.deleteUser(user_id)`. A failed delete is logged and the response still reports the cancel (`account_deleted: false`): the account holds no membership, and a re-invite returns `existing_account` instead of sending an email.
6. Return 200 `{ ok: true, account_deleted }`.

The same migration reopens invitations the pre-20261212120000 trigger had marked accepted for accounts that never signed in, so they appear in the list and can be cancelled.

**Closed signup posture.**

`shouldCreateUser: false` on the login form means random emails cannot self-register. The only paths into `auth.users` at v1 are:

- `inviteUserByEmail` from the `invite-user` Edge Function (admin-triggered).
- Manual `inviteUserByEmail` or `createUser` from Andy's local script (initial bootstrap of the publication operator's admin membership).

There is no public signup surface. The Stage 8 "Signed-in user with no membership row" edge case can still occur (e.g., an invitation expires before the user clicks, or an admin revokes an invitation after `auth.users` creation), but the surface area for unintended access is bounded to invited-then-revoked rather than open-to-anyone.

**Trigger timing note.** The `on_auth_user_created` trigger fires at `auth.users` INSERT, which for the `inviteUserByEmail` path is at invitation creation, not at the user's first click. Membership therefore exists in the database before `email_confirmed_at` is set. This is safe: the user cannot authenticate (no session, no JWT) until the magic-link click, so RLS gates remain effective. The "membership before email confirmation" ordering would only be a defect if a future audit conflated authentication (the click) with authorization (the membership row); it does not.

**External dependency note.** `auth.users` is a Supabase-managed schema. The trigger function depends on the stable shape of `auth.users.id` (uuid), `auth.users.email` (lowercase text), and the existence of an INSERT event on row creation. Revisit trigger: any Supabase changelog entry touching the schema of `auth.users.id`, `auth.users.email`, or modifying the auth subsystem's transactional INSERT semantics.

**Open items.** None as of Slice 7. Custom SMTP migration deferred until the small-allowlist rate cap becomes a problem.

---

# Stage 8 — Reader UI (as built)

**Method.** Reader for meetings at `status = 'published'`. Members read their own publication. Signed-out visitors and signed-in non-members read publications flagged `public_read` (ADR 0024, ADR 0027). Single Next.js App Router app on Cloudflare Pages, reading Supabase via the SSR client. Read-only surface; no write paths or pipeline triggers from the reader. Stage 7 auth scaffold is reused — middleware refreshes the session cookie on every non-asset request, the SSR helper reads it.

**URL structure.** Tenant-explicit from day one. The publication slug appears in every reader URL even though one publication is configured at v1, so existing URLs do not need to rewrite when a second tenant ships.

```
/login                                                              password sign-in + magic-link fallback
/auth/callback                                                      magic-link exchange
/account/password                                                   set or change password (signed in)
/                                                                   redirects to the user's publication root
/{publication.slug}                                                 town list
/{publication.slug}/{town.slug}                                     board list
/{publication.slug}/{town.slug}/{board.slug}                        meeting list (published only)
/{publication.slug}/{town.slug}/{board.slug}/{meeting.id}           meeting page (hybrid layout)
/{publication.slug}/search?q=...                                    search (Stage 9, Slice 6)
/{publication.slug}/admin/members                                   admin: invite form + pending list (Slice 7, admin role only)
```

Meeting URLs use `meeting.id` (uuid) rather than a slug. `meetings` carries no human-readable unique slug today and `meeting_date` is not unique within a board across schedule edits or special meetings; uuid is the only stable key. A future slice can introduce a date-plus-discriminator slug without breaking the existing uuid URLs (additive route).

**Page composition.**

- Town list — reads `towns WHERE publication_id = ?` (RLS-enforced). Each town links to its boards page.
- Board list — reads `boards WHERE town_id = ?`.
- Meeting list — reads `meetings WHERE board_id = ? AND status = 'published'`, ordered `meeting_date DESC`. Each row shows date, title, segment count.
- Meeting page (hybrid layout):
  - Header: meeting title, `meeting_date`, board name, town name, link to the source video (the YouTube watch page, or the Town Hall Streams `stream.php` page for `source = 'ths'`).
  - Summary block: `meetings.summary` rendered as prose at the top.
  - Segments list: rows ordered by `sequence_order` (with `id` as a stable secondary key for any duplicate-order anomaly). Each segment renders as a card containing: title, marker_type badge, description, an embedded YouTube iframe deep-linked to the segment start, and the segment's `transcript_excerpt` (collapsed by default).

The hybrid layout matches the locked product decision: summary at top, chaptered segments below, source-video timestamp links (YouTube `?start=`, or our own player seeking a Town Hall Streams stream) as the V1 verification surface.

**YouTube embed pattern.** As built, one sticky player per meeting page. Each agenda item's play button remounts the iframe with that segment's `?start={start_time_seconds}`, rather than seeking through JS-driven `seekTo` (`apps/web/CLAUDE.md` §5). This replaced the original one-iframe-per-segment design, which loaded ~30–40 players on page open. Per `kb_video-timestamp-linking-ux_2026-04-29_v1` (parts: `implementation-patterns`, `tos-findings`, `ux-reference`): the `?start=` parameter is documented and reliable, and the IFrame API ready handshake required for `seekTo` adds implementation surface that the V1 verification-surface intent does not need. `?start=` resolves within ~2 seconds of the requested timestamp due to keyframe alignment; segment boundaries are already approximate at the ~30-second granularity the segmenter produces, so the keyframe drift is within tolerance.

**B3 — YouTube unavailability handling.** The iframe is wrapped in a client component that listens for IFrame API `onError` events. On codes 100 (video removed), 101/150 (embedding disabled by owner), or 153 (player configuration error: the embed request carried no HTTP Referer or other client identification, a fault on our side rather than the video's), the wrapper renders a fallback panel in place of the bare YouTube error UI: a status line ("Video unavailable"), the segment's `transcript_excerpt` un-collapsed (it becomes the only content surface), and a link to the YouTube watch page (which can still work when embedding is disabled — the user can verify directly). The wrapper does not mutate the database; only the player surface degrades. Per `kb_video-timestamp-linking-ux_2026-04-29_v1_youtube-unavailability`, the IFrame API does not distinguish "removed" from "made private," so the fallback copy stays generic.

**Town Hall Streams player (ADR 0026).** THS has no embeddable player with a start parameter, so THS meetings play the stored master playlist in one persistent `<video>` element. CORS on THS playlists and segments is `*`.

- **Loading:** browsers with native HLS play it directly (Safari, and desktop Chrome as of 2026-12). Others load the hls.js light build through a dynamic import, so the library is fetched only on THS meeting pages.
- **Seeking:** agenda play buttons and `#segment-` links set `currentTime` to the segment start. They don't remount, because HLS has no `?start=` equivalent and a remount would re-fetch the manifest and rebuffer.
- **Dead stream:** when the manifest fails to load (retention expiry, takedown), the player is replaced by a fallback panel mirroring B3. It reads "Source video no longer available on Town Hall Streams" and shows the cued timestamp, the cued excerpt and a link to the THS page. The agenda keeps printing each item's timestamp; the transcript, summary and excerpts stay readable. Searsport's archive keeps about 14.5 months, so this state is expected for older Searsport meetings.

**Auth integration.** Reuses Stage 7 wiring. `apps/web/src/middleware.ts` refreshes the Supabase session cookie on every non-asset request. It redirects to `/login` only for admin routes (`/{publication.slug}/admin/*`) requested without a session. Reader routes and search fall through and RLS decides what each reader sees (ADR 0024, ADR 0027). The file must sit under `src/`: at `apps/web/middleware.ts` Next.js ignores it without a warning, which left production without middleware until 2026-08-09 (apps/web/CLAUDE.md §3). Server components read via `createServerClient` from `@supabase/ssr`; client components are used only where interactivity demands (the iframe-error wrapper, the optional collapsed-transcript toggle).

**RLS expansion (Stage 5 pass 2 partial).** Adds membership-aware `authenticated` SELECT policies + matching table-level GRANTs on `publications`, `towns`, `boards`, `meetings`, `segments`, `memberships`. Policy shapes are detailed in §"Slice 5 schema deltas" above. Membership-aware in shape, flat in effect at single-tenant config: every authenticated user has one membership row, so the JOIN resolves to the same publication for everyone. The shape is the load-bearing piece — when a second tenant ships, the boundary already does the right thing without policy rewrite.

**Bootstrap and edge cases.**

- Signed-in user with no membership row: sees the `public_read` publications, as a signed-out visitor does (ADR 0027), and nothing private. No auto-grant on signup; the invitation-based path established in Slice 7 is the sole provisioning route. Andy bootstraps the publication operator's admin membership via a one-shot SQL `INSERT INTO invitations` plus `inviteUserByEmail` script invocation; after that bootstrap, all further invitations flow through the `/{publication.slug}/admin/members` admin UI. Bulk CSV invite remains in Backlog B8.
- Direct URL access to a `meetings.id` at `status != 'published'`: 404. RLS hides the row from the SSR client; the page renders the standard not-found surface.
- Direct URL with a slug in a private publication the user has no membership for: 404 on the same RLS path.
- Direct URL to `/{publication.slug}/admin/members` by a non-admin authenticated user: 404 via `notFound()` (per the admin-role check in the page's server component; the RLS policy on `invitations` is the defense-in-depth boundary, the explicit check is the contract-level boundary). The 404 is indistinguishable from a route that doesn't exist, which is the intended behavior for surfaces a non-admin should not know about.

**Failure modes.**

- Empty segments list on a published meeting: renders the summary alone with a note that no segments are available. Should not occur post-Slice-3 (the segmenter writes ≥1 segment or fails the row); guarded so a partial-write edge case does not break the page.
- Transient Supabase auth-refresh failure mid-page: on an admin route, middleware redirects to `/login` and the user lands back at the requested URL via the `redirectTo` param. On a reader route the request continues as signed out, and RLS serves the public view.
- YouTube iframe error: B3 fallback above.
- THS stream unavailable: the Town Hall Streams dead-stream panel above.
- Segment ordering anomaly (duplicate `sequence_order`): rendered in `(sequence_order, id)` order to keep the page deterministic across loads.

**Email provider for magic-link delivery.** Slice 5 closes the Stage 7 deferral. Provider as-built: Supabase built-in SMTP. The built-in tier was sufficient through slice build (no real auth volume yet) and a future slice migrates to custom SMTP if production volume demands.

**Cost expectation at v1 scale.** Cloudflare Pages free tier covers the reader. Supabase reads are RLS-filtered SELECTs against indexed columns; no new vendor cost. Magic-link emails on the built-in tier are free within the rate cap; custom SMTP via Resend is ~$0/month at the small allowlist size (Resend's free tier is 100 emails/day, well above v1 need).

**Locked decisions.** ADR 0020 — "Reader UI v1 ships without search." Superseded by Slice 6, which shipped search (Stage 9).

---

# Stage 9 — Search (as scoped)

**Method.** Hybrid keyword + semantic search across `segments` of published meetings. RLS scopes results to the publications the caller can read: their memberships plus any `public_read` publication. Results are not filtered to the publication in the URL; with one configured tenant the two are the same. Lexical arm uses Postgres native FTS (`tsvector` GIN, `ts_rank_cd` cover-density ranking). Semantic arm uses pgvector with OpenAI `text-embedding-3-small` (1536 dims, native). Both arms are fused in SQL via Reciprocal Rank Fusion inside the `search_segments` RPC.

**Semantic distance cut-off.** The semantic arm keeps only segments under cosine distance 0.75 from the query embedding (migration `20261213120000`, audit 2026-12-11 F2). Before it, the nearest segments came back for any query, nonsense included, so the empty state and a short result list never happened. 0.75 was measured on the production corpus on 2026-12-13 (212 segments): on-topic queries (budget, road, school, snow plowing, zoning variance, fire department, sewer, property tax) had a nearest segment at 0.540–0.741, and off-topic ones at 0.748–0.848. Five of six off-topic queries return nothing; "sewer" keeps its one match at 0.741. The keyword arm has no cut-off. The value belongs to `text-embedding-3-small`, so changing the embedding model (ADR 0022) means measuring it again.

The pattern follows Supabase's published hybrid-search reference (`supabase.com/docs/guides/ai/hybrid-search`) with two material adjustments: native 1536 dimensions (rather than the Matryoshka-truncated 512 used in Supabase's example) and weighted `tsvector` segments (A/B/C across title/description/transcript_text) rather than a single unweighted content field.

**URL structure.** Single new route, publication-scoped per Stage 8 convention, readable signed out on a `public_read` publication:

```
/{publication.slug}/search                                          search input + results
/{publication.slug}/search?q=<query>                                rendered results
```

The page is a server component that reads `searchParams.q`, calls the Edge Function with the query string, renders results. No client-side data fetching at v1.

**Page composition.**

- Search input at the top. Submit via form action (GET) so the query lives in the URL and back-navigation works.
- A server-rendered GET filter form (town, meeting type, date range, item type). The meeting-type select has one option per distinct board slug across the towns, so "Select Board" covers every town's select board. Filters live in the URL (`town=<slug>`, `board=<slug>`, repeated `types`; the legacy `board=<town>/<board>` still parses) and "Show more" keeps them. The same search box and filter panel sit above the town list on the publication homepage and submit to the search route.
- Result cards, ranked by RRF score. Each card shows: town name / board name / `meeting_date` / meeting title / segment title / `marker_type` badge / a snippet from `transcript_excerpt` (no `ts_headline` highlighting at v1; the snippet is the leading characters truncated). Click target = existing meeting page with a segment-id anchor.
- "Show more" link appears when result count is at the configured `match_count` boundary. No deeper pagination at v1.
- Empty-state copy ("No agenda items matched. Try different words.") when the query returns no results.

**Edge Function `search`.** Lives at `supabase/functions/search/`. Receives `POST { query: string, match_count?: number, town?: string, board?: string, from?: string, to?: string, types?: string[] }`; `board` works with or without `town`; `from` and `to` are real calendar dates with `from <= to`. JWT verification stays on at the gateway (distinct from `asr-webhook`, a vendor callback): the token is the signed-in reader's session JWT, or the anon key for a signed-out reader. Embeds the query via OpenAI `text-embedding-3-small`, then calls the `search_segments` RPC with that token passed through, so it runs as `anon` or `authenticated` and RLS gates results. It supplies both the query string for the lexical arm and the embedding for the semantic arm, and returns the result set. Its only caller is `supabase.functions.invoke('search')` in the search page's server component, so it has no CORS handling (apps/web/CLAUDE.md §3).

The Edge Function is the only surface that holds `OPENAI_API_KEY` at query time. The worker holds the same key at index time. The web app holds neither and depends on the Edge Function for query embedding.

**Embedding pipeline (worker side).** New `apps/worker/src/embedding/` handler picks up `embedding` rows via `claim_embedding_meeting()`, generates one embedding per segment via OpenAI (model `text-embedding-3-small`, dimensions 1536 native), writes via `complete_embedding`, advances the row to `published`. Failure path uses `abandon_embedding_meeting` to set `failed` with `last_error`. Failure modes mirror Stage 6:

- OpenAI API timeout, 429, or 5xx: worker retries up to 3× with exponential backoff (1s, 4s, 16s); honors `retry-after` headers when present. After exhaustion, the row fails.
- Length-bound coverage: `text-embedding-3-small` has an 8,191 token input limit. The embedding input is `title + description + (transcript_text ?? transcript_excerpt)`, and `transcript_text` has no structural bound, so the worker truncates the input at `EMBEDDING_INPUT_MAX_CHARS` (24,000 characters, in `packages/shared/src/embedding/inputs.ts`). At the ~4-characters-per-token proxy that is about 6,000 tokens, leaving roughly 2,000 tokens of margin for text that tokenizes denser than the proxy (names, numbers, punctuation). The truncation is the operative contract. Revisit if the cap is raised or the embedding model is changed.
- Empty `segments` array at pickup: handler fails the row before any API call. Should not occur post-Slice-3.
- Response-shape validation: each returned embedding is Zod-validated for length (must equal 1536) and element type (number) before persistence.

**Backfill.** One-shot script `apps/worker/scripts/backfill-embeddings.ts`. Reads cloud Supabase service-role credentials from local env. Queries `meetings WHERE status = 'published'` joined to `segments WHERE embedding IS NULL`. For each meeting, generates per-segment embeddings and writes them via direct UPDATE (not via the RPC, which assumes the state-machine path). No status transition — backfill is for rows that already published before the new pipeline existed. Idempotent: re-running against a fully-backfilled corpus is a no-op.

**Search query flow.**

1. User navigates to `/{publication.slug}/search?q=...`.
2. Server component calls the Edge Function through the SSR client, which sends the session's JWT (or the anon key when signed out) in the Authorization header and the query in the POST body.
3. The gateway verifies the token; the function calls OpenAI embeddings, calls `search_segments` RPC server-side (passing the caller's JWT), returns results.
4. Server component renders the results list.

The `search_segments` RPC runs as the caller's role, so the membership-aware RLS policies on `segments` and joined parent tables (`meetings`, `boards`, `towns`, `publications`) gate the result set. A reader without a membership sees segments from `public_read` publications only.

**Failure modes (UI surface).**

- Edge Function 500 or timeout: page renders an error state with retry affordance.
- Empty results: empty-state copy ("No agenda items matched. Try different words.").
- Reader with no membership: results come from `public_read` publications only, as for a signed-out reader (ADR 0027).

**Out of scope at Slice 6.**

- Per-value facet counts and filter chips. Plain filters (town, board, date range, item type) shipped 2026-12-14 (ADR 0021 amendment).
- Autocomplete / typeahead.
- `ts_headline`-driven snippet highlighting beyond basic substring rendering.
- Embedded search bar in list pages — standalone route only.
- Pagination beyond a single "show more" affordance at result count > `match_count`.
- Indexing `meetings.summary` (segments only; summary lives at the top of the meeting page where any segment hit lands).
- Cross-publication search (single-tenant lock).

**Cost expectation at v1 scale.** Backfill: <$0.01 at current corpus (single-digit published meetings, low-hundreds of segments, most segment inputs well under the 24,000-character cap, and a cap-length input is about 6,000 tokens). Recurring: ~$0.01/week per board ongoing at steady-state ingest. Query-time embeddings: ~$0.000002 per query at typical query length (well below 100 tokens). At any realistic v1 query volume, OpenAI cost is dominated by indexing, and indexing is negligible. At $0.02 per million tokens even a cap-length segment costs about $0.0001, so embeddings stay a fraction of a cent per meeting; the measured ~$0.67 per meeting-hour is dominated by ASR and the LLM calls.

**Locked decisions.** ADR 0021 — Hybrid search via Postgres FTS + pgvector + SQL RRF. ADR 0022 — OpenAI text-embedding-3-small via Edge Function for query embedding. ADR 0020 — Reader UI v1 ships without search, superseded by Slice 6.

---

# Backlog / Slice candidates

Operational discoveries and deferred follow-ups that don't fit any of: wont-fix, audit finding, or current-slice fix. Each entry has three lines: What, Why, Trigger. Items are cut from the Backlog when a slice picks them up; git history preserves the entry, the live SPEC.md tracks only unaddressed work.

## B1 — `meetings.duration_seconds` cross-check against AssemblyAI `audio_duration`

- **What:** Replace or cross-check `meetings.duration_seconds` (set by cron from YouTube `videos.list contentDetails.duration`) with AssemblyAI's `audio_duration` field from `transcript.json`. AssemblyAI's value is authoritative for any chronology work that derives from the actual audio submitted to ASR.
- **Why:** Discrepancies surfaced during Slice 3 verification on meeting `a669dadb-816f-44a2-8d6c-54a6e2197ca1` (segmented end-to-end at 2026-05-09T21:38:15Z). YouTube's `contentDetails.duration` reflects the published video; AssemblyAI's `audio_duration` reflects the audio actually transcribed. They can drift on edited or re-encoded uploads.
- **Trigger:** Next worker handler that opens `transcript.json` for any reason. Slice 4 (summarization) runs segments-only and does not open the file, so B1 does not bundle into Slice 4. Slice 6 (embedding) also operates segments-only and does not open the file. Likely natural triggers: B5 (transcript-aware summarization, if it ships) or any V2 grounding/verification work that needs raw transcript text.

## B2 — NOT NULL on `meetings.duration_seconds`

- **What:** Tighten `meetings.duration_seconds` to NOT NULL.
- **Why:** Cron always populates the field at row creation; nullable column is a vestige of the pre-Slice-2 schema. A NOT NULL constraint catches future code paths that bypass cron (manual inserts, alternative ingestion sources) which would otherwise silently propagate a null through downstream code that assumes a value.
- **Trigger:** B1 ships and any historical rows are backfilled. The constraint tightening is the contract step in an expand/contract cycle; B1 is the expand.

## B4 — Operator review gate at `review → published` + residual admin surfaces

- **What:** Two related deferred surfaces bundled under one backlog entry because they share the admin-UI route prefix `/{publication.slug}/admin/...` introduced by Slice 7.
  - **B4a — Operator review gate.** Operator review UI that reads meetings in `review` state, presents segments + summary with edit affordances, and advances `review → published` on operator approval. Until this lands, the worker auto-advances `summarizing → embedding → published` directly in Stages 6 and 9 with no human gate; the pipeline never writes `review` at v1. Because nothing claims it, an operator may park a row there by hand to take it off the reader without deleting it (used for a Planning Board video misfiled under Select Board).
  - **B4b — Residual member-management surfaces.** Slice 7 shipped only the invite form and the pending-invitations list view under `/{publication.slug}/admin/members`. Cancel invitation (the revoke pending invitation UI) followed with audit 2026-12-14 Q3, when trigger (b) fired for it: expired, never-signed-in invitees were invisible and couldn't be re-invited. The remaining admin operations stay deferred: member list view (active memberships with role display), role change UI, removal of members who have signed in, resend invitation UI, audit log view of past invitations. Each is a real operational capability but none blocks the demo or the manual QA sweep — Andy can SQL-correct edge cases (typo'd invitations, removals, role corrections) until the residual UI lands.
- **Why:**
  - B4a: Oberoi's documented practice is 10–30 min per meeting of human review (entity mistranscriptions, chapter boundaries, summary inaccuracies). V1 deviates because no operator UI exists and an operator gate without UI orphans every completed meeting at `review`. Whether the gate is load-bearing for newsroom-grade publication is unknown — depends on observed quality of summarization output and downstream-publication risk tolerance. The `review` slot in the `meeting_status` enum is preserved for this slice.
  - B4b: The Slice 7 admin surface was narrowly scoped to the operational chokepoint that demo-blocked (the publication operator self-serving invites). The residual surfaces are quality-of-life rather than chokepoint-of-flow; deferring them keeps Slice 7 small and ships them when their absence becomes friction rather than as speculative scope.
- **Trigger:** Either (a) post-publication audit of v1 output reveals systematic errors that operator review would have caught (fires B4a), or (b) the residual admin surfaces become friction operationally — the publication operator requests a role-change UI, a member-list view, or revoke-resend tooling (fires B4b), or (c) the slice that builds either surface picks the other up alongside given the shared route prefix. Whichever fires first.

## B5 — Transcript-aware meeting summarization

- **What:** Alternative summarization path where the handler reads `transcript.json` and passes raw transcript context to the LLM call alongside (or instead of) the segments-only input shipped in Slice 4. Bundles B1 (handler is opening `transcript.json` anyway).
- **Why:** Slice 4 ships segments-only summarization on the hypothesis that segment titles + descriptions + transcript_excerpts carry enough context for a faithful meeting summary. Whether richer context from the raw transcript yields meaningfully better quality is unproven. Bundling transcript-read into the production handler couples B1 and adds I/O + token cost without quality evidence.
- **Trigger:** Run an offline eval first. Add `apps/worker/scripts/eval-summary-prompts.ts` (one-off, not on the hot path; reads a `meeting_id`, runs both prompts — segments-only vs. transcript-aware — against the same Anthropic call, dumps both summaries side-by-side for human comparison). Run on 3–5 representative meetings spanning marker-type distribution. If transcript-aware wins consistently, ship B5 as a slice (which automatically ships B1). If the segments-only summary is qualitatively comparable, B5 stays deferred and the eval script is the durable record of "we tested both ways."

## B6 — Speaker-identification pre-pass + board member roster

- **What:** Add a separate LLM pass that runs between `transcribing` and `segmenting`, mapping AssemblyAI diarization speaker labels (Speaker A, Speaker B, ...) to actual names using a board-member roster stored on the `boards` table (e.g. `boards.member_names text[]`, plus optional position/role fields). Persist the resolved mapping per segment so downstream stages and the reader UI carry actual names rather than diarization labels.
- **Why:** Oberoi's full metadata-grounding pattern (KB `kb_hallucination-mitigation-summarization` C2/C3) requires this pre-pass to enable named-entity grounding in the summarization prompt. V1 deviates: Stage 6's grounding rule preserves diarization labels rather than resolving them to names, accepting that summaries may read as "Speaker A proposed..." instead of "Selectman Smith proposed..." Whether this hurts readability for newsroom-grade publication is unknown.
- **Trigger:** Post-publication audit of v1 summaries reveals that diarization-label preservation systematically obscures who said what, OR an operator audit catches name fabrication that the v1 prompt rule failed to prevent. Implementation requires schema (member roster column on `boards`), an admin path to populate it, and the new LLM stage in the worker — large enough to be a slice on its own, not a follow-up.

## B8 — Config-seed script for tenant boards

- **What:** A one-shot script (`apps/worker/scripts/seed-tenant-config.ts` or equivalent) that reads a CSV (publication / town / board / YouTube channel ID / title pattern / min duration / ingest_since_days / membership emails with roles) and runs the corresponding INSERTs into `publications`, `towns`, `boards`, and (post-Slice-7) `invitations` plus a batched call to `inviteUserByEmail` for each invited member. Idempotent (`ON CONFLICT ... DO NOTHING` or matching upsert per row; the partial unique index on `invitations` handles the invite-side idempotency natively). The KB inventories at `kb_knox-county-municipal-video`, `kb_waldo-county-municipal-video`, and the `kb_meeting-cadence-*` files are the source data for the CSV's initial population.
- **Why:** v1 ships with one board (Lincolnville Select Board) configured via hand-written SQL — fine at single-board scale. As coverage expands toward a publication's full coverage area (roughly 20–30 candidate boards with verified video presence per the KB inventories), hand-rolling INSERTs becomes the friction the build was meant to avoid. Per the local-govt-meeting-apis KB synthesis, no third-party API serves the target geographies (GatherGov, Council Data Project, Legistar, and CivicBand all received FAILS-TO-SERVE verdicts) — the only feasible automation is a seed script reading the KB's already-completed research as a CSV. The membership-side of the script writes through `invitations` (the Slice 7 path) rather than direct `memberships` inserts, so seeded users go through the trigger-driven resolution flow like every other invited user.
- **Trigger:** A second board or a second publication is provisioned. At that point the CSV-to-SQL workflow is more efficient than additional hand-INSERTs. Until then, hand-rolling matches the actual volume.

## B10 — Demo mode for portfolio access

- **What:** Unauthenticated `/demo` route, separate sandbox publication seeded with public-record meetings, demo signup affordance that uses the Slice 7 invitation infrastructure server-side (form takes email → server creates invitation for demo publication + calls `inviteUserByEmail` → trigger resolves user as a demo-publication reader on magic-link click). Banner on demo-scoped pages indicating demo framing. Real client publications stay invitation-only.
- **Why:** Job-application demo surface. Prospective employers / recruiters can try the product end-to-end without coordinating with the developer. Pattern 1 from the Slice 7 demo-mode discussion: preserves the "private app" product lock by keeping the real publication invitation-only and routing demo access to a parallel tenant. The Slice 7 invitation schema, trigger, and resolution path are publication-agnostic specifically so this slice can layer on additively rather than reshaping Slice 7's data model.
- **Status note (2026-08-08):** largely superseded by ADR 0024's `public_read` flag, which delivers B10's stated purpose — a prospect exploring without coordinating with the developer — against the real publication instead of a seeded parallel tenant. B10 survives only if a reason emerges to demo against insulated content.
- **Trigger:** Pickup after Slice 7 ships and its audit/fixes close. Sub-decisions to resolve at planning time: content set (same Lincolnville Select Board meetings, a different board for full insulation, or a hand-curated subset), demo signup gate (fully open with Cloudflare rate-limiting vs token-gated per recruiter), demo membership TTL (permanent vs expiring), and publication operator clearance (required for same-content or hand-curated options). Sequenced before B7 so the pre-launch test sweep exercises the demo path.

## B12 — Investigate local `supabase db push --linked` desync with CI Migrate workflow

- **What:** Document and close the operational gap where running `supabase db push --linked` from a developer machine against cloud Supabase causes the CI Migrate workflow on subsequent merges to `main` to fail. Investigation surface: confirm whether local pushes write to `supabase_migrations.schema_migrations` in a way the CI workflow cannot reconcile, whether the failure pattern is "duplicate migration applied" or "missing baseline" or something else, and whether the resolution is a workflow change (CI should ignore migrations already applied), a developer-machine restriction (forbid `db push --linked`), or both. Update CLAUDE.md §6 and/or §5 with the resolved rule once the failure mode is characterized.
- **Why:** Surfaced during Slice 7 deploy. Recurring CI Migrate failures traced to local `db push --linked` invocations contaminating cloud schema-migration state. The current CLAUDE.md §6 migration rule mandates "Migrations: Supabase CLI. Migrations checked into `supabase/migrations/` and run from a GitHub Action on merge to `main`, never from worker boot." — this implicitly forbids local cloud pushes but doesn't say so explicitly, and the failure mode bit the Slice 7 cycle. Until investigation completes, a precautionary §6 rule lands in this update forbidding local `db push --linked`.
- **Trigger:** Next CI Migrate failure (paired with a developer-machine `db push --linked` invocation) provides the diagnostic data. Until then, the precautionary rule in CLAUDE.md §6 (added this cycle) bounds the surface; B12 closes when the actual failure mode is characterized and a permanent rule supersedes the precautionary one.
