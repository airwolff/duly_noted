# Topic Overviews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed-in member turns a search into a saved overview: where things stand, a summary,
and a timeline, each claim linked to the exact moment in the meeting video.

**Architecture:**

- **Queue item.** A `topic_overviews` row is both the saved overview and the queue item.
- **The worker.** It claims requested rows ahead of meeting work. It reads the best-matching
  meetings' stored transcripts in full up to a token budget, and only the matched agenda items of
  the rest. It calls Claude once with `[M{m}-T{t}]` line markers, validates every cited marker, and
  saves resolved citations.
- **The web app.** It inserts requests through a POST route handler (as the user, under RLS) and
  renders the overview and list pages.

**Tech Stack:** Supabase Postgres (RLS, SECURITY DEFINER worker RPCs), Node worker (Anthropic SDK
via the existing `createAnthropicCaller`, Zod, Vitest), Next.js App Router.

**Spec:** `docs/superpowers/specs/2026-12-14-topic-overviews-design.md`

**Prerequisite:** `docs/superpowers/plans/2026-12-14-search-filters-and-full-text.md` is merged and
deployed. This plan uses its:

- `SearchFilters`, `parseSearchFilters`, `searchFiltersToParams`, `describeSearchFilters`
  (apps/web)
- `downloadTranscript` (apps/worker)
- `utteranceLine`, `utterancesInSpan` (packages/shared)

**Change from the spec (plan-time call, flagged to Andy):** the spec has a client component insert
the request with the displayed segment ids. This plan uses one server-side
`POST /{publication}/overviews/new` route handler for "Write an overview", "Refresh" and "Try
again":

- it re-runs the search (deterministic for the same query, filters and data)
- it inserts as the user under RLS
- it redirects with 303

This removes the client insert and needs no new browser-called surface. The form POST matches
`/auth/signout`, a route handler and not a Server Action, which apps/web/CLAUDE.md rules out.

## Global Constraints

- **Keys.** `ANTHROPIC_API_KEY` stays on `apps/worker` only. The model is `claude-opus-4-7`, via the
  existing `createAnthropicCaller` (adaptive thinking, structured outputs). 1M context; $5/$25 per
  MTok.
- **Reading budget.** `OVERVIEW_INPUT_TOKEN_BUDGET = 150_000` estimated input tokens, estimated as
  `Math.ceil(chars / 4)`.
- **Output cap.** `OVERVIEW_MAX_TOKENS = 20_000`. Keep it at or below 21,000: above that, the TS SDK
  refuses a non-streaming request as too long.
- **Rate limit.** `TOPIC_OVERVIEW_DAILY_LIMIT = 20` requests per member per rolling 24 hours.
- **Output bounds** (Zod):

  | Field             | Items | Text per item |
  | ----------------- | ----- | ------------- |
  | `where_it_stands` | 1–5   | 1–400 chars   |
  | `summary`         | 1–4   | 1–600 chars   |
  | `timeline`        | 1–30  | 1–300 chars   |
  | `gaps`            | 0–5   | 1–400 chars   |

  Every claim cites 1–10 markers.

- **New table.** RLS enabled, and its GRANTs, in the same migration. Worker RPCs are SECURITY
  DEFINER, revoked from `public, anon, authenticated`, and granted to `service_role` only. Their
  status writes are guarded on `writing`.
- **Deploy order.** Each migration PR merges alone. Code that uses a migration deploys after it
  (B12, and CLAUDE.md §6 backwards compatibility).
- **LLM output is untrusted.** Zod runs on every parsed object. Any unknown marker, uncited claim
  or foreign excluded id abandons the overview.
- **Commits.** Conventional Commits with no `Co-Authored-By: Claude` trailer; the PR body ends with
  the Claude Code footer.
- **PR gate.** `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`.

## Review Focus

1. **A meeting whose transcript file is missing or unparseable.** Expect it dropped from the prompt
   and named under Gaps, with the overview still written. Abandon only if every meeting fails.
   → Task 4 test.
2. **Every search result in the request is off-topic** (Claude excludes them all and has nothing
   to cite). Expect a `failed` overview with a plain message, not a crash. → Task 4 test.
3. **A segment id that no longer exists** because the meeting was reset after the search. The
   insert must refuse it (Task 1 policy). A row already requested must skip missing ids at claim
   time. → Tasks 1 and 4 tests.
4. **A non-member opening an overview link,** including a signed-in member of no publication and
   an anonymous visitor on the public demo. Expect a 404. → Task 1 RLS test, Task 6 test.
5. **The 21st request in a day.** Expect the search page to show "You've reached today's limit of
   20 overviews", not a 500. → Tasks 1 and 6 tests.

## PR split

| PR  | Tasks   | Notes                                                            |
| --- | ------- | ---------------------------------------------------------------- |
| 1   | 1       | Migration and DB tests. Merges alone.                            |
| 2   | 2, 3, 4 | Shared prompt/schema, worker. After PR 1's Migrate run.          |
| 3   | 5, 6, 7 | Player cue, pages, scope docs. After PR 2 is deployed on Render. |

The first real overview costs about $0.40–0.80. Ask Andy before running one, then record the
measured cost (Anthropic console) in SPEC.

---

### Task 1: `topic_overviews` table, policies and worker RPCs

**Files:**

- Create: `supabase/migrations/20261216120000_topic_overviews.sql`
- Modify: `packages/db/src/types.ts` (table Row/Insert/Update and the 4 RPCs)
- Modify: `packages/db/src/test-sql.ts` (`deletePublications` also deletes `topic_overviews`; the
  publication FK restricts)
- Create: `packages/db/src/topic-overviews.test.ts`

**Interfaces:**

- **Table `public.topic_overviews`:**
  - `id uuid pk default gen_random_uuid()`
  - `publication_id uuid not null references publications on delete restrict`
  - `requested_by uuid references auth.users on delete set null`
  - `requested_by_email text`
  - `query text not null check (char_length(query) between 1 and 500)`
  - `filters jsonb not null default '{}'`
  - `segment_ids uuid[] not null check (cardinality(segment_ids) between 1 and 50)`
  - `meeting_ids uuid[]`
  - `status text not null default 'requested' check (status in ('requested','writing','done','failed'))`
  - `result jsonb`
  - `covered_through date`
  - `last_error text`
  - `created_at`, `updated_at timestamptz not null default now()`
  - `completed_at timestamptz`

  Index on `(status, created_at)` and on `(publication_id, created_at desc)`.

- **RPCs** (all SECURITY DEFINER, service_role only):
  - `claim_topic_overview() returns table (id uuid, publication_id uuid, query text, segment_ids uuid[])`:
    oldest `requested`, `for update skip locked`, set to `writing` and `updated_at = now()`.
  - `complete_topic_overview(p_id uuid, p_result jsonb, p_covered_through date, p_meeting_ids uuid[]) returns void`:
    sets `done`, `completed_at`. Raises `complete_topic_overview: % not in writing state` if no row
    in `writing`.
  - `abandon_topic_overview(p_id uuid, p_error text) returns boolean`: sets `failed`,
    `last_error`. Returns false if the row is not in `writing`.
  - `reap_stale_topic_overviews(p_minutes int default 60) returns int`: moves `writing` rows not
    updated within `p_minutes` to `failed` with `last_error` `'stale: worker interrupted; request a new overview'`.
- **Trigger** `topic_overviews_before_insert()`, SECURITY DEFINER, `before insert`:
  1. Sets `requested_by_email` from `auth.users where id = new.requested_by`.
  2. Raises `'topic_overview_rate_limited'` (errcode `P0001`) when that requester already has 20
     or more rows with `created_at > now() - interval '24 hours'`.
  3. Forces `status = 'requested'`, `result = null`, `meeting_ids = null` and
     `created_at = updated_at = now()`.

  Revoke execute on the trigger function from public.

- [ ] **Step 1: Write the failing DB tests** in `topic-overviews.test.ts`.
  - **Fixtures:** two publications, P (private) and D (`public_read`), each with a published
    meeting and segments. Users: member M of P, member N of D only, and anon.
  - **Cases:** - `member inserts a request for P with P's segment ids`: the row comes back with
    `status 'requested'` and `requested_by_email` equal to M's email. - `insert with requested_by of another user is refused`. - `insert with a segment id from D is refused for P` (the id-ownership check). - `insert with status 'done' or a result is overridden to requested/null`. - `non-member N cannot insert for P, cannot select P's rows`. - `anon cannot select or insert, even for public_read D`. - `member M can read another P member's overview`. - `authenticated cannot update or delete`. - `the 21st insert within 24h raises topic_overview_rate_limited`. Seed 20 rows through
    `execSql` with backdated `created_at` inside the window, plus one outside it, to prove the
    window. - `claim returns the oldest requested row and moves it to writing; a second claim returns
nothing`. - `complete on a non-writing row raises; abandon on a non-writing row returns false`. - `reap moves a writing row older than 60 minutes to failed and leaves a fresh one`. - `authenticated cannot execute claim/complete/abandon/reap`.

- [ ] **Step 2: Run them to verify they fail.** Run: `supabase db reset && pnpm -F @duly-noted/db test -- topic-overviews`.
      Expected: FAIL (relation does not exist).

- [ ] **Step 3: Write the migration.**
  - **RLS:** `alter table … enable row level security`.
  - **Policies:**
    - `select to authenticated using (publication_id in (select publication_id from memberships where user_id = auth.uid()))`.
    - `insert to authenticated with check (`:
      - `requested_by = auth.uid()`
      - the same membership test
      - `and (select count(*) from segments s join meetings m on m.id = s.meeting_id join boards b on b.id = m.board_id join towns t on t.id = b.town_id where s.id = any(segment_ids) and t.publication_id = topic_overviews.publication_id) = cardinality(segment_ids))`

      The subquery runs as the caller, so it also proves the ids are readable.

    - `for all to service_role using (true) with check (true)`.

  - **Grants:**
    - `grant select on public.topic_overviews to authenticated;`
    - `grant insert (publication_id, requested_by, query, filters, segment_ids) on public.topic_overviews to authenticated;`
    - `grant select, insert, update, delete on public.topic_overviews to service_role;`
  - **Trigger:** the trigger function and trigger, as above.
  - **RPCs:** the four RPCs, modeled on `claim_embedding_meeting` and
    `20261212140000_reap_stale_meetings.sql`, with revoke/grant lines as in Global Constraints.
  - **Header comment:** what the table is, the RLS boundary, why the trigger is SECURITY DEFINER
    (reads `auth.users`), and that it is additive.

- [ ] **Step 4: Run them to verify they pass.** Run: `supabase db reset && pnpm -F @duly-noted/db test`.
      Expected: PASS.

- [ ] **Step 5: Commit and open PR 1 alone.**

  `git commit -m "feat(db): topic_overviews table, member-only RLS and worker RPCs"`

---

### Task 2: Overview prompt, markers and output schema (shared)

**Files:**

- Create: `packages/shared/src/overviews/markers.ts`, `markers.test.ts`
- Create: `packages/shared/src/overviews/prompt.ts`, `prompt.test.ts`
- Create: `packages/shared/src/overviews/schema.ts`, `schema.test.ts`
- Create: `packages/shared/src/overviews/index.ts`; export it from the package index

**Interfaces:**

- **Markers (`markers.ts`):**
  - `formatMarker(meetingIdx: number, utteranceIdx: number): string` returns `[M${m}-T${t}]`.
  - `parseMarker(token: string): { meetingIdx: number; utteranceIdx: number } | null`.
- **Prompt input types:**
  - `interface OverviewMeetingInput { meetingIdx: number; townName: string; boardName: string; meetingDate: string; readIn: 'full' | 'part'; agendaItems: { title: string; startSec: number; matchedSegmentId: string | null }[]; utterances: { utteranceIdx: number; startMs: number; line: string }[] }`
  - `interface OverviewPrompt { system: string; user: string; markers: Map<string, { meetingIdx: number; startMs: number; line: string }> }`
- **`buildOverviewPrompt(query: string, filtersLabel: string | null, meetings: OverviewMeetingInput[], gapsNotes: string[]): OverviewPrompt`:**
  - meetings oldest first
  - each utterance line prefixed with its marker
  - agenda-item headings (`## <title>`, plus ` (search match, id <segment uuid>)` when `matchedSegmentId` is set) inserted before the
    first utterance at or after `startSec`
  - `gapsNotes` (dropped or failed meetings) listed for Claude to repeat under Gaps
- **Output schema (`schema.ts`):**
  - `overviewOutputSchema` (Zod) with the Global Constraints bounds:

    ```
    { where_it_stands: {text, markers}[];
      summary: {text, markers}[];
      timeline: {date: 'YYYY-MM-DD', text, markers}[];
      gaps: {text}[];
      excluded_segment_ids: uuid[] }
    ```

  - `overviewJsonSchema`, the same shape for `callStructured`.
  - `type OverviewOutput`.

- **`validateOverviewOutput(out: OverviewOutput, markers: Map<string, unknown>, inputSegmentIds: string[]): string[]`**
  returns the problems as messages: unknown markers, an empty `markers` array, excluded ids not in
  the input, timeline not chronological. An empty array means valid.

- [ ] **Step 1: Write the failing tests**
  - **`markers.test.ts`:**
    - `parseMarker(formatMarker(2, 143))` gives `{2,143}`.
    - `parseMarker('[T5]')`, `'[M-1-T2]'` and `'M2-T3'` each give null.
  - **`prompt.test.ts`:**
    - Markers are unique across meetings: meeting 0 utterance 5 and meeting 1 utterance 5 both
      appear, and `markers.size` equals the total utterance count.
    - A matched agenda item's heading reads `## Transfer station fees (search match, id <uuid>)`.
    - Meetings appear oldest first even if passed newest first.
    - `readIn: 'part'` meetings are labelled "read in part" in their header.
    - The prompt contains no millisecond timestamps (regex `/\b\d{5,}\b/` is absent from `user`).
  - **`schema.test.ts`:**
    - A valid sample parses.
    - 6 `where_it_stands` items fail.
    - A 2000-char summary sentence fails.
    - A timeline date `'Dec 1'` fails.
    - `validateOverviewOutput` reports each of:
      - `unknown marker [M9-T9]`
      - `claim without a citation`
      - `excluded id not in request`
      - `timeline out of order`

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F @duly-noted/shared test -- overviews`.
      Expected: FAIL.

- [ ] **Step 3: Implement.**
  - **The system prompt** (exact rules, wording otherwise the builder's):
    - Write for a reporter researching a story.
    - Cite one or more markers for every bullet, sentence and timeline entry, copying markers
      exactly.
    - State a vote outcome or quote only when a cited line says it.
    - Put off-topic search matches' segment ids in `excluded_segment_ids`.
    - Note under gaps what is missing or unclear, and each meeting read only in part.
    - Name the most recent meeting in `where_it_stands`.

- [ ] **Step 4: Run them to verify they pass.** Run: `pnpm -F @duly-noted/shared test`. Expected: PASS.

- [ ] **Step 5: Commit**

  `git commit -m "feat(shared): topic overview prompt, line markers and output schema"`

---

### Task 3: Picking what Claude reads

**Files:**

- Create: `apps/worker/src/overviews/plan-reading.ts`, `plan-reading.test.ts`

**Interfaces:**

- `interface CandidateMeeting { meetingId: string; bestRank: number; meetingDate: string; fullChars: number; matchedSpans: { segmentId: string; startSec: number; endSec: number; chars: number }[] }`
- `interface ReadingPlan { full: string[]; part: string[]; dropped: string[] }` (meeting ids)
- `planReading(candidates: CandidateMeeting[], budgetTokens: number): ReadingPlan`
- `estimateTokens(chars: number): number` returns `Math.ceil(chars / 4)`

Algorithm, in rank order (lowest `bestRank` first):

1. **Reserve partial reads.** Start from the sum of every meeting's matched-span tokens; that's
   the cost if every meeting is read in part.
2. **Promote to full reads.** Walk the ranking. Promote a meeting to `full` when
   `reserved - itsPartTokens + itsFullTokens <= budget`; otherwise it stays `part`.
3. **Drop when over budget.** If the all-partial cost alone exceeds the budget, drop the
   lowest-ranked meetings into `dropped` until it fits. Then run step 2 on the rest.

- [ ] **Step 1: Write the failing tests**
  - Three small meetings under budget → all `full`.
  - The top meeting is too big for full but the next two fit → top is `part`, the next two
    `full`. That's intended: rank order with skip, not stop.
  - Thirty meetings whose partial spans alone exceed the budget → the lowest-ranked are `dropped`,
    and `full`+`part`+`dropped` covers every input exactly once.
  - Empty input → all lists empty.

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F worker test -- plan-reading`. Expected: FAIL.
- [ ] **Step 3: Implement `planReading` and `estimateTokens`.**
- [ ] **Step 4: Run them to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit**

  `git commit -m "feat(worker): choose which meetings an overview reads in full"`

---

### Task 4: Overview worker stage

**Files:**

- Create: `apps/worker/src/overviews/run.ts`, `run.test.ts`
- Modify: `apps/worker/src/pipeline/run.ts` (call it first in `runPipelineOnce`; widen
  `RunOutcome`)
- Modify: `apps/worker/src/poll-loop.ts` (`logOutcome` cases)
- Modify: `apps/worker/src/index.ts:46` (reap also calls `reap_stale_topic_overviews`)
- Create: `apps/worker/src/overviews/reap.ts`, plus its test

**Interfaces:**

- Consumes:
  - Task 1 RPCs
  - Task 2 `buildOverviewPrompt`, `overviewOutputSchema`, `overviewJsonSchema`,
    `validateOverviewOutput`, `parseMarker`
  - Task 3 `planReading`
  - `downloadTranscript`, `utteranceLine`, `utterancesInSpan` (prerequisite plan)
- Produces:
  - `type OverviewOutcome = { kind: 'idle' } | { kind: 'overview_done'; overviewId: string; meetings: number } | { kind: 'overview_failed'; overviewId: string; message: string }`
  - `runTopicOverviewOnce(deps: { supabase: SupabaseClient<Database>; callStructured: CallStructured; budgetTokens?: number }): Promise<OverviewOutcome>`
  - `reapStaleTopicOverviews(supabase): Promise<number>`
  - **Stored `result` jsonb** (read by Task 6), in `type StoredOverview`, exported from
    `packages/shared/src/overviews/schema.ts`. Add it there in this task:

    ```
    { where_it_stands: {text, citations: Citation[]}[]; summary: …; timeline: {date, text, citations}[];
      gaps: {text}[]; excluded_segment_ids: string[];
      meetings: {meetingId, townSlug, boardSlug, townName, boardName, meetingDate, readIn: 'full'|'part'}[] }
    Citation = { meetingId, townSlug, boardSlug, meetingDate, seconds, agendaItemTitle, line }
    ```

**Steps inside `runTopicOverviewOnce`:**

1. Claim; return idle if none.
2. Load the segments for `segment_ids` with service_role: `id, meeting_id, title,
start_time_seconds, end_time_seconds`, joined to the meeting's `meeting_date`,
   `transcript_url`, and board and town slugs and names. Missing ids are skipped.
3. Group by meeting. `bestRank` is the lowest index in `segment_ids`.
4. Download each meeting's transcript. A failed download drops that meeting into a gaps note.
5. `planReading`; build the inputs, where `part` meetings carry only `utterancesInSpan` of their
   matched spans.
6. Build the prompt; call `callStructured({ systemPrompt, userPrompt, jsonSchema, maxTokens: OVERVIEW_MAX_TOKENS })`;
   Zod parse; `validateOverviewOutput`.
7. Resolve markers to citations, and compute `covered_through` as the latest meeting date among
   cited meetings.
8. `complete_topic_overview`.

**Failure handling:** any throw after the claim, or any validation problem, goes to
`abandon_topic_overview` with the message:

- `validation: <problems joined by '; '>` for a validation problem
- `no meetings could be read` when every download failed
- `nothing to cite` when the output cites nothing because every input was excluded

If abandon returns false, return a `overview_failed` outcome with a "lost" note in the message and
log it; no write.

- [ ] **Step 1: Write the failing tests** (`run.test.ts`, fakes for supabase and callStructured, as
      in `summarize.test.ts`):
  - `idle when nothing is claimed`.
  - `writes an overview with resolved citations`: the stored `result.timeline[0].citations[0]` has
    `seconds` equal to `Math.floor(utterance.start/1000)`, the meeting's slugs, and the trimmed
    line.
  - `abandons with validation: unknown marker [M9-T9]` when the model cites an unissued marker.
  - `abandons when a claim has no markers`.
  - `drops a meeting whose transcript download fails, names it in gaps, and still completes`.
  - `abandons with 'no meetings could be read' when every download fails`.
  - `skips segment ids that no longer exist`.
  - `part meetings send only their matched spans`: the prompt has no utterance outside the span.
  - `covered_through is the latest cited meeting date, not the latest input`.
  - `runPipelineOnce runs a requested overview before embedding work` (in `pipeline/run.test.ts`).
  - `reap sums meetings and overviews`.

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F worker test`. Expected: FAIL.

- [ ] **Step 3: Implement**
  - The steps and failure handling above.
  - `RunOutcome` gains `OverviewOutcome`'s non-idle members.
  - `logOutcome` gets two cases, which log `overview done id=… meetings=…` and
    `overview failed id=… message=…`.
  - `index.ts`: `reap: async () => (await reapStaleMeetings(supabase)) + (await reapStaleTopicOverviews(supabase))`.

- [ ] **Step 4: Run them to verify they pass.** Run: `pnpm -F worker test && pnpm -F worker typecheck && supabase db reset && pnpm -r test`.
      Expected: PASS, including the worker e2e test.

- [ ] **Step 5: Commit and open PR 2** (Tasks 2–4) after PR 1's Migrate run is green and the
      table exists in cloud (PostgREST `topic_overviews?select=id&limit=0` returns 200).

  `git commit -m "feat(worker): write topic overviews from full meeting transcripts"`

---

### Task 5: `#t-<seconds>` player cue

**Files:**

- Modify: `apps/web/src/components/meeting-player.tsx:70-75`
- Create: `apps/web/src/lib/cue-hash.ts`, `cue-hash.test.ts`
- Modify: `apps/web/src/components/hls-player.test.tsx` (or add a `meeting-player.test.tsx`)

**Interfaces:**

- `parseCueHash(hash: string): { kind: 'segment'; id: string } | { kind: 'time'; seconds: number } | null`.
  `#t-754` gives `{time, 754}`; `#t-` with non-digits gives null; `#segment-<id>` keeps working.
- **`MeetingPlayer`:**
  - A `time` cue sets the start to `seconds`, with no autoplay. The active segment is the one
    whose span contains it.
  - The excerpt shown in a fallback panel is that segment's excerpt.

- [ ] **Step 1: Write the failing tests**
  - `parseCueHash` cases as above.
  - A component test: with `window.location.hash = '#t-754'`, the HLS player receives
    `startSeconds 754` and the YouTube embed's iframe `src` contains `start=754`.

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F web test -- cue-hash meeting-player`. Expected: FAIL.
- [ ] **Step 3: Implement.** Widen `Cue` to carry `startSeconds` directly; the segment becomes
      optional.
- [ ] **Step 4: Run them to verify they pass.** Expected: PASS.
- [ ] **Step 5: Commit**

  `git commit -m "feat(web): cue a meeting's player to any second with #t-"`

---

### Task 6: Overview request route, pages and header link

**Files:**

- Modify: `apps/web/src/lib/viewer.ts` (`Viewer` gains `isMember: boolean`, from the same
  memberships query without the role filter) and `viewer.test.ts`
- Modify: `apps/web/src/components/account-links.tsx` ("Overviews" link for members) and its test
- Create: `apps/web/src/app/[publication]/overviews/new/route.ts` (POST)
- Create: `apps/web/src/app/[publication]/overviews/page.tsx` (list)
- Create: `apps/web/src/app/[publication]/overviews/[id]/page.tsx`
- Create: `apps/web/src/components/overview-refresher.tsx` (`// client: polls with router.refresh()`)
- Create: `apps/web/src/components/write-overview-button.tsx` (server component: a `<form method="post">`
  with hidden `q` and filter fields)
- Create: `apps/web/src/lib/overview-request.ts`, `overview-request.test.ts`
- Modify: `apps/web/src/app/[publication]/search/page.tsx` (render the button for members when
  there are results; show `?overview_error=` messages)

**Interfaces:**

- **`buildOverviewInsert(publicationId: string, userId: string, query: string, filters: SearchFilters, results: { segment_id: string }[]): { publication_id; requested_by; query; filters; segment_ids }`.**
  Takes at most 50 ids in rank order, and throws `no_results` on an empty list.
- **`overviewErrorMessage(code: string): string`:**

  | Code            | Message                                                             |
  | --------------- | ------------------------------------------------------------------- |
  | `rate_limited`  | "You've reached today's limit of 20 overviews. Try again tomorrow." |
  | `no_results`    | "Search found nothing to write about."                              |
  | `search_failed` | "Search failed, so no overview was started. Try again."             |
  | anything else   | "Something went wrong starting the overview."                       |

- **`POST /{publication}/overviews/new`:**
  1. Read form data `q`, `town`, `board`, `from`, `to`, `types` through `parseSearchFilters`.
  2. Get the user, or 303 to `/login?redirectTo=…`.
  3. Resolve the publication.
  4. `functions.invoke('search', { body: { query, match_count: 50, ...filters } })`.
  5. Insert with the user's server client.
  6. On success, 303 to `/{publication}/overviews/{id}`.
  7. On any error, 303 back to the search URL with `overview_error=<code>`, where a Postgres
     message containing `topic_overview_rate_limited` maps to `rate_limited`.

- **Overview page:**
  - Selects `id, query, filters, status, result, covered_through, last_error, requested_by_email, created_at, completed_at`
    through RLS; `notFound()` when there's no row.
  - **`requested`/`writing`:** "Writing your overview… this usually takes under a minute" plus
    `<OverviewRefresher intervalMs={4000} />`.
  - **`done`:** renders "Where it stands", "Summary", "Timeline" and "Gaps" from `StoredOverview`.
    - Each citation is a link to `/{pub}/{townSlug}/{boardSlug}/{meetingId}#t-{seconds}`, titled
      with the cited line.
    - A meta line: "Requested by {email} on {date} · covers meetings through {date} · from search
      “{query}” {filters}". The search part links back to the filtered search.
    - A "Refresh" form posting the same `q` and filters to `/overviews/new`.
  - **`failed`:** "This overview couldn't be written." The raw `last_error` goes in a
    `<details>`, plus a "Try again" form (same post).
- **List page:** the 50 newest rows, with query, `describeSearchFilters`, email, date and status.
  `notFound()` for non-members, using `viewer.isMember`.

- [ ] **Step 1: Write the failing tests**
  - **`overview-request.test.ts`:**
    - The insert takes ids in order.
    - It caps at 50.
    - It throws `no_results` on `[]`.
    - The error-message mapping, including the default.
  - **`viewer.test.ts`:**
    - A non-admin member gets `isMember: true, isAdmin: false`.
    - A signed-in non-member gets `isMember: false`.
  - **`account-links.test.tsx`:** "Overviews" shows for a member and not for a non-member.
  - **A route test** for `POST /overviews/new` with a fake Supabase:
    - success → 303 to `/demo/overviews/<id>`
    - a rate-limit error → 303 to `/demo/search?q=…&overview_error=rate_limited`
    - no session → 303 to `/login?redirectTo=…`

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F web test`. Expected: FAIL.

- [ ] **Step 3: Implement the files above.** Server components by default. `OverviewRefresher` is
      the only client component; it clears its interval on unmount.

- [ ] **Step 4: Run the checks to verify they pass.** Run: `pnpm -F web test && pnpm -F web typecheck && pnpm -F web build`.
      Expected: PASS. The build lists `ƒ Middleware` and the new routes.

- [ ] **Step 5: Commit**

  `git commit -m "feat(web): request, view and list topic overviews"`

---

### Task 7: Scope ratification and docs

**Files:**

- Create: `docs/adr/0029-topic-overviews.md`, covering:
  - the decision (a worker queue, not an Edge Function)
  - what Claude reads: the full transcripts of the best-matching meetings within a 150K-token
    budget, plus the matched items of the rest
  - `[M-T]` markers
  - members only
  - requester emails visible to fellow members
  - the rate limit
  - cost (~$0.40–0.80, ~$1 max)
  - the rejected alternatives from the spec's Approaches tables
- Modify: root `CLAUDE.md`:
  - **§7:** add that topic overviews (ADR 0029) are in scope. Claim grounding stays limited to
    cited transcript lines with timestamp links.
  - **§6:** unchanged. LLM calls stay in `apps/worker`. The SECURITY DEFINER insert trigger is not
    an RPC and is granted to no API role; record that reasoning in ADR 0029, not as a new
    CLAUDE.md exception.
- Modify: `apps/web/CLAUDE.md`:
  - **§2 Routing:** the `/overviews` routes, members-only.
  - **§3:** the POST route-handler pattern for overview requests.
  - **§5:** the `#t-` cue.
- Modify: `SPEC.md`:
  - a "Topic overviews" section: table, RPCs, worker step, pages
  - the cost line in the cost section (estimate, to be replaced by the first measured overview)
  - the Backlog entry closed

- [ ] **Step 1: Make the edits.** Run `pnpm format:check`. Expected: PASS.
- [ ] **Step 2: Commit and open PR 3** (Tasks 5–7) after PR 2 is live on Render (worker logs show a
      tick after the deploy time).

  `git commit -m "docs: ratify topic overviews (ADR 0029)"`

- [ ] **Step 3: First live overview** (after PR 3 deploys, with Andy's go-ahead, ~$0.40–0.80):
  1. Sign in as a member, search a topic that spans several meetings, and click "Write an
     overview".
  2. Confirm it reaches `done`, and that two citation links open the video at the cited moment.
  3. Record the Anthropic console cost in SPEC's cost notes.
