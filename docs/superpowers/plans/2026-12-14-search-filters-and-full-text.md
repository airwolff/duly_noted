# Search Filters and Full-Text Indexing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Search indexes each agenda item's complete transcript text, and readers can filter results
by town, board, date range and agenda-item type, with every filter in the URL.

**Architecture:** A new `segments.transcript_text` column, written by segmentation and backfilled
once, feeds the keyword index (`search_tsv`) and the embeddings. `search_segments` gains five
optional filter parameters applied inside both search arms before the top-N cut. The `search` Edge
Function passes them through, and the search page renders a plain GET form.

**Tech Stack:** Supabase Postgres (SQL migrations, RLS), Deno Edge Function (Zod), Node worker
(Vitest), Next.js App Router server components.

**Spec:** `docs/superpowers/specs/2026-12-14-search-filters-and-full-text-design.md`

## Global Constraints

- Migrations are append-only and backwards-compatible with the deployed worker and Edge Function.
  DROP-side DDL uses `if exists`; CREATE-side stays bare.
- Each PR that contains a migration merges alone, and the next merge waits for its Migrate run to
  finish (B12).
- Never run `supabase db push --linked`. Cloud migrations apply only through the Migrate workflow.
- `search_segments` stays SECURITY INVOKER (it runs as the caller, so RLS decides).
- Re-adding `search_tsv` drops anon's column grant on it. Re-grant
  `select (search_tsv) on public.segments to anon` in the same migration.
- Embedding input is at most 30,000 characters (under `text-embedding-3-small`'s 8,191-token limit).
- Filters are plain: no per-value counts, no autocomplete, no `ts_headline`.
- The filter form is server-rendered; no client component.
- Commits are Conventional Commits with no `Co-Authored-By: Claude` trailer. The PR body ends with
  the Claude Code footer.
- PR gate: `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`, plus
  `pnpm functions:check` when `supabase/functions/` or a module it imports changed.

## Review Focus

1. **A filter that matches nothing** (a town with no published meetings, or a date range before the
   archive). Expect the normal "No agenda items matched" message, not an error. → Task 5 test.
2. **Tampered URLs** (`from` after `to`, an unknown type, a bad date, a board slug from another
   town). Expect the page to ignore the bad value and search without it, never a 500. → Task 6
   test.
3. **Agenda items with no transcript text yet** (`transcript_text` null, before the backfill or
   from an old worker). Search and embedding must fall back to the excerpt. → Tasks 1 and 2 tests.
4. **An agenda item longer than the embedding limit.** Expect the input truncated to 30,000
   characters, not an OpenAI 400 that fails the meeting. → Task 2 test.
5. **"Show more" on a filtered search keeps the filters.** → Task 6 test.

## PR split

| PR  | Tasks   | Notes                                                                          |
| --- | ------- | ------------------------------------------------------------------------------ |
| 1   | 1, 2, 3 | Migration + worker + backfill script. Merges alone.                            |
| 2   | 4       | Filter migration only. Merges alone, after PR 1's Migrate run.                 |
| 3   | 5, 6, 7 | Edge Function, page, scope docs. Only after PR 2's migration is live in cloud. |

The backfill (Task 3) runs against production only after PR 1 is deployed, and only with Andy's
go-ahead. It costs under a cent.

---

### Task 1: `transcript_text` column, keyword index and RPCs

**Files:**

- Create: `supabase/migrations/20261215120000_segments_transcript_text.sql`
- Modify: `packages/db/src/types.ts` (add `transcript_text: string | null` to the `segments`
  Row/Insert/Update)
- Create: `packages/db/src/segments-transcript-text.test.ts`

**Interfaces:**

- Produces:
  - column `public.segments.transcript_text text` (nullable)
  - `complete_segmentation(p_meeting_id uuid, p_segments jsonb)`, same signature, now inserting
    `s ->> 'transcript_text'`
  - `claim_embedding_meeting()`, whose `segments` jsonb objects gain a `transcript_text` key
    (string or null)

- [ ] **Step 1: Write the failing DB test** (`describe.skipIf(env === null)`, fixtures via
      `execSql` as in `search-segments.test.ts`, on a `public_read` publication):
  - `it('matches a word that appears only in transcript_text')`: insert a published meeting with a
    segment whose title, description and excerpt lack `TOKEN` but whose `transcript_text` contains
    it. The anon `search_segments` call with `query_text: TOKEN` returns that segment's id.
  - `it('falls back to the excerpt when transcript_text is null')`: a segment with only
    `transcript_excerpt` containing `TOKEN2` is still found.
  - `it('anon can still run search_segments after the column change')`: no permission error.

- [ ] **Step 2: Run it to verify it fails**

  Run: `supabase db reset && pnpm -F @duly-noted/db test -- segments-transcript-text`
  Expected: FAIL (`column "transcript_text" … does not exist`).

- [ ] **Step 3: Write the migration.** In this order, in one file:
  1. `alter table public.segments add column transcript_text text;`
  2. `drop index if exists public.segments_search_tsv_gin_idx;`, then
     `alter table public.segments drop column if exists search_tsv;`
  3. Re-add `search_tsv` exactly as `20260511184530_slice_6_search_schema.sql:65` defines it, except
     the C-weight input becomes `coalesce(transcript_text, transcript_excerpt, '')`.
  4. Recreate `segments_search_tsv_gin_idx` (`using gin (search_tsv)`).
  5. `grant select (search_tsv) on public.segments to anon;`. Authenticated and service_role hold
     table-wide grants, which cover new columns.
  6. `create or replace` `complete_segmentation` and `claim_embedding_meeting`, copied from their
     current definitions (`20260509200337…:complete_segmentation`,
     `20260511184530…:claim_embedding_meeting`), adding `transcript_text` to the insert column list
     and select and to `jsonb_build_object`. Keep the revoke and grant lines.

  Add a header comment: why, what it's backwards-compatible with (an old worker sends no
  `transcript_text`, so the value is null), and the grant re-issue.

- [ ] **Step 4: Run the test to verify it passes**

  Run: `supabase db reset && pnpm -F @duly-noted/db test`
  Expected: all PASS, including the existing `search-segments.test.ts` and `rls.test.ts`.

- [ ] **Step 5: Commit**

  `git commit -m "feat(search): index each agenda item's full transcript text"`

---

### Task 2: Segmentation writes `transcript_text`; embeddings use it

**Files:**

- Create: `packages/shared/src/transcript/spans.ts`, `packages/shared/src/transcript/spans.test.ts`
  (export from the package index)
- Modify: `packages/shared/src/embedding/inputs.ts` and `inputs.test.ts`
- Modify: `apps/worker/src/pipeline/segment.ts:309-325` and `segment.test.ts`
- Modify: `apps/worker/src/embedding/run.ts:23-29, 97-103` and `run.test.ts`

**Interfaces:**

- Consumes: the Task 1 column and RPC shapes.
- Produces (used by Task 3 and by the overviews plan):
  - `utteranceLine(u: Utterance): string` returns `"${speaker}: ${text}"`, or `text` when there is
    no speaker. `Utterance` is from `segmentation/t-tokens.ts`.
  - `utterancesInSpan(utterances: Utterance[], startSec: number, endSec: number): Utterance[]`
    returns the utterances with `start >= startSec*1000 && start < endSec*1000`.
  - `spanText(utterances: Utterance[], startSec: number, endSec: number): string` returns the
    span's `utteranceLine`s joined with `\n`.
  - `EMBEDDING_INPUT_MAX_CHARS = 30_000`
  - `EmbeddingInputFields` gains `transcript_text?: string | null`.

- [ ] **Step 1: Write the failing tests**
  - `spans.test.ts`:
    - `utterancesInSpan` includes an utterance starting exactly at `startSec`, and excludes one
      starting exactly at `endSec`.
    - `spanText` joins with `\n` and prefixes the speaker.
  - `inputs.test.ts`:
    - With `transcript_text: 'full text'` the input ends with `full text` and doesn't contain the
      excerpt.
    - With `transcript_text: null` it uses the excerpt.
    - A 50,000-character `transcript_text` gives `input.length === 30_000`.
  - `segment.test.ts`: the `complete_segmentation` payload has a `transcript_text` per segment:
    - it equals the chapter's utterance lines **without** `[T{n}]` tokens
    - it is not truncated (a chapter over 500 characters keeps its full length)
    - `transcript_excerpt` is unchanged (first 500 characters, as today)
  - `run.test.ts`:
    - A claimed segment with `transcript_text` embeds that text.
    - A claimed segment without the key (an old RPC shape) still parses and embeds the excerpt.

- [ ] **Step 2: Run them to verify they fail**

  Run: `pnpm -F @duly-noted/shared test && pnpm -F worker test`
  Expected: FAIL on the new cases.

- [ ] **Step 3: Implement**
  - **`spans.ts`:** the three functions above.
  - **`buildEmbeddingInput`:** joins title, description and `transcript_text ?? transcript_excerpt`
    (trimmed), then `.slice(0, EMBEDDING_INPUT_MAX_CHARS)`. Keep the empty-input throw.
  - **`segment.ts`:** build `transcriptText` from `utterances.slice(startIdx, endIdx + 1)` with
    `utteranceLine`, joined by `\n`, and push it as `transcript_text`.
  - **`run.ts`:** `claimSegmentSchema` gets `transcript_text: z.string().nullable().optional()`;
    pass it to `buildEmbeddingInput`.

- [ ] **Step 4: Run the tests to verify they pass**

  Run: `pnpm -F @duly-noted/shared test && pnpm -F worker test`
  Expected: PASS. Then run `supabase db reset && pnpm -r test`; the worker e2e test in `db-tests`
  exercises `complete_segmentation` end to end.

- [ ] **Step 5: Commit**

  `git commit -m "feat(worker): write full agenda-item text at segmentation and embed it"`

---

### Task 3: One-off backfill script

**Files:**

- Create: `apps/worker/scripts/backfill-transcript-text.ts`
- Create: `apps/worker/src/pipeline/transcript.ts`: move `downloadTranscript`,
  `transcriptArtifactSchema` and `BUCKET` out of `segment.ts`, which re-imports them.
- Create: `apps/worker/src/pipeline/transcript.test.ts`
- Modify: `apps/worker/package.json`: add
  `"backfill:transcript-text": "tsx --env-file=.env.local scripts/backfill-transcript-text.ts"`

**Interfaces:**

- Produces:
  - `downloadTranscript(supabase: SupabaseClient<Database>, storagePath: string): Promise<Utterance[]>`,
    exported from `pipeline/transcript.ts`. The overviews plan uses it.
  - `backfillMeeting(deps: { supabase; embed: CallEmbedder; utterances: Utterance[] }, meetingId: string): Promise<{ segments: number }>`,
    exported from the script module so it can be tested.

- [ ] **Step 1: Write the failing test** in `transcript.test.ts`:
  - `downloadTranscript` parses a fake Storage blob into utterances.
  - It throws `transcript has no utterances` on an empty list.

  Add a `backfillMeeting` test in `apps/worker/src/pipeline/backfill-transcript-text.test.ts`,
  importing the function from the script. Given 3 segments and their spans, it:
  - updates each segment with `spanText(...)`
  - calls `embed` once with 3 inputs built by `buildEmbeddingInput`
  - writes each `embedding`

- [ ] **Step 2: Run it to verify it fails.** Run: `pnpm -F worker test`. Expected: FAIL.

- [ ] **Step 3: Implement.** Mirror `scripts/backfill-embeddings.ts`:
  - **Clients:** `loadEnv`, `createServiceClient`, `createOpenAIEmbedder`.
  - **Meetings:** select `id, transcript_url` from `meetings` where `status = 'published'`.
  - **Per meeting:** 1. download the transcript 2. select its segments (`id, title, description, transcript_excerpt, start_time_seconds,
end_time_seconds`) 3. update each segment's `transcript_text` with
    `.from('segments').update(...).eq('id', …)` 4. embed every segment, and update `embedding` (pgvector text literal, as the existing script
    does)
  - **Logging:** one line per meeting, then a total.
  - **Safety:** writes only `transcript_text` and `embedding`, never `status`. Re-running is
    harmless.

- [ ] **Step 4: Run the tests to verify they pass.** Run: `pnpm -F worker test && pnpm -F worker typecheck`.
      Expected: PASS.

- [ ] **Step 5: Commit**

  `git commit -m "feat(worker): one-off backfill of full agenda-item text and embeddings"`

- [ ] **Step 6: Open PR 1** (Tasks 1–3) and run the full PR gate. After it merges and Render has
      deployed (~20 minutes):
  1. Ask Andy before running `pnpm -F worker backfill:transcript-text` against production. It
     costs under a cent.
  2. Then verify with a PostgREST count: `segments?select=id&transcript_text=is.null` returns 0
     rows for published meetings.

---

### Task 4: `search_segments` filter parameters

**Files:**

- Create: `supabase/migrations/20261215130000_search_segments_filters.sql`
- Modify: `packages/db/src/types.ts` (`search_segments` Args gain the five optional params)
- Create: `packages/db/src/search-filters.test.ts`

**Interfaces:**

- Produces:
  `search_segments(query_text text, query_embedding vector(1536), match_count int, full_text_weight float default 1.0, semantic_weight float default 1.0, rrf_k int default 50, p_town_slug text default null, p_board_slug text default null, p_date_from date default null, p_date_to date default null, p_marker_types text[] default null)`
  with the same return columns.

- [ ] **Step 1: Write the failing DB test.**
  - **Fixtures:** a `public_read` publication with two towns (`alpha`, `beta`), each with a
    `select-board`. Three published meetings dated 2026-01-10 (alpha), 2026-06-10 (alpha) and
    2026-06-10 (beta). Each has one segment containing `TOKEN`; the marker types are `VOTE`,
    `DISCUSSION` and `VOTE`.
  - **Cases** (anon client, `query_text: TOKEN`, uniform embedding):
    - `no filters returns all three`
    - `p_town_slug 'alpha' returns two`
    - `p_town_slug 'alpha' + p_board_slug 'select-board' returns two; 'beta' returns one`
    - `p_date_from '2026-06-10' returns the two June items (inclusive)`
    - `p_date_to '2026-01-10' returns one (inclusive)`
    - `p_marker_types ['VOTE'] returns two`
    - `a town with no meetings returns zero rows, no error`
    - `filters narrow before the cut`: insert 60 extra matching segments in beta with a higher
      rank. `match_count 50` with `p_town_slug 'alpha'` still returns both alpha items.
    - `the old 3-argument call still works` (named args without the new params)

- [ ] **Step 2: Run it to verify it fails.** Run: `supabase db reset && pnpm -F @duly-noted/db test -- search-filters`.
      Expected: FAIL (`function … does not exist` for the named filter args).

- [ ] **Step 3: Write the migration.**
  1. `drop function if exists public.search_segments(text, extensions.vector, int, float, float, int);`
  2. `create function public.search_segments(...)` with the new signature, the body copied from
     `20261213120000_search_semantic_distance_cutoff.sql`, plus:
     - **Joins:** in both the `full_text` and `semantic` CTEs, join `meetings m`, `boards b` and
       `towns t` on `s.meeting_id` / `m.board_id` / `b.town_id`.
     - **Filters:** `and (p_town_slug is null or t.slug = p_town_slug)`, the same for
       `p_board_slug`/`b.slug`, `p_date_from`/`m.meeting_date >=`, `p_date_to`/`m.meeting_date <=`,
       and `p_marker_types`/`s.marker_type = any(p_marker_types)`.
     - Keep the 0.75 cut-off, RRF, `language sql stable`, the `search_path`, and **no** SECURITY
       DEFINER.
  3. Re-issue the grants for the new signature: `grant execute … to anon, authenticated` as the
     current migration does. Revoke from public first.

  Header comment: drop-and-create in one transaction, so there's never an overload. Old callers
  resolve because the new params default to null.

- [ ] **Step 4: Run the tests to verify they pass.** Run: `supabase db reset && pnpm -F @duly-noted/db test`.
      Expected: PASS, including `search-segments.test.ts`.

- [ ] **Step 5: Commit and open PR 2 alone.**

  `git commit -m "feat(search): optional town, board, date and type filters in search_segments"`

---

### Task 5: `search` Edge Function accepts filters

**Files:**

- Modify: `supabase/functions/search/handler.ts:25-28, 97-101`
- Modify: `supabase/functions/search/handler.test.ts`

**Interfaces:**

- Consumes: Task 4's RPC params.
- Produces: the request body
  `{ query, match_count?, town?, board?, from?, to?, types? }`, where:
  - `town` and `board` are slugs (`/^[a-z0-9-]{1,64}$/`)
  - `from` and `to` are `YYYY-MM-DD`
  - `types` is a non-empty array of
    `'AGENDA_ITEM'|'PUBLIC_COMMENT'|'DISCUSSION'|'VOTE'|'PROCEDURE'`

- [ ] **Step 1: Write the failing tests**
  - Add to `invalidBodies`:
    - `board without town`
    - `from after to`
    - `an unknown type`
    - `a malformed date`
    - `an empty types array`

    Each returns 400 before any vendor call.

  - `Deno.test('passes filters to search_segments')`: the RPC args deep-equal
    `{ query_text, query_embedding, match_count, p_town_slug: 'alpha', p_board_slug: 'select-board', p_date_from: '2026-01-01', p_date_to: '2026-12-31', p_marker_types: ['VOTE'] }`.
  - `Deno.test('omits filter args when none are given')`: the RPC args have only the original three
    keys.

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm functions:check`. Expected: FAIL.

- [ ] **Step 3: Implement.** Extend `requestSchema` with the fields above, and `.refine` both
      `board ⇒ town` and `from ≤ to`. Add the `p_*` keys to the RPC args only when the field is present.

- [ ] **Step 4: Run them to verify they pass.** Run: `pnpm functions:check`. Expected: PASS.

- [ ] **Step 5: Commit**

  `git commit -m "feat(search): pass filters through the search Edge Function"`

---

### Task 6: Filter form on the search page

**Files:**

- Create: `apps/web/src/lib/search-filters.ts`, `apps/web/src/lib/search-filters.test.ts`
- Create: `apps/web/src/components/search-filters-form.tsx` (server component)
- Modify: `apps/web/src/app/[publication]/search/page.tsx`

**Interfaces:**

- Produces (the overviews plan reuses these):
  - `interface SearchFilters { town?: string; board?: string; from?: string; to?: string; types?: MarkerType[] }`, where `MarkerType` and `MARKER_TYPES` come from `@duly-noted/shared`
    (`segmentation/taxonomy.ts`)
  - `parseSearchFilters(sp: Record<string, string | string[] | undefined>): SearchFilters`. Drops
    any invalid value silently. Board comes from the URL as `board=<town>/<board>`; this sets both
    `town` and `board`, and overrides a conflicting `town`.
  - `searchFiltersToParams(f: SearchFilters): URLSearchParams`. The inverse, writing `board` as
    `<town>/<board>` and `types` as repeated keys.
  - `describeSearchFilters(f: SearchFilters, names: { towns: Map<string,string>; boards: Map<string,string> }): string | null`
    returns, for example, `"Union · Select Board · Jun 1, 2026 – Dec 31, 2026 · Votes"`, or null
    when no filters are set.

- [ ] **Step 1: Write the failing tests** (`search-filters.test.ts`):
  - **Round trip:** `parseSearchFilters(Object.fromEntries(searchFiltersToParams(f)))` returns `f`,
    with `types` handled as repeated keys.
  - **Invalid values are dropped:**
    - `from=2026-13-01`
    - `types=BOGUS`
    - `from` after `to` (both dropped)
    - `board=nonslash`
  - **Board sets town:** `board=union/select-board` gives
    `{ town: 'union', board: 'select-board' }`, even with `town=thomaston`.
  - **No filters:** `describeSearchFilters` returns null for `{}`.

- [ ] **Step 2: Run them to verify they fail.** Run: `pnpm -F web test -- search-filters`. Expected: FAIL.

- [ ] **Step 3: Implement**
  - **`search-filters.ts`:** the functions above.
  - **`SearchFiltersForm`:** props `{ query, filters, towns: {slug,name}[], boards: {townSlug, townName, slug, name}[] }`,
    a `<form method="get">` containing:
    - a hidden `q`
    - a town `<select name="town">` with an "All towns" option
    - a board `<select name="board">` with `<optgroup>` per town and values `town/board`
    - two `<input type="date">` named `from` and `to`
    - five checkboxes named `types`
    - an "Apply" button
    - a "Clear filters" link to `?q=<query>`
  - **`page.tsx`:**
    - Parse the filters, and load the towns and boards for the publication through RLS. Select
      only `slug, name` and the boards' town slug and name.
    - Pass the filters into `functions.invoke('search', { body: { query, match_count, ...filters } })`.
    - Build `showMoreHref` from `searchFiltersToParams` plus `q` and `more=1`.
    - Show the `describeSearchFilters` line above the results.

- [ ] **Step 4: Run them to verify they pass.** Run: `pnpm -F web test && pnpm -F web typecheck && pnpm -F web build`.
      Expected: PASS, and the build output still shows `ƒ Middleware`.

- [ ] **Step 5: Commit**

  `git commit -m "feat(web): filter search by town, board, dates and item type"`

---

### Task 7: Scope ratification and docs

**Files:**

- Modify: root `CLAUDE.md` §7. Replace "Faceted filters on the search route" with: "Faceted
  filters with per-value counts on the search route". Add a sentence saying plain filters
  (town, board, date range, item type) shipped 2026-12 per ADR 0021's amendment.
- Modify: `docs/adr/0021-hybrid-search-postgres-fts-pgvector-rrf.md`. Add an "Amendment (2026-12-14)" section:
  - full-text indexing via `transcript_text`
  - the filter parameters
  - what stays deferred
- Modify: `SPEC.md`: the `search_segments` bullet at :648, and the anon column-grant paragraph
  at :876 (`search_tsv` is re-granted). Record:
  - the new column
  - the backfill
  - the filter params
  - the embedding-input cap

- [ ] **Step 1: Make the edits.** Run `pnpm format:check`. Expected: PASS.
- [ ] **Step 2: Commit and open PR 3** (Tasks 5–7). Wait for CI, and for confirmation that PR 2's
      migration is live: query `search_segments` with `p_town_slug` through PostgREST.

  `git commit -m "docs: ratify search filters and full-text indexing"`
