# Segmentation quality fixes and ongoing checks: design

- **Date:** 2026-12-18
- **Size:** project
- **Status:** awaiting Andy's approval
- **Source:** `docs/audits/2026-12-18-content-qa.md` (PR #76): 14 HIGH, 65 MEDIUM and 86 LOW findings
  across the 16 published meetings.
- **Blocks:** topic overviews (`2026-12-14-topic-overviews-design.md`).

## Intent and why

Reporters read segment titles and descriptions, search runs over them, and topic overviews will
build on them. The content QA found that the meeting summaries are mostly accurate, but the segment
layer is not:

- **Invented names:** "Burgess", "Norm", "Debbie".
- **Invented vote subjects:** "bond article", "approve consent agenda".
- **Wrong dates:** "July 4" for November 4.
- **Missing vote outcomes.**

The errors come from a few systemic causes in the pipeline, not one-off bad luck. Andy wants two
things:

1. Fix the causes.
2. Catch this kind of error on new meetings automatically, rather than waiting for the next big
   manual review.

## Goals

1. **Votes own their motion and result.** A VOTE segment covers the motion ("I move…"), the second,
   any discussion, the call and the result. Its title names the motion. Its description gives the
   result only when the transcript states one.
2. **No gaps between segments.** Each segment runs until the next one starts, so a motion or tally
   can't fall outside every segment.
3. **Descriptions are grounded the way the summary is.**
   - No names that aren't in the chapter text.
   - No inferred outcomes, months or years.
   - No "unanimously" without a spoken tally.
   - Hedges and conditions are kept.
4. **No duplicate segments** starting at the same moment.
5. **Granularity fits the meeting:**
   - Workshops and long items split at topic shifts.
   - Routine housekeeping is not shredded into 1-second segments.
6. **Summaries lead with substance:**
   - Every substantive item is in the agenda list the summarizer sees.
   - No bare diarization labels ("B said") in prose.
   - Conditions and hedges from the segments survive.
7. **Automatic checks on every new meeting.**
   - **What they are:** rule-based checks, with no LLM involved, run by the worker.
   - **What a flag does:** each flag is recorded on the meeting. Publication goes ahead regardless.
   - **How Andy sees them:** a one-command report lists flagged meetings.
8. **The 16 published meetings are re-run** on the fixed pipeline. This needs Andy's approval:
   about $9.

## Non-goals

- **An LLM fact-checker or claim-grounding pass.** CLAUDE.md §7 defers this to v2. The checks are
  deterministic only.
- **Holding flagged meetings off the site.** The `review` state stays unused until the operator
  review screen (Backlog B4) exists. At that point the flags can drive holds.
- **A name-spelling glossary or cross-meeting entity normalization.** Examples are
  Rolf/Ralph and Cellardoor's five spellings. This is a later scope decision, noted for the
  overview work.
- **Splitting utterances into sentences before tokenizing** (audit recommendation 5). This happens
  only if, after these fixes, the checks or a spot QA still show tallies landing outside their vote
  segments.
- **Redacting executive-session audio from the stored `transcript.json`.** The raw ASR file stays
  as the vendor returned it, in the private bucket. What is in scope is keeping that audio out of
  everything derived from it (see "Executive-session guard" below).
- **A UI for flags.**

## Anti-goals

- **A check that cries wolf.** If most flags on clean meetings are false positives, Andy will stop
  reading them. False positives are tuned against the 16 stored meetings before the checks ship.
- **Publishing executive-session audio.** Contiguous chapters would otherwise pull it into a
  chapter: the leaked line in `6e6fe132` at 0:22:05 would reach `transcript_text`, `search_tsv`
  (which anon can read), the embedding input and step 3. That is unacceptable even once.
- **A re-run that loses a published meeting.** A re-run must replace the old segments cleanly. A
  failure must leave the meeting recoverable, not half-written.
- **Fixes that raise the per-meeting cost noticeably.** The measured cost is about $0.44 per
  meeting-hour for segmentation and summary. Removing most step-2 calls should offset step 3's extra
  context.

## Constraints

- **CLAUDE.md §6 applies throughout:**
  - LLM output is Zod-validated.
  - Queue reads use `FOR UPDATE SKIP LOCKED`.
  - Migrations are append-only and backwards-compatible with the running worker.
  - Each migration's GRANTs ship with it.
- **The new `meetings.quality_flags` column gets no grant to `anon` or `authenticated`.** `meetings`
  already uses column-level grants for those roles (`20261212130000_authenticated_column_grants.sql`).
  The new column simply isn't added to them.
- **Migration date:** any new migration must sort after `20261216120000`, the timestamp the overview
  plan reserved.
  - If this project's migration merges first, the overview plan's migration has to be re-dated to
    sort after it. The overview plan must be updated when that happens.
- **Cloud migrations go only through the Migrate workflow.** Migration PRs merge one at a time
  (B12).
- **Paid runs need Andy's approval each time:** eval passes are about $2 per 4 meetings, and the full
  re-run is about $9.
- **Read-only cloud access from Andy's machine is fine:** service-role `GET`s, as the QA did. Worker
  RPCs are never called against production.

## Approaches considered

**When a check fires:**

1. **Publish and record a warning.** _Chosen._ The site stays current, and Andy reviews flags at
   about 6 meetings a month. The cost is that a flagged error is live until someone acts.
2. **Hold the meeting in `review`.** Rejected for now. With no review screen, every release would be
   a hand-written SQL step.

**What checks:**

1. **Deterministic rules.** _Chosen._ Free, within v1 scope, and they would have caught most of the
   audit's invented names, dates and missing motions.
2. **An LLM verifier.** Rejected as out of v1 scope (CLAUDE.md §7), and it adds per-meeting cost.

**How to fix gaps:**

1. **Contiguous chapters.** _Chosen._ Each chapter ends one utterance before the next marker. Step 2
   survives only for the last chapter, to cut trailing chatter after adjournment.
2. **Keep step 2 and tell it not to stop early.** Rejected: a prompt can't guarantee coverage, and
   arithmetic can.

**Order of work:**

1. **Checks first**, measured on current data. This proves the checks catch the known problems
   before they judge the fixes.
2. **Then the fixes**, verified offline.
3. **Then the re-run migration and the re-run.**

## Design

### 1. Checks (`packages/shared/src/quality/`)

The checks are pure functions over the following inputs:

- the meeting's utterances (or its concatenated segment text)
- its segments
- its summary
- its metadata: town, board, title and date

Each returns zero or more flags:

```ts
type QualityFlag = {
  check: string; // e.g. 'ungrounded-term'
  severity: 'high' | 'warn';
  where: { segment: number } | { summary: true } | { meeting: true };
  detail: string; // human-readable, includes the offending text
};
```

| Check                | Severity | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ungrounded-term`    | high     | A capitalized word or number in a title, description or the summary that appears nowhere in the transcript or the meeting metadata (case-insensitive; numbers normalized by dropping `$` and `,`). Uses a small stoplist of words the model legitimately adds ("Vote", "Approve"…). **Month names in a title or description** are checked against the chapter plus its step-3 context lines instead of the whole transcript, because months recur across a meeting. In the summary they are checked meeting-wide. |
| `uncovered-motion`   | high     | An utterance matching a motion pattern ("I move", "I make a motion", "motion to") whose start falls inside no segment span, between the first segment's start and the last segment's end.                                                                                                                                                                                                                                                                                                                         |
| `duplicate-start`    | warn     | Two segments with the same `start_time_seconds`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `coverage-gap`       | warn     | An uncovered stretch longer than 180 s between the first and last segment.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `generic-vote-title` | warn     | A VOTE title matching a generic pattern ("prior item", "unspecified", "motion carried", "on the motion", "vote called").                                                                                                                                                                                                                                                                                                                                                                                          |
| `long-segment`       | warn     | A segment longer than 30 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `executive-session`  | high     | An entry into executive session with no matching exit before the end of the transcript, so the guard below had to drop everything after it. Also flags any segment text that falls between a detected entry and exit (this should never happen once the guard ships).                                                                                                                                                                                                                                             |
| `bare-speaker-label` | warn     | A description or summary that uses a single capital letter as a person ("B said", "with E confirming", "Member A moved").                                                                                                                                                                                                                                                                                                                                                                                         |

The table gives the intended rules. Exact regexes, the stoplist and the thresholds are tuned in the
baseline run below.

**Acceptance for the checks,** measured on the 16 stored meetings before any fix ships:

- **Catches the known errors.** `ungrounded-term` flags the audit's verified inventions: "Burgess",
  "Bagley", "Debbie", "Norm", "July" (e13bcf52), "March" (3b7a0e53) and "Massachusetts" (6796cf74).
  "Chris" in 31161e9f is an expected miss if "Chris" occurs elsewhere in that transcript; the
  baseline will show. Any other miss is documented the same way, with the reason.
- **Catches the known gaps.** `uncovered-motion` flags the audit's uncovered motions, for example
  6796cf74 at 0:51:05 and 17ca2eb0 at 1:03:42.
- **Few false positives.** Most flags on the three meetings the audit rated "good" (80f5df24,
  16c73397, 24dd1b5f) should be real issues. If not, tune until they are.

### 2. Quality report script (`apps/worker/scripts/quality-report.ts`)

- **What it reads:** published meetings, their segments and their transcripts, via service-role
  `GET`s, the same reads the QA made.
- **What it does:** runs the checks and prints flags grouped by meeting, high first.
- **Mode for new meetings:** once the column exists, a flag makes it print the stored
  `quality_flags` instead of recomputing.
- **It writes nothing.** This is the "one command" Andy runs, and also the baseline and
  after-re-run measuring tool.

### 3. Pipeline fixes (`packages/shared/src/segmentation/`, `apps/worker/src/pipeline/segment.ts`)

**Step 1 (marker extraction) prompt changes:**

- **VOTE markers.** A VOTE marker starts at the motion ("I move…", "Is there a motion…"), not at
  "all in favor".
- **Routine items get one chapter.** For minutes, warrants and similar items, the item and its vote
  share one AGENDA_ITEM chapter. A separate VOTE chapter opens only when the item had substantive
  discussion before the motion.
- **Adjournment and executive session.** Adjournment and executive-session entry and exit are always
  PROCEDURE.
- **Result plus next item in one utterance.** When one utterance holds a vote result and then
  introduces the next item, the next chapter starts at the following utterance.
- **Topic shifts.** Inside a long item or a workshop with no formal item calls, mark a DISCUSSION at
  each clear topic shift. As a soft guide, no chapter should exceed about 20 minutes unless it is a
  single uninterrupted presentation.
- **One marker per token.** Never return two markers at the same token.

**Code changes:**

- **Dedupe.** After sorting markers, drop any marker sharing a start token with an earlier one. Keep
  one by a fixed priority; the builder chooses the priority and documents it.
- **Contiguous ends.** Chapter _i_ ends at the token just before marker _i+1_. Step 2 is called only
  for the last chapter.
- **Unchanged behaviour.** Transcript before the first marker stays uncovered, as today. Pre-meeting
  chatter is correctly left out.

**Executive-session guard** (code, before steps 3 and 4):

- **Detection.** Find utterances that enter executive session ("enter executive session", "go into
  executive session") and the next one that leaves it ("exit executive session", "return to regular
  session", "back in session"). The builder writes the patterns, with tests from `6e6fe132`
  (enter 0:20:57, leaked line 0:22:05, exit 0:22:24).
- **Exclusion.** The utterances strictly between entry and exit are dropped from the chapter text
  sent to step 3, its context lines, `transcript_text` and `transcript_excerpt`, which also keeps
  them out of `search_tsv` and the embeddings. The entry and exit motions themselves stay.
- **No exit found.** Drop everything after the entry and raise an `executive-session` flag.
  Recordings that stop at executive session are common, so dropping is the safe default.
- **Scope.** This applies to new runs and the re-run. Today's stored segments already exclude the
  known line.

**Step 3 (titles and descriptions):**

- **Context lines.** The user prompt also carries the last ~3 utterances before the chapter and the
  first ~3 after it. They are labelled as context, not to be summarized, so a vote chapter can see
  its tally and an item can see the motion just before it. The builder picks the exact counts.
- **New prompt rules:**
  - Use names only if they appear verbatim in the chapter or its context lines.
  - Never use a bare diarization label as a person; use a stated role or "a board member", "a
    resident", "staff".
  - Do not infer outcomes. Say "unanimously" or give a count only if one is spoken.
  - Keep hedges and conditions ("considering", "if", "or").
  - Do not supply a month or year that isn't said.
  - A VOTE title names the motion.
  - Never name a subject that isn't in the text.

**Summary prompt** (`packages/shared/src/summarization/prompts.ts`):

- **Agenda list.** It lists every segment except PROCEDURE, not only AGENDA_ITEM.
- **Lede.** Lead with substance, not roll calls, minutes or agenda amendments.
- **Speaker labels.** Replace "preserve the label unchanged" with the same no-bare-label rule as
  step 3.
- **Conditions.** Keep the segments' conditions and hedges.

**Doc updates:**

- ADR 0014 amendment: step 2 survives only for the last chapter.
- SPEC Stage 4 (method, failure modes, cost) and Stage 6 (guardrail 1 changes its speaker-label
  rule).

### 4. Local eval script (`apps/worker/scripts/eval-pipeline.ts`)

- **What it does:** for given meeting ids, it downloads the stored transcript, runs the new
  segmentation and summary in-process with the worker's Anthropic wrapper, and runs the checks.
- **What it writes:** JSON and a readable markdown file to a local directory. It never writes to the
  database.
- **What it costs:** about $0.50 per meeting, and each run needs Andy's approval.
- **The four test meetings:** `3b7a0e53` (wrong vote subjects), `5bb160b9` (gaps and attribution),
  `a815ddec` (workshop granularity) and `c84f2c62` (missing outcomes, and it is short).
- **Pass criteria:**
  - The audit's HIGH findings for those meetings are gone.
  - No `high` flags remain, or each remaining one is explained.
  - A reviewer read of the four outputs against their transcripts finds no new HIGH.

### 5. Re-run support and stored flags (one migration)

- **`meetings.quality_flags jsonb`, nullable.**
  - `null` means the meeting has not been checked; `[]` means it is clean.
  - Grant: service_role only; no anon or authenticated column grant.
- **`complete_segmentation` replaces segments.** It deletes the meeting's existing segments before
  inserting, in the same transaction. Old segments' embeddings go with them, and the embedding stage
  re-embeds the new rows.
- **The worker writes the flags.**
  - Segment-level flags are computed in the segment stage, where it has the utterances.
  - Summary-level flags are computed in the summary stage against the concatenated segment
    `transcript_text`, which is near-complete once chapters are contiguous.
  - The builder chooses whether flags are written through the `complete_*` RPCs or a separate
    service-role update. The stored flags must reflect the final segments and summary.
- **Logging.** Flags are also logged as `quality-flag meeting_id=… check=…` so they show in Render
  logs.
- **Backwards compatibility.** The old worker keeps working after the migration applies: the column
  is nullable, and the RPC signature is unchanged or extended with a defaulted parameter.

### 6. Re-run of the 16 meetings (operator step, after approval)

- **Order.** Re-run one meeting first and verify it, then the rest in small batches.
- **Who runs it.** Andy resets each meeting with SQL carrying a `status = 'published'` guard.
  Claude provides the SQL and a separate watch query, per the handoff's SQL Editor gotcha.
- **Downtime.** A meeting is off the reader while it re-runs, roughly 5–15 minutes.
- **Verification afterwards:**
  - The quality report on all 16.
  - A reviewer spot-QA of the four test meetings plus two others.
  - Live search still returns results for "sewer", "budget" and "zoning variance".

## Delivery (PRs, in order)

1. **Checks plus the quality report script,** with unit tests on fixtures drawn from the audit's
   cases. No migration and no behaviour change. Merge, then run the baseline and record it.
2. **Pipeline fixes, the eval script, the ADR amendment and the SPEC updates.** Eval passes run
   before merge, with Andy's approval. The cron is suspended, so merging changes no live meeting
   until a re-run.
3. **The migration and the worker's flag writing.** Merged alone; Migrate finishes before anything
   else merges.
4. **Re-run**, an operator step with no PR, then a short follow-up audit note recording the
   before-and-after.

## Left to the builder

- Exact regexes, the stoplist and the thresholds, tuned on the baseline. This includes the
  executive-session patterns.
- The dedupe priority order.
- The number of context utterances in step 3.
- How the worker persists flags: through the RPCs or a separate update.
- Script CLI shapes and output formats.
- Test fixtures, which should come from the audit's real cases.

## Calls Claude made (for Andy to check)

- **Publish and flag rather than hold.** Andy accepted this recommendation on 2026-12-18, along with
  deterministic checks only and the checks → fixes → re-run order.
- **The executive-session guard is in scope.** It was raised by the design review: contiguous
  chapters would otherwise publish the leaked `6e6fe132` line.
- **Month names in descriptions are checked against the chapter, not the whole meeting.** Summary
  months are checked meeting-wide.
- **Sentence-level tokenizing and a name glossary are deferred** until after the re-run's
  measurements.
