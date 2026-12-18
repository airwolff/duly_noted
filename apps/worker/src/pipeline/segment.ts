import { ZodError } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@duly-noted/db';
import {
  DESCRIPTION_MAX_LEN,
  STEP_1_SYSTEM_PROMPT,
  STEP_2_SYSTEM_PROMPT,
  STEP_3_SYSTEM_PROMPT,
  TITLE_MAX_LEN,
  buildTTokenInput,
  parseTTokenIndex,
  redactExecutiveSessions,
  utteranceLine,
  step1JsonSchema,
  step1OutputSchema,
  step2JsonSchema,
  step2OutputSchema,
  step3JsonSchema,
  step3OutputSchema,
  validateTTokens,
  type MarkerType,
  type Step1Marker,
  type Utterance,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import { failRun, type FailOutcome } from './fail.js';
import { downloadTranscript } from './transcript.js';
import { LengthBoundsError, parseWithLengthRetry } from './length-retry.js';

// Output caps per call. Adaptive thinking (anthropic.ts) shares each cap
// with the answer, so they leave room for it: the answers themselves are a
// marker list (step 1), one token (step 2) and a title plus description
// (step 3). A cap is a ceiling; only generated tokens are billed. Step 1
// stays under the SDK's non-streaming limit (~21K tokens).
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
 * Each chapter ends on the line before the next one starts, so no transcript
 * line falls between chapters. Step 2 runs only for the last chapter, which
 * has no next start to end on.
 */
async function determineBoundaries(
  callStructured: CallStructured,
  markers: Step1Marker[],
  lines: string[],
  lookup: number[],
): Promise<string[]> {
  const ends: string[] = [];
  for (let i = 0; i < markers.length - 1; i += 1) {
    const next = markers[i + 1];
    if (!next) {
      throw new Error('invariant violation: markers[i + 1] undefined inside bounded loop');
    }
    ends.push(`[T${tIndex(next.start_token) - 1}]`);
  }
  const last = markers[markers.length - 1];
  if (!last) {
    throw new Error('invariant violation: no markers to bound');
  }
  ends.push(await determineLastEnd(callStructured, last, lines, lookup));
  return ends;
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
  utterances: Utterance[],
): Promise<SegmentRow[]> {
  const segments: SegmentRow[] = [];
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
    const chapterText = lines.slice(startIdx, endIdx + 1).join('\n');
    const userPrompt = buildStep3UserPrompt(marker.marker_type, lines, startIdx, endIdx);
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
  return segments;
}

/**
 * Runs the three LLM steps over a transcript and returns the segment rows.
 * Executive-session text is redacted first, so no LLM prompt and no segment
 * field sees it; the returned utterances are the redacted ones.
 */
export async function segmentTranscript(
  callStructured: CallStructured,
  meetingId: string,
  rawUtterances: Utterance[],
): Promise<{ segments: SegmentRow[]; executiveSessionUnclosed: boolean; utterances: Utterance[] }> {
  const redaction = redactExecutiveSessions(rawUtterances);
  const utterances = redaction.utterances;
  if (redaction.redactedCount > 0) {
    console.log(
      `exec-session-redacted meeting_id=${meetingId} utterances=${redaction.redactedCount} unclosed=${redaction.unclosed}`,
    );
  }

  const tInput = buildTTokenInput(utterances);
  const lines = tInput.text.split('\n');

  const markers = await extractMarkers(callStructured, tInput.text, tInput.lookup);
  const ends = await determineBoundaries(callStructured, markers, lines, tInput.lookup);
  const segments = await generateTitlesAndDescriptions(
    callStructured,
    meetingId,
    markers,
    ends,
    lines,
    utterances,
  );
  return { segments, executiveSessionUnclosed: redaction.unclosed, utterances };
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
    const utterances = await downloadTranscript(deps.supabase, meeting.transcript_url);
    const { segments } = await segmentTranscript(deps.callStructured, meeting.id, utterances);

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
