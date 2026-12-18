# Segmentation quality fixes and ongoing checks: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the segment-layer defects the 2026-12-18 content QA found, and add deterministic
quality checks that flag new meetings. Then re-run the 16 published meetings.

**Architecture:**

- **Checks.** Pure check functions live in `packages/shared/src/quality/`. A read-only script runs
  them against cloud data.
- **Pipeline fixes.** The segmentation pipeline (`apps/worker/src/pipeline/segment.ts`) gains:
  - executive-session redaction
  - marker de-duplication
  - contiguous chapter ends (step 2 only for the last chapter)
  - step-3 context lines

  The step-1, step-3 and summary prompts get grounding rules.

- **Migration.** One migration makes `complete_segmentation` replace a meeting's segments and adds
  `meetings.quality_flags`. The worker writes the flags.

**Tech stack:** TypeScript (strict), Vitest, Zod, Supabase Postgres and the CLI, the Anthropic SDK
through the worker's `createAnthropicCaller`, and `tsx` scripts.

**Spec:** `docs/superpowers/specs/2026-12-18-segmentation-quality-design.md`. The source findings are
in `docs/audits/2026-12-18-content-qa.md`. Executors read the spec first.

## Global constraints

- **CLAUDE.md §6 applies:**
  - LLM output is Zod-validated.
  - Migrations are append-only and backwards-compatible with the running worker.
  - RLS and GRANT ship together.
  - DROP statements use `IF EXISTS`.
  - Never run `supabase db push --linked`.
- **New migration timestamp: `20261219120000`.** It sorts after the overview plan's reserved
  `20261216120000`. Task 10 re-dates the overview plan's migration to `20261220120000`.
- **`meetings.quality_flags` gets no anon or authenticated grant.** `meetings` uses column grants
  for those roles (`20261212130000_authenticated_column_grants.sql`). service_role's table-level
  `grant all` covers the new column.
- **Paid LLM runs need Andy's explicit approval each time:**
  - an eval pass is about $0.50 per meeting
  - the full re-run is about $9

  Scripts that spend require `--yes`.

- **Cloud access:** read-only cloud access uses service-role `GET`s with the key in
  `apps/worker/.env.local`. Never call worker RPCs against production.
- **Commits and PRs:**
  - Commits have no `Co-Authored-By: Claude` trailer.
  - Claude never merges without Andy's say-so.
  - Migration PRs merge alone, with Migrate allowed to finish (B12).
- **Before each PR:** `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`.
  - Worker tests and scripts resolve `@duly-noted/shared` through `dist`, so run
    `pnpm -F @duly-noted/shared build` first.
  - After editing `packages/db/src/types.ts`, run `pnpm -F @duly-noted/db build` too.
- **Never put the real executive-session line from `6e6fe132` (0:22:05) in the repo,** a fixture, a
  log or a PR. Fixtures use invented text.
- **Executive-session detection works on utterance text.** Patterns are case-insensitive.

## Review focus

These are the inputs most likely to bite, and the task that pins each:

1. **"executive session" in an announcement** ("we'll go into executive session at the end") must
   not start a redaction. Task 3 pins this with a test: a mention with no motion, second or "all in
   favor" nearby redacts nothing.
2. **A meeting whose recording opens at the exit from executive session** (31161e9f does) has an
   exit with no entry, and must redact nothing. Pinned in Task 3.
3. **Hyphenated and possessive names** ("Gerwitz-Layton", "Linda's") must not false-flag
   `ungrounded-term` when the parts are in the transcript. Pinned in Task 2.
4. **A marker that is the first utterance or the last utterance** of the transcript. Contiguous ends
   must not index out of range, and the last chapter still gets step 2. Pinned in Task 5.
5. **A meeting with zero flags must store `[]`, not `null`,** so "checked and clean" is
   distinguishable from "never checked". Pinned in Task 11.

---

## PR 1: checks and baseline (branch `feat/quality-checks`, no migration, no behaviour change)

### Task 1: Quality types and structural checks

**Files:**

- Create: `packages/shared/src/quality/types.ts`
- Create: `packages/shared/src/quality/structure.ts`
- Create: `packages/shared/src/quality/time.ts`
- Test: `packages/shared/src/quality/structure.test.ts`

**Interfaces:**

- Produces, in `types.ts`:

```ts
export type QualitySeverity = 'high' | 'warn';
export type QualityWhere = { segment: number } | { summary: true } | { meeting: true };
export interface QualityFlag {
  check: QualityCheckName;
  severity: QualitySeverity;
  where: QualityWhere;
  detail: string;
}
export type QualityCheckName =
  | 'ungrounded-term'
  | 'uncovered-motion'
  | 'duplicate-start'
  | 'coverage-gap'
  | 'generic-vote-title'
  | 'long-segment'
  | 'bare-speaker-label'
  | 'executive-session';
export interface QualitySegment {
  sequence_order: number;
  marker_type: MarkerType;
  title: string;
  description: string;
  start_time_seconds: number;
  end_time_seconds: number;
}
export interface QualityMetadata {
  townName: string;
  boardName: string;
  meetingTitle: string | null;
  meetingDate: string | null; // YYYY-MM-DD
}
```

- Produces, in `time.ts`: `formatHms(seconds: number): string`, which returns `h:mm:ss` (for
  example `formatHms(3725) === '1:02:05'`).
- Produces, in `structure.ts`, each check returning `QualityFlag[]`:
  - `checkDuplicateStarts(segments: QualitySegment[])`
  - `checkCoverageGaps(segments: QualitySegment[], minGapSeconds = 180)`
  - `checkLongSegments(segments: QualitySegment[], maxSeconds = 1800)`
  - `checkGenericVoteTitles(segments: QualitySegment[])`
  - `checkUncoveredMotions(utterances: Utterance[], segments: QualitySegment[])`

- [ ] **Step 1: Write the failing tests** in `structure.test.ts`. Use a small `seg(order, start,
    end, marker = 'AGENDA_ITEM', title = 'Budget')` helper and `utt(startSec, text)`, which sets
      `start = startSec*1000` and `end = start + 1000`.
  - **Duplicate starts.** Two segments both starting at 194 → one `warn` flag whose `detail`
    contains `0:03:14`. Distinct starts → `[]`.
  - **Coverage gaps.**
    - Segments [0,100] and [400,500] → one `warn` flag whose detail contains `0:01:40` and
      `0:06:40`.
    - [0,100] and [250,300] → `[]` (150 s < 180).
    - Overlapping or touching segments → `[]`.
    - Uncovered time before the first segment and after the last segment is ignored.
  - **Long segments.** A segment [0, 1801] → one `warn` flag on `{ segment: 0 }`; [0,1800] → `[]`.
  - **Generic vote titles.** - Each of these VOTE titles flags: `'Vote on prior item'`, `'Vote: approve item (unspecified
motion)'`, `'Vote: motion carried 4-0'`, `'Vote on the motion'`, `'Vote called with no
discussion'`, `'Vote: approve prior agenda item'`. - `'Vote: approve treasurer\'s warrants'` does not flag. - An AGENDA_ITEM titled `'Vote on prior item'` does not flag; only VOTE segments are checked.
  - **Uncovered motions.**
    - With segments [0,100] and [200,300], an utterance at 150 s,
      `'I move that the board approve the policy on wages.'`, gives one `high` flag on
      `{ meeting: true }`. Its detail contains `0:02:30` and the first 80 characters of the text.
    - The same utterance at 50 s gives `[]`.
    - Utterances at 400 s (after the last segment) and 5 s before a first segment starting at 10
      are ignored.
    - These texts all count as motions: `"I make a motion to accept"`, `"I'd move approval"`,
      `"So moved."`, `"I move we adjourn"`.
    - `"I'll move on to the next item"` does not.
- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared test -- quality/structure`. Expected: FAIL (module
      not found).
- [ ] **Step 3: Implement `types.ts`, `time.ts` and `structure.ts`.**
  - **Motion pattern**, compiled once (case-insensitive):
    `/\b(?:I(?:'d| would)?(?: like to)? move (?:that|to|the|we|for|approval|acceptance|adoption)|make a motion|so moved)\b/i`
  - **Generic-title pattern:**
    `/\b(?:prior|previous|preceding)\b|\bunspecified\b|\bunnamed\b|\bmotion carrie[sd]\b|\bon the motion\b|\bvote called\b|^vote$/i`
  - **Coverage spans** are `[start_time_seconds, end_time_seconds]` inclusive. An utterance is
    covered if `floor(start/1000)` falls in any span.
  - **Gap computation:** sort by start and track the running max end.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(shared): structural quality checks for segments`

### Task 2: Grounding checks and the check runners

**Files:**

- Create: `packages/shared/src/quality/grounding.ts`
- Create: `packages/shared/src/quality/run.ts`
- Create: `packages/shared/src/quality/index.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './quality/index.js';`)
- Test: `packages/shared/src/quality/grounding.test.ts`
- Test: `packages/shared/src/quality/run.test.ts`

**Interfaces:**

- Consumes the Task 1 types.
- Produces, in `grounding.ts`:
  - `extractTerms(text: string): string[]`: capitalized words (split on hyphens, possessive `'s`
    stripped, length ≥ 2) and numbers normalized by dropping `$` and `,`.
  - `buildHaystack(texts: string[], metadata: QualityMetadata): Set<string>`: lowercased words and
    normalized numbers from the texts. It also includes the town, board and title words, plus the
    meeting date's year, month name and day.
  - `checkUngroundedTerms(args: { text: string; where: QualityWhere; field: 'title' | 'description' | 'summary'; haystack: Set<string>; monthHaystack?: Set<string> }): QualityFlag[]`.
    Month names are checked against `monthHaystack` when it is given, otherwise against `haystack`.
  - `checkBareSpeakerLabels(text: string, where: QualityWhere): QualityFlag[]`.
  - `GROUNDING_STOPLIST: ReadonlySet<string>`: lowercase words the model legitimately adds. Start
    with: `vote, approve, approved, approval, motion, procedure, discussion, agenda, item, public,
comment, hearing, adjournment, adjourn, executive, session, chair, member, members, board,
staff, resident, speaker, consent, unanimous, unanimously`. Task 4 tunes it.
- Produces, in `run.ts`:
  - `checkSegments(input: { utterances: Utterance[]; segments: QualitySegment[]; metadata: QualityMetadata; executiveSessionUnclosed?: boolean }): QualityFlag[]`.
    - Runs every structural check, plus `ungrounded-term` on each title and description.
    - The haystack is the whole transcript. The month haystack is the segment's utterances plus 3
      before and 3 after, by index.
    - It also runs `bare-speaker-label` on each description.
    - It adds a `high` `executive-session` flag on `{ meeting: true }` when
      `executiveSessionUnclosed` is set.
    - Flags come back sorted high first, then by segment order.
  - `checkSummary(input: { summary: string; sourceText: string; metadata: QualityMetadata }): QualityFlag[]`.
    Runs `ungrounded-term` (with a meeting-wide month haystack) and `bare-speaker-label` on the
    summary.

- [ ] **Step 1: Write the failing tests** in `grounding.test.ts`. These cases come from the audit.
  - **Terms extracted:**
    `extractTerms("Burgess reported the $556,555 check; Gerwitz-Layton and Linda's dog")` contains
    `Burgess`, `556555`, `Gerwitz`, `Layton` and `Linda`.
  - **Invented name.** With the haystack built from `["Todd said the grant was denied"]`, the
    description `'Burgess reported the grant was denied'` flags `Burgess` with severity `high`, and
    the detail contains `"Burgess"`.
  - **Grounded name.** With the haystack from `["Thank you, Linda. Gerwitz-Layton spoke."]`,
    `"Linda's motion; Gerwitz-Layton"` → `[]`.
  - **Month in a description.** - The transcript contains "July" elsewhere, but the month haystack (the chapter window) holds
    only `"next, the November 4th minutes"`. The description `'approve minutes of July 4 special
meeting'` flags `July`. - The same description with the month window containing "July" → `[]`.
  - **Meeting-date months count as grounded.** With `meetingDate: '2026-11-17'`, "November" and
    "17" are never flagged.
  - **Stoplist.** `'Vote: approve consent agenda'` produces no flags for `Vote`.
  - **Bare speaker labels.**
    - Each of these flags `bare-speaker-label` (`warn`): `'with E confirming the line'`,
      `'B said the bridge'`, `'Member A moved to adjourn'`, `'with I suggesting a disclaimer'`.
    - `'A resident said'`, `'Plan B was chosen'` and `'Vote: Article A passed'` do not flag.
- [ ] **Step 2:** Write `run.test.ts`.
  - **Combined segment checks.** A three-segment fixture should produce:
    - one duplicate start
    - one ungrounded name
    - one uncovered motion

    `checkSegments` returns all three with the `high` flags first.

  - **Unclosed executive session.** `executiveSessionUnclosed: true` adds exactly one
    `executive-session` flag.
  - **Summary checks.** `checkSummary` with summary `'Norm moved the ballot. B said yes.'` and a
    source text without "Norm" returns one `ungrounded-term` and one `bare-speaker-label`.

- [ ] **Step 3:** Run `pnpm -F @duly-noted/shared test -- quality`. Expected: FAIL.
- [ ] **Step 4: Implement `grounding.ts`, `run.ts` and `index.ts`, and add the root export.**
  - **Bare-label pattern:**
    `/\b(?:Member|Speaker)\s+[A-Z]\b|\b[A-Z]\b(?=\s+(?:said|says|moved|seconded|asked|agreed|confirmed|confirming|explained|noted|noting|reported|suggested|suggesting|stated|proposed|responded|replied|added|raised|presented|questioned|urged|recommended|argued|announced|offered|read)\b)/`
  - **Exclusions:** a match preceded by "Plan" or "Article" is skipped.
  - **Month names:** January through December.
- [ ] **Step 5:** Run the same command. Expected: PASS. Then run
      `pnpm -F @duly-noted/shared typecheck`. Expected: clean.
- [ ] **Step 6: Commit:** `feat(shared): grounding quality checks and check runners`

### Task 3: Executive-session detection and redaction

**Files:**

- Create: `packages/shared/src/segmentation/executive-session.ts`
- Modify: `packages/shared/src/segmentation/index.ts` (export it)
- Test: `packages/shared/src/segmentation/executive-session.test.ts`

**Interfaces:**

- Produces:
  - `EXECUTIVE_SESSION_PLACEHOLDER = '(executive session: not recorded here)'`
  - `redactExecutiveSessions(utterances: Utterance[]): { utterances: Utterance[]; redactedCount: number; unclosed: boolean }`.
    It returns a new array of the same length. Each redacted utterance keeps its `start`, `end` and
    `speaker`, and its `text` becomes the placeholder. The input is not mutated.

- [ ] **Step 1: Write the failing tests.** Use invented text only.
  - **Motion with an exit.**
    - Utterance 0: `"I make a motion at 6:18 that we exit regular session, enter executive session for general assistance."`
    - Utterance 1: `"Second."`
    - Utterances 2–3: invented private text.
    - Utterance 4: `"I make a motion at 6:25 that we exit executive session and return to regular session."`

    Result: indices 2–3 are redacted, indices 0, 1 and 4 are unchanged, `redactedCount` is 2 and
    `unclosed` is false.

  - **Entry with no exit.** Everything after the entry utterance's next "second" or "all in favor"
    line is redacted, and `unclosed` is true.
  - **Announcement only.** `"we'll go into executive session at the end of the meeting"`, with no
    motion word in the utterance and no "second" or "all in favor" in the next 3 utterances,
    redacts nothing.
  - **Exit with no entry** (the recording opens at the exit) redacts nothing, and `unclosed` is
    false.
  - **Two sessions** in one meeting are each redacted independently.
  - **Entry utterance with a trailing private line.** Redaction starts after the line that ends the
    entry vote: the first utterance after the entry that matches `/\bsecond\b|all in favor|aye/i`,
    within 3 utterances. If none matches, redaction starts right after the entry utterance.

- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared test -- executive-session`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Entry:** an utterance matches `/\b(?:enter|go(?:ing)? into|move into)\s+(?:an?\s+)?executive session/i`,
    and either the same utterance matches `/\bmotion|\bmove\b|\bmoved\b/i` or one of the next 3
    matches `/\bsecond\b|all in favor/i`.
  - **Exit:** the first later utterance matching
    `/\b(?:exit|leave|come out of|out of)\s+(?:the\s+)?executive session|\breturn(?:ing)? to (?:regular|open|public) session|\bback in (?:regular |open |public )?session/i`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit:** `feat(shared): detect and redact executive-session utterances`

### Task 4: Quality report script and baseline

**Files:**

- Create: `apps/worker/scripts/quality-report.ts`
- Modify: `apps/worker/package.json` (add the script
  `"quality:report": "tsx --env-file=.env.local scripts/quality-report.ts"`)
- Modify: `packages/shared/src/quality/grounding.ts` (stoplist and pattern tuning only)

**Interfaces:**

- Consumes `checkSegments`, `checkSummary` and `redactExecutiveSessions` from
  `@duly-noted/shared`, plus `downloadTranscript` from `../src/pipeline/transcript.js`.
- **CLI:** `pnpm -F worker quality:report [meetingId ...]`.
  - It defaults to all `status = 'published'` meetings.
  - It recomputes flags from stored segments, the summary and the transcript.
  - It prints markdown to stdout: per meeting, a heading with id, town and board, and date, then
    flags with `high` first. It ends with totals by check.
  - It writes nothing to the database.
  - Task 11 adds `--stored`.

- [ ] **Step 1: Implement the script.** Follow `scripts/backfill-transcript-text.ts`: `loadEnv`,
      `createServiceClient`, and a per-meeting try/catch so one failure doesn't stop the run.
  - Load `meetings` (id, meeting_date, title, summary, transcript_url, board_id) and the
    board/town names.
  - Load segments: sequence_order, marker_type, title, description, start and end times,
    transcript_text.
  - Pass `executiveSessionUnclosed` from `redactExecutiveSessions(utterances).unclosed`.
  - Use concatenated segment `transcript_text` as the summary `sourceText`.
- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared build && pnpm -F worker quality:report >
<scratchpad>/baseline.md`. This is a read-only service-role `GET`. Expected: 16 meetings
      reported, 0 failures.
- [ ] **Step 3: Check the acceptance criteria against `baseline.md`.**
  - **Must flag (`ungrounded-term`):**
    - "Burgess" and "Bagley" (e13bcf52)
    - "Debbie" (31161e9f)
    - "Norm" (8e31c6df)
    - "July" (e13bcf52, segment 9c20e476)
    - "March" (3b7a0e53)
    - "Massachusetts" (6796cf74)
  - **Must flag (`uncovered-motion`):** 6796cf74 at about 0:51:05 and 17ca2eb0 at about 1:03:42.
  - **"Chris" (31161e9f) may be missed** only if "chris" occurs elsewhere in that transcript. Record
    whichever happens.
  - **False positives:** most flags on 80f5df24, 16c73397 and 24dd1b5f must be real issues.
- [ ] **Step 4: Tune and re-run until Step 3 holds.** Tune only by:
  - adding stoplist words
  - tightening the regexes in `grounding.ts` and `structure.ts`

  Add a unit test for each tuning that fixes a specific false positive, using the false-positive
  text. Do not weaken a must-flag case.

- [ ] **Step 5:** Run the full repo gate:
      `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check`. Expected: pass.
- [ ] **Step 6: Commit:** `feat(worker): read-only quality report script`. Open PR 1.
  - The PR body holds the baseline: totals by check, the must-flag results, and any documented
    misses.
  - Do not commit `baseline.md`, because it quotes transcripts.
  - Andy merges.

---

## PR 2: pipeline fixes (branch `feat/segmentation-fixes`, from `main` after PR 1 merges)

### Task 5: Segmentation code changes

**Files:**

- Modify: `apps/worker/src/pipeline/segment.ts`
- Test: `apps/worker/src/pipeline/segment.test.ts`

**Interfaces:**

- Consumes `redactExecutiveSessions` (Task 3).
- Produces, exported from `segment.ts` for the eval script and Task 11:
  - `SegmentRow` (now exported)
  - `segmentTranscript(callStructured: CallStructured, meetingId: string, utterances: Utterance[]): Promise<{ segments: SegmentRow[]; executiveSessionUnclosed: boolean; utterances: Utterance[] }>`.
    The returned `utterances` are the redacted ones.
  - `dedupeMarkers(markers: Step1Marker[]): Step1Marker[]`
  - `MARKER_PRIORITY: readonly MarkerType[] = ['AGENDA_ITEM', 'PUBLIC_COMMENT', 'VOTE', 'DISCUSSION', 'PROCEDURE']`
  - `STEP_3_CONTEXT_BEFORE = 3`, `STEP_3_CONTEXT_AFTER = 3`
- `runSegmentationOnce` keeps its signature and calls `segmentTranscript`.

- [ ] **Step 1: Update and add the tests in `segment.test.ts`.** Existing mocks assume one step-2
      call per marker; change them to one step-2 call total, for the last chapter.
  - **Dedupe:** two step-1 markers `{VOTE,[T3]}` and `{AGENDA_ITEM,[T3]}` produce one segment with
    marker `AGENDA_ITEM`.
  - **Contiguous ends:** markers at T0, T3 and T6 in a 9-utterance transcript.
    - Segment 0 covers utterances 0–2 and segment 1 covers 3–5. Assert on `transcript_text` line
      counts.
    - `callStructured` receives exactly one step-2 call, whose user prompt starts at `[T6]`.
  - **Last chapter:** a marker on the final utterance still makes one step-2 call and yields a
    one-line chapter.
  - **First marker at `[T0]`:** contiguous ends don't produce negative indices.
  - **Step-3 context:** the step-3 user prompt for segment 1 contains a
    `Context before (not part of this chapter):` block with utterances 0–2, and a
    `Context after (not part of this chapter):` block with utterances 6–8. The first chapter has no
    "before" block, and the last has no "after" block.
  - **Redaction:** a transcript with an invented executive session.
    - No step-1, step-3 or `transcript_text` input contains the private fixture text.
    - The placeholder appears instead.
    - `executiveSessionUnclosed` is false.
- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared build && pnpm -F worker test -- segment`.
      Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Apply `redactExecutiveSessions` right after download. Every downstream use — the T-token input,
    lines, `transcript_text` and the excerpt — reads the redacted array.
  - Call `dedupeMarkers` after the sort in `extractMarkers`. For each start token it keeps the
    marker earliest in `MARKER_PRIORITY`.
  - Replace `determineBoundaries` with:
    - chapter _i_ ends at `start(i+1) - 1`
    - step 2 runs only for the last marker, with today's `step2-coerce` behaviour unchanged
  - Build step 3's user prompt as `marker_type`, then the optional context-before block, then
    `Chapter text:`, then the optional context-after block.
- [ ] **Step 4:** Run the same command. Expected: PASS. Then run `pnpm -F worker typecheck`.
- [ ] **Step 5: Commit:** `fix(worker): contiguous chapters, marker dedupe, step-3 context and executive-session redaction`

### Task 6: Step-1 and step-3 prompts

**Files:**

- Modify: `packages/shared/src/segmentation/prompts.ts`
- Test: `packages/shared/src/segmentation/prompts.test.ts` (create)

**Interfaces:** the prompt constant names are unchanged.

- [ ] **Step 1: Write the failing tests.** Each asserts that a prompt contains its rule. Each
      phrase is an exact substring the implementer must include.
  - **`STEP_1_SYSTEM_PROMPT`** contains:
    - `'A VOTE chapter starts at the motion'`
    - `'never return two markers with the same start token'`
    - `'Adjournment and entering or leaving executive session are always PROCEDURE'`
    - `'mark a DISCUSSION at each clear topic shift'`
    - `'about 20 minutes'`
  - **`STEP_3_SYSTEM_PROMPT`** contains:
    - `'Use a person\'s name only if it appears verbatim in the chapter text or the context lines'`
    - `'Never refer to a person by a single-letter speaker label'`
    - `'Do not infer outcomes'`
    - `'Say "unanimously" or give a vote count only if one is spoken'`
    - `'Do not supply a month or year that is not said'`
    - `'A VOTE title names the motion'`
    - `'context lines are not part of the chapter'`
  - **`STEP_3_SYSTEM_PROMPT`** no longer contains `'Jane Smith'` (the old example invited invented
    full names).
- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared test -- segmentation/prompts`. Expected: FAIL.
- [ ] **Step 3: Rewrite the two prompts** to carry the spec's §3 rules in full, using the asserted
      phrases.
  - **Step 1** also includes:
    - "routine items (minutes, warrants) are one AGENDA_ITEM chapter including their vote"
    - "a separate VOTE chapter only when the item had substantive discussion before the motion"
    - "when one utterance holds a vote result and then introduces the next item, the next chapter
      starts at the following utterance"
  - **Step 3** also includes:
    - "keep hedges and conditions such as 'considering', 'if', 'or'"
    - "use a stated role or 'a board member', 'a resident', 'staff'"
    - "never name a subject that is not in the text"
  - Keep both prompts' T-token rules unchanged.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit:** `fix(shared): ground step-1 and step-3 segmentation prompts`

### Task 7: Summary prompt and summary extraction

**Files:**

- Modify: `packages/shared/src/summarization/prompts.ts`
- Modify: `packages/shared/src/summarization/prompts.test.ts`
- Modify: `apps/worker/src/pipeline/summarize.ts`
- Modify: `apps/worker/src/pipeline/summarize.test.ts` (only if the extraction changes call shapes)

**Interfaces:**

- Produces, in `summarize.ts`:
  `summarizeSegments(callStructured: CallStructured, input: SummaryPromptInput, label: string): Promise<string>`.
  It wraps `buildSummaryUserPrompt`, `parseWithLengthRetry` and `parseSummaryWithLengthDetail`.
  `runSummarizationOnce` calls it.

- [ ] **Step 1: Update the tests in `prompts.test.ts`.**
  - **Agenda list.** It now lists every non-PROCEDURE segment. A fixture with AGENDA_ITEM, VOTE,
    PUBLIC_COMMENT and PROCEDURE segments lists the first three titles, not the PROCEDURE one.
  - **Header.** The header reads `Agenda items identified (every segment except PROCEDURE):`.
  - **`SUMMARIZATION_SYSTEM_PROMPT`:**
    - no longer contains `'preserve that label unchanged'`
    - contains `'Never refer to a person by a single-letter speaker label'`
    - contains `'Keep the conditions and hedges'`
    - contains `'not roll calls, minutes approvals or agenda amendments'`
- [ ] **Step 2:** Run `pnpm -F @duly-noted/shared test -- summarization`. Expected: FAIL.
- [ ] **Step 3: Implement the prompt changes**, then extract `summarizeSegments` in `summarize.ts`
      with no behaviour change.
- [ ] **Step 4:** Run `pnpm -F @duly-noted/shared build && pnpm -F @duly-noted/shared test && pnpm
-F worker test`. Expected: PASS.
- [ ] **Step 5: Commit:** `fix(shared): summary leads with substance and drops bare speaker labels`

### Task 8: Eval script and the approved eval passes

**Files:**

- Create: `apps/worker/scripts/eval-pipeline.ts`
- Modify: `apps/worker/package.json` (add the script
  `"eval:pipeline": "tsx --env-file=.env.local scripts/eval-pipeline.ts"`)
- Modify: `.gitignore` (add `eval-out/`)

**Interfaces:**

- Consumes:
  - `segmentTranscript` (Task 5)
  - `summarizeSegments` (Task 7)
  - `checkSegments` and `checkSummary` (Task 2)
  - `createAnthropicCaller(env.ANTHROPIC_API_KEY)`
- **CLI:** `pnpm -F worker eval:pipeline --out <dir> [--yes] <meetingId ...>`.
  - **Without `--yes`:** it prints the meeting-hours and the estimated cost (meeting-hours ×
    $0.44), then exits 0 with no LLM call.
  - **With `--yes`:** for each meeting it writes `<dir>/<id>.json` (segments, summary, flags) and
    `<dir>/<id>.md` in the same layout as the QA's `segments.md`, with flags added.
  - It never writes to the database.

- [ ] **Step 1: Implement the script.**
- [ ] **Step 2:** Run it without `--yes` on `3b7a0e53 5bb160b9 a815ddec c84f2c62`. Expected: an
      estimate of about $2, and no API calls.
- [ ] **Step 3: Stop and ask Andy to approve the first eval pass,** quoting the estimate. Do not
      continue without approval.
- [ ] **Step 4: Run it with `--yes`,** with output in the scratchpad.
- [ ] **Step 5: Review the output.**
  - Check every HIGH finding the audit lists for those four meetings.
  - Dispatch reviewers on the 4 outputs against their transcripts (the QA's reviewer brief and
    rubric). Pass criteria:
    - the audit's HIGH findings are gone
    - no new HIGH
    - any `high` flag left is explained
  - a815ddec has at least 6 segments, and none longer than about 30 minutes unless it is a single
    presentation.
- [ ] **Step 6: If it fails,** adjust the prompts (Tasks 6 and 7, with their tests updated) and
      repeat Steps 3–5. Every pass needs fresh approval. After 3 failed passes, stop and report to
      Andy rather than continue.
- [ ] **Step 7: Commit:** `feat(worker): offline segmentation and summary eval script`

### Task 9: ADR and SPEC updates, then PR 2

**Files:**

- Modify: `docs/adr/0014-adapted-oberoi-three-step-pipeline.md` (append an `## Amendment
2026-12-18` section)
- Modify: `SPEC.md`: Stage 4 (method, failure modes, cost) and Stage 6 (guardrail 1)

- [ ] **Step 1: Write the ADR amendment.** It covers:
  - chapters are contiguous, and step 2 runs only for the last chapter
  - the reason: gaps between segments held motions and results (audit 2026-12-18 pattern 2)
  - marker de-duplication by priority
  - step-3 context lines
  - executive-session redaction before any LLM call
- [ ] **Step 2: Update SPEC Stage 4.**
  - In the step 2 bullet, say it runs only for the last chapter.
  - Scope the `step2-coerce` failure mode to the last chapter.
  - Add the redaction and dedupe paragraphs.
  - Add a cost note: step-2 calls drop from N to 1 per meeting, and step 3's input grows by 6
    context lines.
- [ ] **Step 3: Update SPEC Stage 6 guardrail 1.** Replace "preserve AssemblyAI diarization labels
      unchanged" with the no-bare-label rule.
- [ ] **Step 4:** Run the full repo gate. Expected: pass.
- [ ] **Step 5: Commit and open PR 2.**
  - Commit: `docs: ADR 0014 amendment and SPEC updates for contiguous chapters`
  - The PR body holds the eval results: per-meeting before and after for the audit's HIGH findings,
    and flag counts.
  - Andy merges. The cron is suspended, so nothing live re-runs.

---

## PR 3: re-run support and stored flags (branch `feat/quality-flags`, from `main` after PR 2 merges)

### Task 10: Migration

**Files:**

- Create: `supabase/migrations/20261219120000_segmentation_rerun_and_quality_flags.sql`
- Modify: `packages/db/src/types.ts` (`meetings` Row, Insert and Update gain
  `quality_flags: Json | null`, optional in Insert and Update)
- Test: `packages/db/src/segmentation-rerun.test.ts` (create; follow
  `segments-transcript-text.test.ts` for setup and teardown)
- Modify: `docs/superpowers/plans/2026-12-14-topic-overviews.md:107` (`20261216120000` →
  `20261220120000`)
- Modify: `docs/handoff.md`, both references to `20261216120000` (same change)

**Interfaces:**

- Produces:
  - **Column:** `meetings.quality_flags jsonb` (nullable).
  - **RPC:** `complete_segmentation(p_meeting_id uuid, p_segments jsonb)`. The signature is
    unchanged. It now deletes the meeting's existing segments before inserting, in the same
    function.

- [ ] **Step 1: Write the failing DB tests.** They run in CI `db-tests`; there is no Docker locally.
  - **Re-run replaces.**
    - Setup: a meeting in `chaptering` with 2 existing segments.
    - Call `complete_segmentation` with 3 new segments, with `sequence_order` values 0, 1 and 2.
      These collide with the old ones today.
    - Expected: exactly the 3 new segments exist and the status is `summarizing`.
  - **Failure keeps the old segments.**
    - Setup: a meeting in `published` with 2 segments.
    - Call `complete_segmentation`. It raises `not in chaptering state`.
    - Expected: the original 2 segments are still present, because the delete rolled back.
  - **Column is private.** anon and authenticated `select quality_flags from meetings` are each
    refused with permission denied (`42501`). service_role can update and read it.
- [ ] **Step 2: Write the migration.**
  - `alter table public.meetings add column quality_flags jsonb;`
  - `create or replace function public.complete_segmentation(...)`: copy the body from
    `20261215120000_segments_transcript_text.sql`, then add
    `delete from public.segments where meeting_id = p_meeting_id;` before the insert.
  - Re-state the `revoke all` / `grant execute ... to service_role` lines.
  - Add a header comment that explains the backwards compatibility: the new column is nullable,
    the signature is unchanged, and the old worker benefits from the delete.
- [ ] **Step 3: Update `types.ts`**, the overview plan and the handoff's migration references. Run
      `pnpm -F @duly-noted/db build && pnpm -r typecheck`. Expected: clean.
- [ ] **Step 4: Commit:** `feat(db): complete_segmentation replaces segments; meetings.quality_flags`

### Task 11: The worker writes flags, the report gains `--stored`, and the SPEC documents checks

**Files:**

- Create: `apps/worker/src/pipeline/quality-flags.ts`
- Test: `apps/worker/src/pipeline/quality-flags.test.ts`
- Modify: `apps/worker/src/pipeline/segment.ts`
- Modify: `apps/worker/src/pipeline/summarize.ts` (its `loadSegments` also selects
  `transcript_text`)
- Modify: `apps/worker/src/pipeline/segment.test.ts`
- Modify: `apps/worker/src/pipeline/summarize.test.ts`
- Modify: `apps/worker/scripts/quality-report.ts` (`--stored` prints `meetings.quality_flags` and
  shows `null` as "not checked")
- Modify: `SPEC.md`:
  - Stage 4: a "Quality checks" paragraph listing the checks, publish-and-flag, and the report
    command
  - the meetings schema table gains `quality_flags`
  - the Backlog B4 note says flags can drive holds later

**Interfaces:**

- Produces:
  `writeQualityFlags(supabase: SupabaseClient<Database>, meetingId: string, flags: QualityFlag[], mode: 'replace' | 'append'): Promise<void>`.
  - **Logging:** it logs one line per flag:
    `quality-flag meeting_id=<id> check=<check> severity=<sev> where=<json> detail=<detail>`.
  - **`replace`** sets `quality_flags = flags`; an empty array stores `[]`.
  - **`append`** reads the current value (treating `null` as `[]`) and writes the concatenation.
  - **Errors** are logged as `quality-flags-write-failed meeting_id=…` and never thrown, because
    flags are advisory.
- **The segment stage needs meeting metadata it doesn't load today.** `claim_segmenting_meeting`
  returns only id, transcript_url and duration. Add
  `loadQualityMetadata(supabase, meetingId): Promise<QualityMetadata>` in `quality-flags.ts`, which
  reads `meetings.title`, `meeting_date` and `boards(name, towns(name))` with one service-role
  select. If that read fails, log it and skip the flags; the meeting still completes.
- **The segment stage** calls `checkSegments` (with the redacted utterances returned by
  `segmentTranscript`) after `complete_segmentation` succeeds, then
  `writeQualityFlags(..., 'replace')`.
- **The summary stage** calls `checkSummary` (with `sourceText` set to the segments'
  `transcript_text` joined by newline) after `complete_summarization` succeeds, then
  `writeQualityFlags(..., 'append')`.

- [ ] **Step 1: Write the failing tests.**
  - **`quality-flags.test.ts`** (stub client, as in `segment.test.ts`):
    - `replace` with `[]` issues `update({ quality_flags: [] })`.
    - `append` onto `null` writes only the new flags.
    - `append` onto `[a]` writes `[a, b]`.
    - An update error doesn't throw, and logs `quality-flags-write-failed`.
  - **`segment.test.ts`:** after a successful run, the stub sees a `meetings` update with
    `quality_flags`. When `complete_segmentation` fails, no flags are written.
  - **`summarize.test.ts`:** a summary containing an ungrounded name leads to an append update
    containing an `ungrounded-term` flag.
- [ ] **Step 2:** Run `pnpm -F worker test`. Expected: FAIL.
- [ ] **Step 3: Implement**, then add `--stored` to the report script.
- [ ] **Step 4:** Run the full repo gate. Expected: pass.
- [ ] **Step 5: Update the SPEC sections and commit:** `feat(worker): record quality flags on each
meeting`. Open PR 3, which merges alone.
  - Before Andy merges, check that `main` has no other migration PR in flight.
  - After the merge, confirm that Migrate succeeds and the Render deploy is live (about 18–20
    minutes) before Task 12.

---

## Re-run (operator step, no PR)

### Task 12: Re-run the 16 meetings and record the result

- [ ] **Step 1: Ask Andy to approve the re-run:** about $9 for about 20.5 meeting-hours. Run one
      meeting first. Suggested: `c84f2c62`, the shortest with known issues.
- [ ] **Step 2: Give Andy two SQL Editor tabs.**
  - **The reset tab** (one statement):

```sql
update public.meetings
   set status = 'segmenting', last_error = null, failed_at = null
 where id = '<id>' and status = 'published';
```

- **A separate watch tab** holding only:

```sql
select id, status, last_error, quality_flags is not null as flagged_checked
  from public.meetings
 where id = '<id>';
```

- [ ] **Step 3: When the meeting is `published` again, verify it.**
  - `pnpm -F worker quality:report --stored <id>` shows its flags.
  - The meeting page on the live site shows the new segments.
  - Its segment count changed, and no segments are duplicated.
- [ ] **Step 4: Reset the remaining 15 in batches of 4 or 5,** with the same guard, waiting for
      each batch to publish.
- [ ] **Step 5: Measure.**
  - Run `pnpm -F worker quality:report --stored` over all 16 and compare with the PR 1 baseline.
  - Spot-QA with reviewers: the four eval meetings plus `e13bcf52` and `31161e9f`.
  - Live search on `/demo/search` for "sewer", "budget" and "zoning variance" still returns
    results.
- [ ] **Step 6: Record the result.**
  - Write `docs/audits/2026-12-<dd>-content-qa-rerun.md`: before and after counts, flags, remaining
    issues, and whether sentence-level tokenizing (deferred) is now needed. Commit it on a docs
    branch and open a PR.
  - Update `docs/handoff.md` (Resume here: topic overviews are unblocked) and the memory notes.
