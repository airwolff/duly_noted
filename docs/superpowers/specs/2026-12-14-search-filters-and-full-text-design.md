# Search filters and full-text indexing: design

- **Date:** 2026-12-14
- **Size:** medium. The filters are small; full-text indexing adds a column, a segmentation change and a one-off backfill.
- **Status:** awaiting Andy's approval
- **Companion:** `2026-12-14-topic-overviews-design.md`, which builds on these filters.

## Intent

Reporters research a topic before writing a story. Search already finds agenda items across every
published meeting. Filters let a reporter narrow those results to the towns, boards, dates and kinds
of item their story covers.

## Goals

- **Index each agenda item's full text.** Search sees only an item's title, description and the
  first 500 characters (`TRANSCRIPT_EXCERPT_MAX_LEN`, `apps/worker/src/pipeline/segment.ts:55`), so
  a topic raised 10 minutes into a long item is invisible to search. Index the item's complete
  transcript text. Search decides which meetings an overview reads, so this is the recall fix for
  overviews too.

- Filter search results by **town**, **board**, **date range** (from/to on `meeting_date`) and
  **agenda-item type** (`marker_type`: agenda item, public comment, discussion, vote, procedure).
- **Filtered searches are links:** every filter lives in the URL, so a filtered search can be
  shared or bookmarked.
- **Filters narrow the search itself,** not the results after the fact. A narrow filter must not
  come back nearly empty because the top 50 were cut first.

## Non-goals

These stay deferred under ADR 0021:

- result counts per filter value (true facets)
- autocomplete
- `ts_headline` snippets
- pagination beyond "Show more"

## Anti-goals

- Client-side state or a client component for the filters. A plain GET form works without
  JavaScript, matching the server-rendered search page.

## Constraints

- **RLS gates everything.** `search_segments` runs as the caller, and the filter options (towns,
  boards) are read through RLS too, so anonymous visitors to the public demo see only its towns.
- **The signature change must be backwards compatible.** The deployed `search` Edge Function calls
  `search_segments` by name with named arguments. Adding parameters with defaults creates an
  overload in Postgres, so the migration replaces the function with the new signature (every new
  parameter defaults to null) and drops the old one in the same transaction. An old caller that
  omits the new arguments still resolves to the new function, because the defaults fill them in.
- **The scope must be ratified in the same PR:**
  - Root CLAUDE.md §7 currently defers "faceted filters on the search route". Amend it to allow
    plain filters (no counts, no autocomplete).
  - Add a SPEC.md note, and an ADR 0021 amendment recording what moved.

## Approaches

| Approach                                                                  | Trade-off                                    | Decision   |
| ------------------------------------------------------------------------- | -------------------------------------------- | ---------- |
| Filter inside both search arms (keyword and meaning) before the top-N cut | Correct, and small: four optional parameters | **Chosen** |
| Filter the returned results in the page                                   | Simpler, but drops matches past the cut      | Rejected   |

## Design

### Full-text indexing

- **Column:** a new `segments.transcript_text text`, nullable while it is backfilled, holding the
  item's complete transcript text. `transcript_excerpt` stays: search result cards display it.
- **Segmentation writes it.** `segment.ts` already builds `chapterText`; send it as
  `transcript_text`. `complete_segmentation` inserts `s ->> 'transcript_text'`. A worker still
  running the old code sends nothing, and the column stays null. Backwards compatible.
- **The keyword index.** `search_tsv` becomes the generated
  `title (A) || description (B) || coalesce(transcript_text, transcript_excerpt) (C)`. Changing a
  generated column means dropping and re-adding it, with its GIN index, in the same migration.
  The table is small (hundreds of rows), so the lock is brief.
- **Embeddings.** The embedding input becomes title, description and `transcript_text`, falling
  back to the excerpt. It is truncated to fit `text-embedding-3-small`'s 8,191-token input limit,
  about 30,000 characters. Truncation is rare: most items run a few minutes.
- **Backfill of existing meetings.** A one-off worker script (`apps/worker/scripts/`, run with the
  worker's env). For each published meeting it:
  1. downloads `transcript.json`
  2. fills each segment's `transcript_text` from the utterances inside its
     `start_time_seconds`–`end_time_seconds`
  3. re-embeds every segment

  Cost: about 300K tokens at $0.02/M, under a cent.

- **Docs and tests.** Record the change in an ADR 0021 amendment. A DB test checks that a word
  found only late in an item's text is now matched.

### Filters

- **Migration:** re-create `search_segments` with four optional parameters:
  - `p_town_slug text`
  - `p_board_slug text`
  - `p_date_from date`, `p_date_to date`
  - `p_marker_types text[]`

  Both the `full_text` and the `semantic` CTE join `meetings`, `boards` and `towns`, and apply
  each filter only when its parameter is not null. Keep the 0.75 semantic cut-off and the RRF
  scoring. Grants are unchanged.

  Board slugs repeat across towns (each town has a `select-board`), so a board filter only means
  something together with a town filter.

- **`search` Edge Function:** the Zod request schema gains:
  - `town`: a slug, optional
  - `board`: a slug, optional, and accepted only with `town`
  - `from` and `to`: ISO dates, optional, with `from` ≤ `to`
  - `types`: an array drawn from the five marker types, optional

  Pass them through to the RPC. Add handler tests.

- **Search page** (`apps/web/src/app/[publication]/search/page.tsx`):
  - **Inputs:** reads `town`, `board`, `from`, `to` and `types` (repeated) from the URL, and keeps
    them through the "Show more" link.
  - **The form:** a GET form beside the search box, with:
    - a town select and a board select. Boards are grouped by town; no client JS, so if a board is
      picked without a town, the form sends both from a combined value (the builder decides).
    - two date inputs
    - checkboxes for the item types
  - **Options:** loaded in the server component from `towns` and `boards` through RLS.
  - **Active filters** show as plain text ("Filtered to: Union · Select Board · since Jun 1"), with
    a "Clear filters" link.
- **Tests:** a DB test (CI `db-tests`) checking that each filter narrows results and that no
  filters returns the same rows as before; Edge Function handler tests; a page test for
  URL-to-form round-tripping.

## Left to the builder

- Form layout and wording.
- How the town-and-board selection is encoded without client JS.
- Whether the date filter compares `meeting_date` inclusively. Inclusive is expected.
