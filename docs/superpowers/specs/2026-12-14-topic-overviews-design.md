# Topic overviews: design

- **Date:** 2026-12-14
- **Size:** project
- **Status:** awaiting Andy's approval
- **Depends on:** `2026-12-14-search-filters-and-full-text-design.md`, which ships first.

## Intent and why

Reporters at the newsroom research a topic before writing a story. They want to know what local
boards have said and done about it, across towns and over time, without watching hours of video.
Search finds the relevant agenda items. A **topic overview** turns those items into a briefing:
where things stand, a short summary, and a dated timeline. Every claim links to the agenda item and
the moment in the video it came from.

## Goals

- **Writing one:** a signed-in member clicks "Write an overview" on a search. It's built from that
  search's query, filters and the agenda items on screen.
- **Each overview has three parts:**
  1. **Where it stands:** the latest status, each bullet linked to its source. It always names the
     latest meeting covered.
  2. **Summary:** 3–4 sentences, every claim linked.
  3. **Timeline:** oldest to newest, one line per event, with the date, the town and board, what
     happened, and a video link. A vote shows its outcome only when the transcript states it.
- **Claude reads the full transcripts, within a budget.** Search picks the meetings. The
  best-matching ones go to Claude as complete stored transcripts, up to a reading budget. Every
  other meeting search found is still included, with only its matched agenda items in full. The
  timeline therefore reaches back to the first meeting that mentions the topic. Passing mentions
  and the vote at the end of a long item are in front of Claude for the full meetings, and the
  votes are there for the partial ones.
- **Exact-moment citations.** Every claim links to the line of the transcript it rests on, so
  "approved 4–1" opens the video at the vote, not at the start of the agenda item.
- **Gaps:** what's missing or unclear, which search results were left out as off-topic, and which
  meetings were read only in part, so a reporter knows when to narrow the search by date.
- **Saved:** each overview has its own page and link, so a reporter can return to it or send it
  to an editor who is a member.
- **A list:** the publication's saved overviews, newest first.
- **A snapshot:** an overview never changes after it's written. "Refresh" writes a new overview
  from the same search and keeps the old one.

## Non-goals

- Chat or follow-up questions about an overview.
- Overviews for anonymous visitors, including on the public demo.
- Precomputed topic pages.
- Editing an overview, deleting one, or sharing it publicly. Deleting can come later if asked for.
- Multi-LLM verification or claim grounding beyond linked excerpts (CLAUDE.md §7 still defers
  that).

## Anti-goals

These would make it a failure even if it technically works:

- **An uncited claim,** or a claim citing a transcript line the model wasn't given. A reporter
  can't use a statement they can't check.
- **A vote outcome or quote the transcript doesn't support.**
- **Padding with off-topic results** instead of naming them under Gaps.
- **A visible cost to anonymous traffic.** Only members can trigger a Claude call.

## Constraints

- **The key rule stays.** `ANTHROPIC_API_KEY` lives only on `apps/worker` (root CLAUDE.md §6), so
  the worker writes overviews.
- **The queue rule applies.** Worker queue reads use `SELECT … FOR UPDATE SKIP LOCKED` followed by
  an atomic status update. A worker-only claim/complete/abandon trio may be SECURITY DEFINER and
  service_role only. Its `failed` writes are guarded on the claimed status (#66).
- **RLS and GRANTs.** The new table has RLS enabled and its GRANTs in the same migration.
  service_role needs direct-table grants for anything the worker reads with `.from()`.
- **LLM output is untrusted.** Use structured outputs plus Zod for shape and length bounds. Then
  **every cited line marker must be one the worker put in the prompt**, or the overview fails.
  This is the segmentation T-token check (ADR 0016, `packages/shared/src/segmentation/t-tokens.ts`)
  applied to overviews.
- **No background work in `apps/web`.** The page writes a row and then polls for it.
- **Scope ratification, in the same PR:**
  - root CLAUDE.md §7 and apps/web/CLAUDE.md
  - a SPEC.md section: a new Stage, or a Stage 6 addition, plus Backlog
  - an ADR for overviews (model, cost, and the worker-queue decision)
- **Cost:** Opus 4.7, roughly $0.40–0.80 per typical overview and about $1 at the reading budget
  (measured transcripts run 10,000–14,000 tokens per meeting-hour). Cost discipline means recording
  it in SPEC cost notes, then measuring it on the first few overviews.

## Approaches

| Approach                                                                                                               | Trade-off                                                                                                                                                             | Decision           |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **A. Worker job:** a saved request row is the queue item; the worker calls Claude and saves the result; the page polls | Keeps §6; reuses the worker's Claude caller, structured outputs, Zod, failure handling. An overview can wait behind a meeting that's mid-processing (minutes, rarely) | **Chosen by Andy** |
| B. A `topic-overview` Edge Function calls Claude synchronously                                                         | Never waits; but puts the Claude key on a second surface (§6 change) and duplicates the Claude-calling code in Deno                                                   | Rejected           |
| Precomputed topic pages                                                                                                | Topics are open-ended                                                                                                                                                 | Rejected           |

**What Claude reads**, decided after the builder check found search stores only an item's first
500 characters:

| Option                                                                                                                                           | Trade-off                                                                                                                                     | Decision           |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| The stored 500-character excerpts                                                                                                                | Cheapest (~$0.10–0.15); misses most votes, which come at the end of an item                                                                   | Rejected           |
| Excerpts plus the item descriptions                                                                                                              | Same cost; descriptions are Claude's own earlier output, so claims aren't checkable against the record                                        | Rejected           |
| The whole archive every time                                                                                                                     | ~$1.50 today and growing; relevant parts buried                                                                                               | Rejected           |
| The full text of the matched agenda items only                                                                                                   | ~$0.30; misses passing mentions elsewhere in the meeting                                                                                      | Rejected           |
| A hard cap of the 10 best-matching meetings                                                                                                      | Bounded cost; but a topic running through 20+ meetings loses its oldest ones, silently cutting the timeline                                   | Rejected           |
| **The full transcripts of the best-matching meetings up to a reading budget, plus the matched agenda items of every other meeting search found** | ~$0.40–0.80, about $1 at most; catches votes, passing mentions and context; the timeline covers every matched meeting; exact-moment citations | **Chosen by Andy** |

## Design

### Data

New table `public.topic_overviews`:

| Column                                     | Type        | Notes                                                                                                      |
| ------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------- |
| `id`                                       | uuid        | primary key                                                                                                |
| `publication_id`                           | uuid        | FK to publications                                                                                         |
| `requested_by`                             | uuid        | FK to auth.users, `on delete set null`                                                                     |
| `requested_by_email`                       | text        | copied from `auth.users` at insert by a trigger; shown to fellow members                                   |
| `query`                                    | text        | 1–500 chars                                                                                                |
| `filters`                                  | jsonb       | the search-filters object: town, board, from, to, types                                                    |
| `segment_ids`                              | uuid[]      | the items the reporter saw, in rank order, 1–50                                                            |
| `meeting_ids`                              | uuid[]      | every meeting in the prompt, set by the worker; `result` records which were read in full and which in part |
| `status`                                   | text        | `requested` → `writing` → `done` \| `failed`                                                               |
| `result`                                   | jsonb       | the validated overview (shape below)                                                                       |
| `covered_through`                          | date        | latest `meeting_date` among the input items                                                                |
| `last_error`                               | text        |                                                                                                            |
| `created_at`, `updated_at`, `completed_at` | timestamptz |                                                                                                            |

**RLS:**

- **select:** authenticated members of `publication_id`.
- **insert:** authenticated members, with `requested_by = auth.uid()`, `status = 'requested'`, and
  `result` null.
- No update or delete for `authenticated`.
- service_role has full access.

**Who asked (Andy's call: option A).** A `before insert` trigger copies the requester's email from
`auth.users` into `requested_by_email`; `authenticated` can't read `auth.users`, so the trigger
function is SECURITY DEFINER, reads only the row for `new.requested_by`, and is not callable as an
RPC. Members of the publication then see each other's emails on overviews; the ADR records that
choice. Rejected: a display-name profile (new account features, scope change) and "You / A
colleague" (an editor can't tell whose research it is).

**Rate limit:** an insert-side check, so a member can't flood the queue: at most 20 requests per
member per day. That's my call; Andy can change the number. It runs as a trigger or a check in the
insert policy.

**Worker RPCs**, SECURITY DEFINER and service_role only, revoked from public, anon and
authenticated:

- `claim_topic_overview()`: `requested` → `writing`, SKIP LOCKED, oldest first.
- `complete_topic_overview(id, result, covered_through)`: guarded on `writing`.
- `abandon_topic_overview(id, error)`: guarded on `writing`.

The stale-row reaper treats `writing` like the other in-flight statuses.

### Request flow

1. **The button.** It sits on the search page, visible only to signed-in members of the
   publication, when there is at least one result. It's a client component (`// client:` comment:
   the insert needs the user's session) that inserts the row with the query, the filters and the
   displayed segment ids, then navigates to `/{publication}/overviews/{id}`.
   - The insert runs as the user through RLS. No service role and no Edge Function: it's a plain
     insert scoped by RLS, which needs none of the admin-mutation escalation that CLAUDE.md
     reserves for Edge Functions.
2. **The worker.** On every pass it checks for a `requested` overview **before** the meeting
   stages, so an overview waits at most for the current tick to finish.
3. **Picking the meetings.** Take the meetings containing `segment_ids`, ranked by their
   best-ranked segment. Every one of them is in the prompt, in one of two forms:
   - **Read in full:** walking down the ranking, a meeting's whole transcript goes in while the
     running total stays under the reading budget. The budget is about 150K input tokens, which
     keeps an overview near $1 at most; the builder confirms it fits Opus 4.7's context window and
     makes it a named constant.
   - **Read in part:** every other meeting contributes only its matched agenda items, each item's
     full span of utterances (`start_time_seconds`–`end_time_seconds`), not the 500-character
     excerpt. About 2,000 tokens a meeting.

   If even the partial meetings exceed the budget (a very broad search over a large archive),
   drop the lowest-ranked partial meetings and name them under Gaps. Record every meeting in the
   prompt in `meeting_ids`, with how it was read.

4. **Prompt input.** For each meeting, oldest first: a header with town, board, date and whether it
   was read in full or in part, then its utterances from
   `meeting-artifacts/meetings/<id>/transcript.json`, one per line. The worker cuts the partial
   meetings' spans from the same file, so their lines carry markers too.
   - **Line markers.** Each utterance carries a marker unique across the whole prompt (for example
     `[M2-T143]`: meeting 2, utterance 143), built like the segmentation T-tokens. The worker keeps
     the map from marker to meeting and start time; Claude never sees timestamps.
   - **Agenda structure.** Each agenda item's title appears as a heading where it starts, and the
     items search matched are flagged, so Claude knows where the topic was found.
   - **The rule.** Every bullet, sentence and timeline entry cites at least one line marker.
5. **Output schema (Zod, with bounds):**

   ```
   {
     where_it_stands: [{ text, lines[] }]        // 1–5
     summary:         [{ text, lines[] }]        // 1–4 sentences
     timeline:        [{ date, text, lines[] }]  // 1–30, chronological
     gaps:            [{ text }]                 // 0–5
     excluded_segment_ids: []                    // search matches that were off-topic
   }
   ```

   Every marker must be one the worker issued, every claim must cite at least one, and every
   excluded id must be in `segment_ids`. If not, the worker abandons the overview with the reason.

6. **Saving.** The worker resolves each cited marker to a citation and stores those in `result`:
   - meeting id, town and board slugs, meeting date
   - start time in seconds
   - the agenda item it falls in (title, for the link text)
   - the quoted line, trimmed

   It also stores `covered_through`, and the status becomes `done`.

### Pages

- **`/{publication}/overviews/{id}`.** A server component reads the row through RLS (404 for
  non-members) plus the cited segments for their links.
  - **While `requested` or `writing`:** a "Writing your overview…" state, refreshing every few
    seconds through a small client component that calls `router.refresh()`.
  - **When `done`:**
    - the three parts and Gaps
    - links to `/{publication}/{town}/{board}/{meeting}#t-<seconds>`, a new cue that opens the
      meeting page and seeks the player to that second. `MeetingPlayer` handles `#segment-<id>`
      today (`apps/web/src/components/meeting-player.tsx:73`); add `#t-` beside it for both the
      YouTube and the THS player. Hovering or expanding a citation shows the quoted line.
    - the search it came from, as a link back to the filtered search
    - who asked, when, and "covers meetings through <date>"
    - "Refresh", which inserts a new request with the same query and filters, re-running the
      search to get current ids
  - **When `failed`:** the error in plain words and a "Try again" button.
- **`/{publication}/overviews`.** The list, newest first: query, filters summary, who, when,
  status. Members only.
- **Header link.** "Overviews" beside the admin link, for members.

### Tests

- **DB:** the RLS matrix (member, non-member, anon), insert constraints, the rate limit, the claim
  and complete guards.
- **Worker:** meeting selection and the token budget; marker assembly and resolution; output
  validation, including rejecting an unknown or missing marker; claim ordering ahead of meeting
  stages; failure paths, including a missing transcript file.
- **Web:** the button's visibility rules; page states; the `#t-` cue on both players.

### Cost and measurement

- **Measured input size:** two stored transcripts ran 10,160 and 14,162 tokens per meeting-hour
  (88 and 111 minutes).
- **Estimate:** a typical overview reads 4–8 meeting-hours, so 60K–110K input tokens, plus a few
  thousand of output and thinking. That's about $0.40–0.80 on Opus 4.7, and about $1 at most because of the reading
  budget. Each partial meeting adds about 2,000 tokens (~$0.01).
- **Already paid for:** the transcripts are stored, so an overview never re-pays transcription.
- **Record it** in SPEC cost notes, and **measure it** in the Anthropic console on the first few
  overviews.

## Calls made after the builder check (Claude's, Andy can override)

- **Checking the segment ids on insert.** The insert check verifies every id in `segment_ids` belongs
  to `publication_id` and is readable by the caller. Search can return items from every
  publication the caller reads, and the worker reads as service_role, so the check can't be left
  to the worker.
- **Refresh and Try again run on the server.** The `search` Edge Function is server-only, and Server
  Actions are ruled out on Cloudflare Pages. So a GET route under the overview page re-runs the
  search server-side and then inserts the new request as the user. No new browser-called function.
- **`covered_through`** is the latest meeting date among the meetings the overview cites.
- **Citation links survive.** `result` stores each citation's meeting, slugs and start time, not a
  segment id, so a citation still links and reads correctly after a meeting is reset and
  re-segmented (its segment ids change).
- **Reaping.** Extend the existing reaper (`reap_stale_meetings`' window logic) with a sibling
  `reap_stale_topic_overviews` called from the same worker hook, rather than a second schedule.

## Left to the builder

- Prompt wording, within the rules above.
- Visual layout and wording of the pages.
- Polling interval: 3–5 s.
- Whether the rate limit is a trigger or part of the policy.
- Migration file names and the PR split. At least: the migration with tests first, then the
  worker, then the web; each migration PR merges alone (B12).
