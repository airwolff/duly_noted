import { ZodError } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@duly-noted/db';
import {
  DESCRIPTION_MAX_LEN,
  SPEAKER_MAP_SYSTEM_PROMPT,
  STEP_1_SYSTEM_PROMPT,
  STEP_2_SYSTEM_PROMPT,
  STEP_3_SYSTEM_PROMPT,
  TITLE_MAX_LEN,
  buildTTokenInput,
  checkSegments,
  parseTTokenIndex,
  redactExecutiveSessions,
  speakerMapJsonSchema,
  speakerMapOutputSchema,
  utteranceLine,
  step1JsonSchema,
  step1OutputSchema,
  step2JsonSchema,
  step2OutputSchema,
  step3JsonSchema,
  step3OutputSchema,
  validateTTokens,
  verifySpeakerMap,
  type MarkerType,
  type QualityFlag,
  type QualityMetadata,
  type SpeakerMap,
  type Step1Marker,
  type Utterance,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import { failRun, type FailOutcome } from './fail.js';
import { downloadTranscript } from './transcript.js';
import { LengthBoundsError, parseWithLengthRetry } from './length-retry.js';
import { loadQualityMetadata } from './meeting-metadata.js';
import {
  describeLlmError,
  logQualityFlags,
  logQualityRetry,
  problemLines,
  retryTriggers,
} from './quality-retry.js';

// Output caps per call. Adaptive thinking (anthropic.ts) shares each cap
// with the answer, so they leave room for it: the answers themselves are a
// marker list (step 1), one token (step 2) and a title plus description
// (step 3). A cap is a ceiling; only generated tokens are billed. Step 1
// stays under the SDK's non-streaming limit (~21K tokens). The speaker map's
// answer is a short list, but it reads the whole transcript in one prompt,
// so it gets step 1's room for thinking.
const SPEAKER_MAP_MAX_TOKENS = 16000;
const STEP_1_MAX_TOKENS = 16000;
const STEP_2_MAX_TOKENS = 4096;
const STEP_3_MAX_TOKENS = 8192;

/**
 * Slice 3 segmentation orchestrator. Picks up a meeting parked at
 * status='segmenting' (Edge Function-set), runs the three-step Anthropic
 * pipeline, and atomically writes segments + advances status to 'summarizing'
 * via the complete_segmentation RPC. The claim RPC moves the row to the
 * transient 'chaptering' state so re-claim is gated while LLM work runs
 * outside the Postgres transaction.
 *
 * On any thrown error after claim, the row is marked failed (CLAUDE.md §7:
 * no automatic retry). The Anthropic wrapper handles transient API-level
 * retries internally; an exception escaping it is terminal.
 */

// ~24K chars ≈ ~6K effective input tokens after Opus 4.7 tokenizer inflation
// (~35% per SPEC §Stage 4). Below ADR 0014's 8K-token target with margin.
const CHUNK_MAX_CHARS = 24_000;

const TRANSCRIPT_EXCERPT_MAX_LEN = 500;

/** When step 1 puts two markers on one line, the type earliest here wins. */
export const MARKER_PRIORITY: readonly MarkerType[] = [
  'AGENDA_ITEM',
  'PUBLIC_COMMENT',
  'VOTE',
  'DISCUSSION',
  'PROCEDURE',
];

/**
 * A chapter longer than this gets one more step-1 call over its own lines,
 * which may split it at topic shifts. Step 1's prompt asks for about 20
 * minutes, and the model sometimes ignores that on a long span.
 */
export const LONG_CHAPTER_SECONDS = 1800;

/**
 * A spoken vote call or result. When the utterance that opens a chapter
 * matches this and the chapter before it is a VOTE, the result belongs to
 * the vote. "All in favor of" counts only before a motion, amendment,
 * article, warrant, minutes or item, not "all in favor of the park". Bare
 * number ranges ("2 to 3 minutes", "the 24-25 budget") do not match: a
 * count needs a vote word before it, or three parts (4-0-0).
 */
export const VOTE_RESULT_PATTERN =
  /\ball (?:those )?in favou?r(?: of (?:the )?(?:motion|amendment|article|warrant|minutes|item)\b|\b(?! of))|\bmotion (?:carries|carried|passes|passed|fails|failed)\b|\b(?:carries|carried|passes|passed|fails|failed|approved)\s+(?:unanimously|\d{1,2}\s*(?:-|to)\s*\d{1,2})\b|\bunanimously\b|\b\d{1,2}\s*-\s*\d{1,2}\s*-\s*\d{1,2}\b|\bayes? have it\b|\b(?:vote|votes|tally) (?:is|was|of) \d{1,2}\s*(?:-|to)\s*\d{1,2}\b/i;

/**
 * Only the start of an utterance is tested. In a merged utterance the result
 * comes first and the next item's introduction after it.
 */
export const VOTE_RESULT_SCAN_CHARS = 300;

/** Lines shown to step 3 on each side of a chapter, labelled as not part of it. */
export const STEP_3_CONTEXT_BEFORE = 3;
export const STEP_3_CONTEXT_AFTER = 3;

export type SegmentOutcome =
  | { kind: 'idle' }
  | { kind: 'segmented'; meetingId: string; segmentCount: number }
  | FailOutcome;

export interface SegmentDeps {
  supabase: SupabaseClient<Database>;
  callStructured: CallStructured;
}

interface ClaimedSegmentingMeeting {
  id: string;
  transcript_url: string | null;
  duration_seconds: number | null;
}

export interface SegmentRow {
  sequence_order: number;
  marker_type: MarkerType;
  title: string;
  description: string;
  start_time_seconds: number;
  end_time_seconds: number;
  transcript_excerpt: string;
  transcript_text: string;
}

function tIndex(token: string): number {
  const idx = parseTTokenIndex(token);
  if (idx === null) {
    throw new Error(`invalid T-token: ${token}`);
  }
  return idx;
}

function chunkLines(text: string, maxChars: number): string[] {
  const lines = text.split('\n');
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  for (const line of lines) {
    const lineLen = line.length + 1;
    if (currentLen + lineLen > maxChars && current.length > 0) {
      chunks.push(current.join('\n'));
      current = [];
      currentLen = 0;
    }
    current.push(line);
    currentLen += lineLen;
  }
  if (current.length > 0) {
    chunks.push(current.join('\n'));
  }
  return chunks;
}

function parseStep3WithLengthDetail(raw: unknown): { title: string; description: string } {
  try {
    return step3OutputSchema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      if (issue && (issue.code === 'too_big' || issue.code === 'too_small')) {
        const field = issue.path[0];
        if (field === 'title' || field === 'description') {
          const max = field === 'title' ? TITLE_MAX_LEN : DESCRIPTION_MAX_LEN;
          const actualLen =
            typeof raw === 'object' &&
            raw !== null &&
            field in raw &&
            typeof (raw as Record<string, unknown>)[field] === 'string'
              ? (raw as Record<string, string>)[field]!.length
              : 'unknown';
          throw new LengthBoundsError(`${field} length ${actualLen} out of bounds [1, ${max}]`);
        }
      }
    }
    throw err;
  }
}

async function claimSegmentingMeeting(
  supabase: SupabaseClient<Database>,
): Promise<ClaimedSegmentingMeeting | null> {
  const { data, error } = await supabase.rpc('claim_segmenting_meeting');
  if (error) {
    throw new Error(`claim_segmenting_meeting RPC failed: ${error.message}`);
  }
  if (!data || data.length === 0) return null;
  const row = data[0];
  if (!row) {
    throw new Error('claim_segmenting_meeting RPC returned empty row in non-empty data array');
  }
  return row;
}

/**
 * One speaker-map call over the whole (already redacted) transcript, as
 * plain T-lines, then verifySpeakerMap. Optional: a call that throws or an
 * answer that fails validation is logged and yields an empty map, and the
 * meeting goes on with letter-only lines. The logs carry counts only, never
 * a name or role.
 */
async function identifySpeakers(
  callStructured: CallStructured,
  meetingId: string,
  utterances: Utterance[],
  plainText: string,
): Promise<SpeakerMap> {
  try {
    const raw = await callStructured({
      systemPrompt: SPEAKER_MAP_SYSTEM_PROMPT,
      userPrompt: plainText,
      jsonSchema: speakerMapJsonSchema,
      maxTokens: SPEAKER_MAP_MAX_TOKENS,
    });
    const parsed = speakerMapOutputSchema.parse(raw);
    const speakerMap = verifySpeakerMap(parsed, utterances);
    const labels = parsed.speakers.length;
    const identified = Object.keys(speakerMap).length;
    console.log(
      `speaker-map meeting_id=${meetingId} labels=${labels} identified=${identified} dropped=${labels - identified}`,
    );
    return speakerMap;
  } catch (err) {
    console.warn(
      `speaker-map-failed meeting_id=${meetingId} error=${describeLlmError(err, 'speaker-map')}`,
    );
    return {};
  }
}

async function extractMarkers(
  callStructured: CallStructured,
  text: string,
  lookup: number[],
): Promise<Step1Marker[]> {
  const chunks = chunkLines(text, CHUNK_MAX_CHARS);
  const markers: Step1Marker[] = [];
  for (const chunk of chunks) {
    const raw = await callStructured({
      systemPrompt: STEP_1_SYSTEM_PROMPT,
      userPrompt: chunk,
      jsonSchema: step1JsonSchema,
      maxTokens: STEP_1_MAX_TOKENS,
    });
    const parsed = step1OutputSchema.parse(raw);
    const tokens = parsed.markers.map((m) => m.start_token);
    const offending = validateTTokens(tokens, lookup);
    if (offending.length > 0) {
      throw new Error(`step 1 returned T-tokens not in lookup: ${offending.join(', ')}`);
    }
    markers.push(...parsed.markers);
  }
  if (markers.length === 0) {
    throw new Error('step 1 produced zero markers across all chunks');
  }
  markers.sort((a, b) => tIndex(a.start_token) - tIndex(b.start_token));
  return dedupeMarkers(markers);
}

/**
 * Keeps one marker per start token, choosing the type earliest in
 * MARKER_PRIORITY. Input order is preserved, so sorted input stays sorted.
 */
export function dedupeMarkers(markers: Step1Marker[]): Step1Marker[] {
  const byToken = new Map<string, Step1Marker>();
  for (const marker of markers) {
    const kept = byToken.get(marker.start_token);
    if (
      !kept ||
      MARKER_PRIORITY.indexOf(marker.marker_type) < MARKER_PRIORITY.indexOf(kept.marker_type)
    ) {
      byToken.set(marker.start_token, marker);
    }
  }
  return [...byToken.values()];
}

/**
 * ASR can merge "all in favor... 4-0... next item is X" into one utterance,
 * and step 1 may then open the next chapter on it, cutting the result off
 * its vote. When the chapter before is a VOTE and the opening utterance
 * reads as a vote result, the next chapter starts one utterance later,
 * unless that would reach the following marker or run past the transcript.
 * Each marker moves at most once per call. When `eligible` is given, only
 * markers whose start token is in it may move, so a second pass can leave
 * the first pass's markers alone. Returns a new array.
 */
export function shiftVoteResultMarkers(
  markers: Step1Marker[],
  utterances: Utterance[],
  eligible?: ReadonlySet<string>,
): Step1Marker[] {
  return markers.map((marker, i) => {
    if (eligible && !eligible.has(marker.start_token)) return marker;
    const prev = markers[i - 1];
    if (!prev || prev.marker_type !== 'VOTE' || marker.marker_type === 'VOTE') {
      return marker;
    }
    const startIdx = tIndex(marker.start_token);
    const opening = utterances[startIdx];
    if (!opening || !VOTE_RESULT_PATTERN.test(opening.text.slice(0, VOTE_RESULT_SCAN_CHARS))) {
      return marker;
    }
    const shifted = startIdx + 1;
    if (shifted >= utterances.length) return marker;
    const next = markers[i + 1];
    if (next && shifted >= tIndex(next.start_token)) return marker;
    return { ...marker, start_token: `[T${shifted}]` };
  });
}

/**
 * Each chapter ends on the line before the next one starts, so no transcript
 * line falls between chapters. The last chapter, which has no next start to
 * end on, ends at lastEnd (step 2's answer).
 */
function contiguousEnds(markers: Step1Marker[], lastEnd: string): string[] {
  const ends: string[] = [];
  for (let i = 0; i < markers.length - 1; i += 1) {
    const next = markers[i + 1];
    if (!next) {
      throw new Error('invariant violation: markers[i + 1] undefined inside bounded loop');
    }
    ends.push(`[T${tIndex(next.start_token) - 1}]`);
  }
  ends.push(lastEnd);
  return ends;
}

/**
 * One extra step-1 call for each chapter longer than LONG_CHAPTER_SECONDS,
 * over that chapter's lines only. Returned markers strictly inside the
 * chapter are kept as DISCUSSION; anything else is dropped. One round only:
 * the new chapters are not re-split. A call that throws or returns output
 * that fails to parse is logged and leaves its chapter as it was; the meeting
 * does not fail over an optional refinement. Returns the markers to add.
 */
async function resplitLongChapters(
  callStructured: CallStructured,
  meetingId: string,
  markers: Step1Marker[],
  ends: string[],
  lines: string[],
  utterances: Utterance[],
): Promise<Step1Marker[]> {
  const added: Step1Marker[] = [];
  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    const endToken = ends[i];
    if (!marker || !endToken) {
      throw new Error('invariant violation: markers[i] or ends[i] undefined inside bounded loop');
    }
    const startIdx = tIndex(marker.start_token);
    const endIdx = tIndex(endToken);
    const startUtt = utterances[startIdx];
    const endUtt = utterances[endIdx];
    if (!startUtt || !endUtt) {
      throw new Error(`step1-resplit: utterance index out of range (${startIdx}..${endIdx})`);
    }
    // Utterance times are in milliseconds.
    const seconds = (endUtt.end - startUtt.start) / 1000;
    if (seconds <= LONG_CHAPTER_SECONDS) continue;

    const minutes = Math.round(seconds / 60);
    const note = `This span is currently one chapter of about ${minutes} minutes, opened by a ${marker.marker_type} marker at ${marker.start_token}. Mark a DISCUSSION marker at each clear topic shift inside it. Do not return ${marker.start_token}. If the span is a single uninterrupted presentation, return an empty markers array.`;
    let parsed: { markers: Step1Marker[] };
    try {
      const raw = await callStructured({
        systemPrompt: STEP_1_SYSTEM_PROMPT,
        userPrompt: `${note}\n\n${lines.slice(startIdx, endIdx + 1).join('\n')}`,
        jsonSchema: step1JsonSchema,
        maxTokens: STEP_1_MAX_TOKENS,
      });
      parsed = step1OutputSchema.parse(raw);
    } catch (err) {
      console.warn(
        `step1-resplit-failed meeting_id=${meetingId} start_token=${marker.start_token} error=${describeLlmError(err, 'step1')}`,
      );
      continue;
    }
    const kept: Step1Marker[] = [];
    for (const m of parsed.markers) {
      const idx = parseTTokenIndex(m.start_token);
      if (idx !== null && idx > startIdx && idx <= endIdx) {
        kept.push({ marker_type: 'DISCUSSION', start_token: m.start_token });
      }
    }
    console.log(
      `step1-resplit meeting_id=${meetingId} start_token=${marker.start_token} minutes=${minutes} returned=${parsed.markers.length} kept=${kept.length}`,
    );
    added.push(...kept);
  }
  return added;
}

async function determineLastEnd(
  callStructured: CallStructured,
  marker: Step1Marker,
  lines: string[],
  lookup: number[],
): Promise<string> {
  const startIdx = tIndex(marker.start_token);
  const segment = lines.slice(startIdx).join('\n');
  const userPrompt = `marker_type: ${marker.marker_type}\nstart_token: ${marker.start_token}\n\nTranscript:\n${segment}`;
  const raw = await callStructured({
    systemPrompt: STEP_2_SYSTEM_PROMPT,
    userPrompt,
    jsonSchema: step2JsonSchema,
    maxTokens: STEP_2_MAX_TOKENS,
  });
  const parsed = step2OutputSchema.parse(raw);
  const offending = validateTTokens([parsed.end_token], lookup);
  if (offending.length > 0) {
    throw new Error(`step 2 returned invalid T-token: ${parsed.end_token}`);
  }
  const endIdx = tIndex(parsed.end_token);
  // The line just before the start means the model read the chapter as
  // empty. Treat it as a one-line chapter rather than failing a meeting whose
  // ASR is already paid for. Anything earlier is a real misread and still fails.
  if (endIdx === startIdx - 1) {
    console.warn(`step2-coerce start_token=${marker.start_token} end_token=${parsed.end_token}`);
    return marker.start_token;
  }
  if (endIdx < startIdx) {
    throw new Error(
      `step 2 returned end_token ${parsed.end_token} before start_token ${marker.start_token}`,
    );
  }
  return parsed.end_token;
}

function buildStep3UserPrompt(
  markerType: MarkerType,
  lines: string[],
  startIdx: number,
  endIdx: number,
): string {
  const before = lines.slice(Math.max(0, startIdx - STEP_3_CONTEXT_BEFORE), startIdx);
  const chapter = lines.slice(startIdx, endIdx + 1);
  const after = lines.slice(endIdx + 1, endIdx + 1 + STEP_3_CONTEXT_AFTER);
  const parts = [`marker_type: ${markerType}`];
  if (before.length > 0) {
    parts.push(`Context before (not part of this chapter):\n${before.join('\n')}`);
  }
  parts.push(`Chapter text:\n${chapter.join('\n')}`);
  if (after.length > 0) {
    parts.push(`Context after (not part of this chapter):\n${after.join('\n')}`);
  }
  return parts.join('\n\n');
}

async function generateTitlesAndDescriptions(
  callStructured: CallStructured,
  meetingId: string,
  markers: Step1Marker[],
  ends: string[],
  lines: string[],
  plainLines: string[],
  utterances: Utterance[],
): Promise<{ segments: SegmentRow[]; prompts: string[] }> {
  const segments: SegmentRow[] = [];
  const prompts: string[] = [];
  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    const endToken = ends[i];
    if (!marker) {
      throw new Error('invariant violation: markers[i] undefined inside bounded loop');
    }
    if (!endToken) {
      throw new Error('invariant violation: ends[i] undefined inside bounded loop');
    }
    const startIdx = tIndex(marker.start_token);
    const endIdx = tIndex(endToken);
    // The excerpt is published, so it keeps the letter-only lines.
    const chapterText = plainLines.slice(startIdx, endIdx + 1).join('\n');
    const userPrompt = buildStep3UserPrompt(marker.marker_type, lines, startIdx, endIdx);
    prompts.push(userPrompt);
    const parsed = await parseWithLengthRetry(
      (correctionNote) =>
        callStructured({
          systemPrompt: STEP_3_SYSTEM_PROMPT,
          userPrompt: userPrompt + correctionNote,
          jsonSchema: step3JsonSchema,
          maxTokens: STEP_3_MAX_TOKENS,
        }),
      parseStep3WithLengthDetail,
      `step3 meeting_id=${meetingId} sequence_order=${i}`,
    );

    const startUtt = utterances[startIdx];
    const endUtt = utterances[endIdx];
    if (!startUtt || !endUtt) {
      throw new Error(`step 3: utterance index out of range (${startIdx}..${endIdx})`);
    }
    const startSec = Math.floor(startUtt.start / 1000);
    let endSec = Math.ceil(endUtt.end / 1000);
    if (endSec <= startSec) {
      console.warn(
        `segment-coerce meeting_id=${meetingId} sequence_order=${i} start_ms=${startUtt.start} end_ms=${endUtt.end}`,
      );
      endSec = startSec + 1;
    }

    const excerpt =
      chapterText.length > TRANSCRIPT_EXCERPT_MAX_LEN
        ? chapterText.slice(0, TRANSCRIPT_EXCERPT_MAX_LEN)
        : chapterText;

    segments.push({
      sequence_order: i,
      marker_type: marker.marker_type,
      title: parsed.title,
      description: parsed.description,
      start_time_seconds: startSec,
      end_time_seconds: endSec,
      transcript_excerpt: excerpt,
      transcript_text: utterances
        .slice(startIdx, endIdx + 1)
        .map(utteranceLine)
        .join('\n'),
    });
  }
  return { segments, prompts };
}

export function buildStep3CorrectionNote(
  title: string,
  description: string,
  flags: QualityFlag[],
): string {
  return `\n\nCorrection needed. Your previous title was: "${title}". Your previous description was: "${description}". These problems were found: ${problemLines(flags)}. Rewrite the title and description so every name, number and month appears in the chapter text or context lines; describe anything unclear in general terms; never refer to a person by a single-letter speaker label.`;
}

/** Trigger flags per segment sequence_order, for segments that have any. */
function triggersBySegment(flags: QualityFlag[]): Map<number, QualityFlag[]> {
  const bySegment = new Map<number, QualityFlag[]>();
  for (const flag of retryTriggers(flags)) {
    if (!('segment' in flag.where)) continue;
    const list = bySegment.get(flag.where.segment) ?? [];
    list.push(flag);
    bySegment.set(flag.where.segment, list);
  }
  return bySegment;
}

/**
 * The quality retry gate for step 3. Runs checkSegments once over the
 * finished chapters and, for each chapter with a trigger flag, makes one more
 * step-3 call with the same prompts plus a note naming the problems. The
 * retry is re-checked and kept only if it has fewer trigger flags. A retry
 * that throws or fails step 3's validation leaves the original in place:
 * the meeting does not fail over an optional refinement. Never retries twice.
 */
async function retryFlaggedSegments(
  callStructured: CallStructured,
  meetingId: string,
  segments: SegmentRow[],
  prompts: string[],
  utterances: Utterance[],
  metadata: QualityMetadata,
): Promise<SegmentRow[]> {
  const check = (rows: SegmentRow[]): Map<number, QualityFlag[]> =>
    triggersBySegment(checkSegments({ utterances, segments: rows, metadata }));
  const flagged = check(segments);
  const result = [...segments];
  for (const order of [...flagged.keys()].sort((a, b) => a - b)) {
    const flags = flagged.get(order);
    const original = segments[order];
    const userPrompt = prompts[order];
    if (!flags || !original || original.sequence_order !== order || userPrompt === undefined) {
      throw new Error(`invariant violation: no segment or prompt for sequence_order ${order}`);
    }
    const target = `segment:${order}`;
    let candidate: SegmentRow;
    try {
      const raw = await callStructured({
        systemPrompt: STEP_3_SYSTEM_PROMPT,
        userPrompt:
          userPrompt + buildStep3CorrectionNote(original.title, original.description, flags),
        jsonSchema: step3JsonSchema,
        maxTokens: STEP_3_MAX_TOKENS,
      });
      const parsed = parseStep3WithLengthDetail(raw);
      candidate = { ...original, title: parsed.title, description: parsed.description };
    } catch (err) {
      logQualityRetry({
        meetingId,
        target,
        flagsBefore: flags.length,
        flagsAfter: 'failed',
        kept: 'original',
        error: describeLlmError(err, 'step3'),
      });
      continue;
    }
    const flagsAfter =
      check(segments.map((s) => (s === original ? candidate : s))).get(order)?.length ?? 0;
    const keepRetry = flagsAfter < flags.length;
    if (keepRetry) result[order] = candidate;
    logQualityRetry({
      meetingId,
      target,
      flagsBefore: flags.length,
      flagsAfter,
      kept: keepRetry ? 'retry' : 'original',
    });
  }
  return result;
}

/**
 * Runs the three LLM steps over a transcript and returns the segment rows.
 * Executive-session text is redacted first, so no LLM prompt and no segment
 * field sees it; the returned utterances are the redacted ones. A speaker-map
 * call then identifies speaker letters from verified evidence, and the step
 * prompts carry those identities; transcript_text and transcript_excerpt stay
 * letter-only. The map is returned as speakerMap. Chapters whose
 * wording fails a grounding check against the redacted transcript and
 * `metadata` get one regeneration (retryFlaggedSegments).
 */
export async function segmentTranscript(
  callStructured: CallStructured,
  meetingId: string,
  rawUtterances: Utterance[],
  metadata: QualityMetadata,
): Promise<{
  segments: SegmentRow[];
  executiveSessionUnclosed: boolean;
  utterances: Utterance[];
  speakerMap: SpeakerMap;
}> {
  const redaction = redactExecutiveSessions(rawUtterances);
  const utterances = redaction.utterances;
  if (redaction.redactedCount > 0) {
    console.log(
      `exec-session-redacted meeting_id=${meetingId} utterances=${redaction.redactedCount} unclosed=${redaction.unclosed}`,
    );
  }

  const plainText = buildTTokenInput(utterances).text;
  const speakerMap = await identifySpeakers(callStructured, meetingId, utterances, plainText);
  const tInput = buildTTokenInput(utterances, speakerMap);
  const lines = tInput.text.split('\n');
  const plainLines = plainText.split('\n');

  let markers = shiftVoteResultMarkers(
    await extractMarkers(callStructured, tInput.text, tInput.lookup),
    utterances,
  );
  const lastMarker = markers[markers.length - 1];
  if (!lastMarker) {
    throw new Error('invariant violation: no markers to bound');
  }
  const lastEnd = await determineLastEnd(callStructured, lastMarker, lines, tInput.lookup);
  let ends = contiguousEnds(markers, lastEnd);

  const added = await resplitLongChapters(
    callStructured,
    meetingId,
    markers,
    ends,
    lines,
    utterances,
  );
  if (added.length > 0) {
    const merged = [...markers, ...added].sort(
      (a, b) => tIndex(a.start_token) - tIndex(b.start_token),
    );
    // Only the added markers may move: the first pass already shifted the
    // others, and a marker moves at most once. Bounded at the last chapter's
    // end, so a shift never moves the last marker past the end step 2 chose.
    markers = shiftVoteResultMarkers(
      dedupeMarkers(merged),
      utterances.slice(0, tIndex(lastEnd) + 1),
      new Set(added.map((m) => m.start_token)),
    );
    ends = contiguousEnds(markers, lastEnd);
  }
  const generated = await generateTitlesAndDescriptions(
    callStructured,
    meetingId,
    markers,
    ends,
    lines,
    plainLines,
    utterances,
  );
  const segments = await retryFlaggedSegments(
    callStructured,
    meetingId,
    generated.segments,
    generated.prompts,
    utterances,
    metadata,
  );
  return { segments, executiveSessionUnclosed: redaction.unclosed, utterances, speakerMap };
}

export async function runSegmentationOnce(deps: SegmentDeps): Promise<SegmentOutcome> {
  const meeting = await claimSegmentingMeeting(deps.supabase);
  if (!meeting) return { kind: 'idle' };

  if (!meeting.transcript_url) {
    return failRun(
      deps.supabase,
      meeting.id,
      'segmenting row missing transcript_url',
      'chaptering',
    );
  }

  try {
    const metadata = await loadQualityMetadata(deps.supabase, meeting.id);
    const utterances = await downloadTranscript(deps.supabase, meeting.transcript_url);
    const result = await segmentTranscript(deps.callStructured, meeting.id, utterances, metadata);
    const { segments } = result;
    // Diagnostic only: a failure here must never fail the meeting.
    try {
      logQualityFlags({
        meetingId: meeting.id,
        stage: 'segments',
        flags: checkSegments({
          utterances: result.utterances,
          segments,
          metadata,
          executiveSessionUnclosed: result.executiveSessionUnclosed,
        }),
        executiveSessionUnclosed: result.executiveSessionUnclosed,
      });
    } catch {
      console.warn(`quality-flags-failed meeting_id=${meeting.id} stage=segments`);
    }

    const { error: completeErr } = await deps.supabase.rpc('complete_segmentation', {
      p_meeting_id: meeting.id,
      p_segments: segments as unknown as Json,
    });
    if (completeErr) {
      throw new Error(`complete_segmentation RPC failed: ${completeErr.message}`);
    }

    return { kind: 'segmented', meetingId: meeting.id, segmentCount: segments.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return failRun(deps.supabase, meeting.id, message, 'chaptering');
  }
}
