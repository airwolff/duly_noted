# 0014. Adapted Oberoi three-step segmentation pipeline

Date: 2026-05-08
Status: Accepted

## Context

The publisher-visible artifact for a meeting is a sequence of titled,
described, time-bounded chapters. The transcript alone is not the
product; the segmentation is. The pipeline has to consume an
AssemblyAI diarized transcript and produce N rows in `segments` with
marker type, title, description, and start/end timestamps.

The reference work is Oberoi's citymeetings.nyc. Two distinct
approaches in his history: the March 2024 baseline was a three-step
LLM pipeline (marker extraction → boundary determination → title +
description). His current production approach (post-summer 2024) is
operator section-marking with AI sub-marker extraction, requiring a
custom review UI. Small-town selectboard meetings are structurally simpler
and more agenda-predictable than NYC City Council hearings, so the
earlier baseline plausibly transfers.

The three-step approach was independently corroborated by parallel
research outputs across multiple LLMs during KB synthesis (3/3
confirmation), giving the project high confidence in the underlying
methodology even though only Oberoi has shipped it in production.

## Considered options

- **Adapted Oberoi three-step pipeline** — sequential transcript chunks
  → marker extraction → per-marker boundary determination → per-chapter
  title and description. Single-pass per stage, no multi-LLM consensus.
- **Single-pass LLM** — one prompt, whole transcript, output the full
  segment list. Oberoi's abandoned failure mode; quality collapses on
  long inputs.
- **Operator section-marking + AI sub-extraction** — Oberoi's current
  production approach. Requires the operator review UI not built until
  a later slice.
- **TreeSeg embedding clustering** — unsupervised segmentation by
  embedding-based topic clustering. Unproven in production at this
  domain.

## Decision

Implement the adapted three-step pipeline as the v1 baseline.
Sequential transcript chunks (~8K tokens each) processed independently
in step 1; per-marker boundary determination in step 2; per-chapter
title + description in step 3. No multi-LLM consensus, no retry on
schema-valid output.

## Consequences

- Multi-LLM consensus and claim grounding remain explicit v2 deferrals
  (CLAUDE.md §7).
- The operator section-marking approach supersedes this pipeline when
  the slice that builds the operator review UI lands.
- Revisit: when the operator review UI slice lands and operator
  section-marking becomes feasible; or when segmentation quality
  plateaus below the acceptable threshold for publication.

## Amendment 2026-12-18

Audit 2026-12-18 and a five-pass eval on published meetings found chapters that lost motions and vote results, invented names and figures, and attributed statements to guessed speakers. The three-step shape stands. The decisions below change how it runs. The amendment supersedes the original decision where it says otherwise, and the retry gate reverses one clause of it.

**Chapters are contiguous, and step 2 runs only for the last chapter.** Each chapter now ends where the next begins. Step 2 (boundary determination) is called only for the last chapter, whose end has no following marker. The gaps between segments were where motions and vote results fell (audit pattern 2). Step 2 calls per meeting drop from N to 1.

**Marker de-duplication by priority.** When step 1 puts two markers on one line, one survives, chosen by `MARKER_PRIORITY` (`AGENDA_ITEM`, `PUBLIC_COMMENT`, `VOTE`, `DISCUSSION`, `PROCEDURE`).

**The re-split.** A chapter longer than `LONG_CHAPTER_SECONDS` (1800) gets one more step-1 call over its own lines, returning `DISCUSSION` markers only. If that call fails, the original chapter is kept.

**The vote-result shift.** The ASR sometimes merges a vote result with the opening of the next item in one utterance. When the non-`VOTE` marker after a `VOTE` marker falls on an utterance whose first 300 characters match `VOTE_RESULT_PATTERN`, the marker moves one utterance later so the result stays with its vote. This is deterministic code, not an LLM call.

**Step-3 context lines.** Step 3 sees three transcript lines before and three after each chapter, labelled as not part of it, so a title is not built from a chapter's first sentence alone.

**Executive-session redaction.** Executive-session utterances are replaced with a placeholder before any LLM call. Nothing said in closed session reaches a prompt or a published field.

**The speaker map.** One extra LLM call per meeting, over the whole transcript, proposes identities for diarization letters, each with a quoted evidence line. Code (`verifySpeakerMap`) accepts an identity only from a self-introduction or from a call-on immediately followed by that speaker. The model's answer is untrusted input, and a wrong identity is worse than a bare letter, so anything the verifier cannot confirm is dropped. Verified identities appear only in the prompt lines ("A (Town Manager):"). The published `transcript_text` and `transcript_excerpt` stay letter-labelled. A failed call falls back to no identities and does not fail the meeting. This is not multi-LLM consensus (CLAUDE.md §7): it asks a different question from the chapter and summary calls, and the checking is done in code, not by a second model. It also does the pre-pass that Backlog B6 described, without a board roster. In production the summary does not receive speaker identities, because the map is not stored; identities reach the summary only through the chapter titles and descriptions that step 3 wrote with them.

**The grounding checks and the retry gate (reverses "no retry on schema-valid output").** The original decision said no retry on schema-valid output. That is reversed for wording. After step 3 and after the summary, deterministic quality checks run over the output. A chapter or summary with a `high` `ungrounded-term` flag (a name, month or number not found in the source) or a `bare-speaker-label` flag is regenerated once, with the problems named in the prompt. The retry output is kept only if it has fewer trigger flags than the original. Structural flags (coverage gaps, long segments) do not trigger a retry, because rewording cannot fix chapter bounds.

Why the reversal: in the five-pass eval, the deterministic checks caught invented names and figures that passed schema validation, and one targeted retry fixed every flagged chapter in the eval runs. The retry is bounded at one call per flagged target and is not the automatic retry of `failed` meetings that CLAUDE.md §7 forbids.

Grounding thresholds: a number missing from the source is `high` when its integer part (cents excluded) has 5 or more digits, and `warn` when shorter. Long numbers are matched by digits only, so formatting differences ("$1,250,000" against "1250000") do not count as a miss.

**Cost.** Step 2 drops from N calls to 1. Added: one speaker-map call per meeting (a full-transcript read), re-split calls only for chapters over 30 minutes, and retries only for flagged chapters and summaries. Step 3's input grows by the six context lines. The net effect is not yet measured. The eval runs cost about $2.50 for 5.69 meeting-hours before the speaker map, re-split and retry gate were added. The next production re-run measures it.

**Unchanged.** Multi-LLM consensus and claim grounding beyond inline excerpts stay v2 deferrals. The operator-review-UI revisit trigger stands.
