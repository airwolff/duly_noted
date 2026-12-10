# 0026. Town Hall Streams as a second video source

Date: 2026-12-02
Status: Accepted

## Context

Thomaston, Union and Searsport publish meeting video on Town Hall Streams
(THS), not YouTube. CLAUDE.md §7 listed THS as out of scope for v1. Andy
lifted that for THS only on 2026-12-01; Vimeo stays out of scope. The
feasibility evidence is in `docs/spikes/vimeo-ths-feasibility-2026-12-01.md`.

THS facts that shape the design (checked against the live site 2026-12-01/02):

- **No API, RSS or pagination.** Each town has one server-rendered archive
  page, `townhallstreams.com/town.php?id=<location_id>` (Thomaston 141,
  Union 140, Searsport 175). Each row links to
  `stream.php?location_id=L&id=N` and carries a title and a
  "Month DD, YYYY - hh:mm am to hh:mm pm (EST)" line. The "(EST)" label is
  static: summer rows carry it too.
- **The HLS URL can't be constructed.** Each stream page embeds a master
  playlist,
  `https://cdn.townhallstreams.com/vod/_definst_/mp4:<town>/<date>_<random>_<title>.mp4/playlist.m3u8`,
  sometimes with an explicit `:443`. A `sample.mp4` placeholder on another
  host sits in a comment on every page.
- **Upcoming rows are listed before a recording exists.** Their master
  playlist returns 404. Finished recordings end their chunklist with
  `#EXT-X-ENDLIST`.
- **One muxed rendition** (1080p H.264 plus mono AAC), with no audio-only
  variant. A meeting is 0.5–2.4 GB of video.
- **CORS is open.** Playlists and segments return
  `Access-Control-Allow-Origin: *`.
- **No deep links on THS's side.** THS's meeting pages have no timestamp
  mechanism.
- **Retention:** Thomaston and Union keep everything back to Dec 2021.
  Searsport keeps about 14.5 months.
- **Reachable from Render without the proxy.** On 2026-12-02 (Step 0), two
  Render one-off jobs on the suspended worker service fetched an archive
  page (`HTTP/2 200`) and pulled 30 s of audio with ffmpeg at 20× realtime.

## Considered options

**Discovery**

- **Scrape the archive page, one request per town per hourly run.** It is
  the only listing THS has.
- **Probe stream ids sequentially.** Ids are global and sparse, so this means
  far more requests and no titles.

**Extraction**

- **ffmpeg reads the master playlist directly.** Audio only (`-vn`) into the
  existing mono 24 kbps opus transcode. No intermediate video file and no
  proxy.
- **yt-dlp.** The pinned yt-dlp has no THS extractor, and its generic
  extractor picks the wrong URL on stream pages.
- **Through the residential proxy (ADR 0019).** Per-GB billing on full-video
  pulls changes the cost model by orders of magnitude, and Step 0 showed it
  isn't needed.

**Deep links (trust by verification)**

- **Play the stream in our own `<video>`, with hls.js where the browser
  lacks native HLS, and seek to each segment start.** Approved by Andy.
- **Link to the THS page.** No timestamp, so excerpts can't be verified
  against the video.

**Schema**

- **A `meetings.source` discriminator plus per-source columns.** Text with
  a CHECK constraint, not a Postgres enum.
- **A separate `meeting_sources` table.** It normalises further, but every
  reader query gains a join for one or two columns.

## Decision

- **Discovery:** worker-cron fetches each THS location's archive page once
  per run and parses rows with Zod validation of every scraped value. Rows
  dated after today (America/New_York) are skipped without a request. For a
  new row that matches a board's `title_pattern` inside its
  `ingest_since_days`, the cron fetches the stream page, master playlist and
  chunklist. It inserts the meeting only when the master returns 200 and the
  chunklist ends with `#EXT-X-ENDLIST`, storing the summed `#EXTINF`
  duration. A 404 is skipped and picked up by a later hourly run.
  `auto_promote_for_board()` applies unchanged.
- **Extraction:** the worker runs ffmpeg against the stored master playlist
  with the existing transcode arguments. If the stored URL 404s, it
  re-scrapes the stream page once before failing through the normal fail
  path. There's no proxy, no yt-dlp and no automatic retry of `failed`.
- **Reader:** THS meetings play in one persistent `<video>` element.
  Browsers with native HLS use it (Safari, and desktop Chrome as of
  2026-12); others dynamically import hls.js on THS meeting pages only. Agenda play buttons and `#segment-` links seek by setting
  `currentTime`. "Watch the full meeting" links to the THS stream page.
- **Schema** (`20261202120000_ths_source_expand.sql`):
  - `boards.ths_location_id`, with a CHECK that a board has at most one
    source.
  - On `meetings`:
    - `source` (`'youtube' | 'ths'`, default `'youtube'`)
    - `ths_location_id`, `ths_stream_id`, `ths_hls_url`
    - a generated `ths_page_url`
    - `youtube_id` relaxed to nullable
    - a CHECK binding each source to its identity columns
    - `unique (ths_location_id, ths_stream_id)`
  - anon gets column grants on `source`, `ths_hls_url` and `ths_page_url`.
- **Expand/contract for the claim RPC.** A `RETURNS TABLE` shape can't change
  in place. The legacy `claim_pending_meeting()` keeps its signature but
  claims only `source = 'youtube'` rows, so a worker built before the THS
  code can never claim a THS row. The new `claim_pending_meeting_v2()`
  returns the source columns and is what the THS-aware worker calls. The
  legacy function was dropped by `20261210200000_ths_source_contract.sql`
  once the live worker build was confirmed calling v2 (2026-12-10).
- **The board rows are the on-switch.** THS towns and boards are data,
  applied by hand in the SQL Editor after the worker, cron and reader
  changes are all live. Meetings auto-publish, so the reader has to be ready
  first.

## Consequences

- **A second source shape exists.** Code that touches `meetings` branches on
  `source`, and `youtube_id` can be null. Vimeo, if it comes, adds a
  `'vimeo'` CHECK value and its own columns the same way.
- **Joint meetings** (for example "Select Board & Budget Committee Joint
  Meeting") go to the first board, in `created_at` order, whose
  `title_pattern` matches. That is the same rule as YouTube.
  Many-to-many board membership is not built. Known limitation.
- **Searsport's archive keeps about 14.5 months.** Older Searsport meetings
  lose their source video and their player links die. The reader shows a
  "no longer available on Town Hall Streams" state, mirroring the YouTube B3
  fallback. Timestamps, transcript excerpts and the summary stay readable.
  Accepted.
- **Scraping is brittle by nature.** A THS layout change has to fail loudly
  in the cron log (a throw, with no inserts), never insert garbage.
  Re-check the parser fixtures when THS changes its pages.
- **Full-video pulls.** Each THS extraction downloads 0.5–2.4 GB to
  produce about 11 MB/hour of opus. There is no proxy or vendor cost. Render
  may count these transfers as service-initiated bandwidth (see `SPEC.md`
  Stage 3 cost).
- **A playback quirk.** THS's own player strips leading HLS chunks without
  a keyframe before playing (`thsPlayableHlsUrl` in
  `/assets/js/hls-start-keyframe.js`). It doesn't matter for audio
  extraction. **Checked 2026-12-10 when the reader shipped (PR4):** in
  Chrome, both hls.js 1.7.4 and native HLS played the Union 2026-11-17
  stream from 0 without stalling, and seeking to 754 s resumed playback at
  once. No start-position nudge is needed.
- **Captions, noted for later.** THS streams carry CEA-608 closed captions
  in-band. They could become a transcript source later. Unused for now.
- **Revisit** if THS adds an API or feed, changes its URL scheme, starts
  blocking datacenter IPs (which would force a proxy and therefore a cost
  decision), or if Render bandwidth charges become material.
