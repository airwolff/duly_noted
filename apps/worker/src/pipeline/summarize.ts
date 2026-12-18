import type { SupabaseClient } from '@supabase/supabase-js';
import { ZodError } from 'zod';
import type { Database } from '@duly-noted/db';
import {
  buildSummaryUserPrompt,
  checkSummary,
  SUMMARY_MAX_CHARS,
  SUMMARY_MIN_CHARS,
  summaryJsonSchema,
  summaryOutputSchema,
  SUMMARIZATION_SYSTEM_PROMPT,
  type QualityFlag,
  type QualityMetadata,
  type SummaryPromptInput,
  type SummaryPromptSegment,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import { failRun, type FailOutcome } from './fail.js';
import { LengthBoundsError, parseWithLengthRetry } from './length-retry.js';
import { loadBoardAndTownNames } from './meeting-metadata.js';
import {
  describeLlmError,
  logQualityFlags,
  logQualityRetry,
  problemLines,
  retryTriggers,
} from './quality-retry.js';

/**
 * Slice 4 summarization orchestrator. Picks up a meeting parked at
 * status='summarizing' (Slice 3-set), runs the single Anthropic summary call,
 * and atomically writes the summary + advances status to 'embedding' via the
 * complete_summarization RPC (the embedding pass then publishes it). The claim RPC moves the row to the transient
 * 'summarizing_inflight' state so re-claim is gated while the LLM call runs
 * outside the Postgres transaction (mirrors Slice 3's chaptering pattern).
 *
 * On any thrown error after claim, the row is marked failed (CLAUDE.md §7:
 * no automatic retry). The Anthropic wrapper handles transient API-level
 * retries internally; an exception escaping it is terminal.
 */

// Per SPEC §Stage 6 the summary is ~500 tokens. Adaptive thinking
// (anthropic.ts) shares this cap with the answer, so it leaves room for it;
// only generated tokens are billed.
const SUMMARY_MAX_OUTPUT_TOKENS = 8192;

export type SummarizeOutcome =
  | { kind: 'idle' }
  | { kind: 'summarized'; meetingId: string }
  | FailOutcome;

export interface SummarizeDeps {
  supabase: SupabaseClient<Database>;
  callStructured: CallStructured;
}

interface ClaimedSummarizingMeeting {
  id: string;
  board_id: string;
  title: string | null;
  meeting_date: string | null;
  // Null for Town Hall Streams meetings (ADR 0026). Not read here.
  youtube_id: string | null;
}

async function claimSummarizingMeeting(
  supabase: SupabaseClient<Database>,
): Promise<ClaimedSummarizingMeeting | null> {
  const { data, error } = await supabase.rpc('claim_summarizing_meeting');
  if (error) {
    throw new Error(`claim_summarizing_meeting RPC failed: ${error.message}`);
  }
  if (!data || data.length === 0) return null;
  const row = data[0];
  if (!row) {
    throw new Error('claim_summarizing_meeting RPC returned empty row in non-empty data array');
  }
  return row;
}

function parseSummaryWithLengthDetail(raw: unknown): { summary: string } {
  try {
    return summaryOutputSchema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      if (issue && (issue.code === 'too_big' || issue.code === 'too_small')) {
        const actualLen =
          typeof raw === 'object' &&
          raw !== null &&
          'summary' in raw &&
          typeof (raw as { summary: unknown }).summary === 'string'
            ? (raw as { summary: string }).summary.length
            : 'unknown';
        throw new LengthBoundsError(
          `summary length ${actualLen} out of bounds [${SUMMARY_MIN_CHARS}, ${SUMMARY_MAX_CHARS}]`,
        );
      }
    }
    throw err;
  }
}

async function loadSegments(
  supabase: SupabaseClient<Database>,
  meetingId: string,
): Promise<{ segments: SummaryPromptSegment[]; transcriptTexts: (string | null)[] }> {
  const { data, error } = await supabase
    .from('segments')
    .select('sequence_order, marker_type, title, description, transcript_excerpt, transcript_text')
    .eq('meeting_id', meetingId)
    .order('sequence_order', { ascending: true });
  if (error) {
    throw new Error(`segments query failed for ${meetingId}: ${error.message}`);
  }
  const rows = data ?? [];
  return {
    segments: rows.map((s) => ({
      sequence_order: s.sequence_order,
      marker_type: s.marker_type,
      title: s.title,
      description: s.description,
      transcript_excerpt: s.transcript_excerpt,
    })),
    transcriptTexts: rows.map((s) => s.transcript_text),
  };
}

/**
 * What the summary is checked against. sourceText is the segments'
 * transcript_text joined with newlines; meetingId is for the log line only.
 */
export interface SummaryGrounding {
  sourceText: string;
  metadata: QualityMetadata;
  meetingId: string;
}

export function buildSummaryCorrectionNote(summary: string, flags: QualityFlag[]): string {
  return `\n\nCorrection needed. Your previous summary was: "${summary}". These problems were found: ${problemLines(flags)}. Rewrite the summary so every name, number and month appears in the meeting metadata or segments above; describe anything unclear in general terms; never refer to a person by a single-letter speaker label.`;
}

/**
 * One summary call with the length-retry loop. Pure of DB access, so scripts
 * can reuse it. With `grounding`, a length-valid summary that fails a
 * grounding check (RETRY_TRIGGER_CHECKS) gets one more call through the same
 * correction-note path, and the retry is kept only if it has fewer trigger
 * flags. A retry that throws or fails length validation leaves the original.
 */
export async function summarizeSegments(
  callStructured: CallStructured,
  input: SummaryPromptInput,
  label: string,
  grounding?: SummaryGrounding,
): Promise<string> {
  const userPrompt = buildSummaryUserPrompt(input);
  const call = (correctionNote: string): Promise<unknown> =>
    callStructured({
      systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
      userPrompt: userPrompt + correctionNote,
      jsonSchema: summaryJsonSchema,
      maxTokens: SUMMARY_MAX_OUTPUT_TOKENS,
    });
  const parsed = await parseWithLengthRetry(call, parseSummaryWithLengthDetail, label);
  if (!grounding) return parsed.summary;

  const check = (summary: string): QualityFlag[] =>
    retryTriggers(
      checkSummary({ summary, sourceText: grounding.sourceText, metadata: grounding.metadata }),
    );
  const flags = check(parsed.summary);
  if (flags.length === 0) return parsed.summary;

  const target = 'summary';
  let retried: string;
  try {
    retried = parseSummaryWithLengthDetail(
      await call(buildSummaryCorrectionNote(parsed.summary, flags)),
    ).summary;
  } catch (err) {
    logQualityRetry({
      meetingId: grounding.meetingId,
      target,
      flagsBefore: flags.length,
      flagsAfter: 'failed',
      kept: 'original',
      error: describeLlmError(err, 'summary'),
    });
    return parsed.summary;
  }
  const flagsAfter = check(retried).length;
  const keepRetry = flagsAfter < flags.length;
  logQualityRetry({
    meetingId: grounding.meetingId,
    target,
    flagsBefore: flags.length,
    flagsAfter,
    kept: keepRetry ? 'retry' : 'original',
  });
  return keepRetry ? retried : parsed.summary;
}

export async function runSummarizationOnce(deps: SummarizeDeps): Promise<SummarizeOutcome> {
  const meeting = await claimSummarizingMeeting(deps.supabase);
  if (!meeting) return { kind: 'idle' };

  try {
    const { boardName, townName } = await loadBoardAndTownNames(deps.supabase, meeting.board_id);
    const { segments, transcriptTexts } = await loadSegments(deps.supabase, meeting.id);

    if (segments.length === 0) {
      throw new Error('summarizing row has no segments');
    }

    // Rows written before transcript_text existed have none; checking the
    // summary against a partial transcript would flag grounded names.
    const sourceTexts = transcriptTexts.filter((t): t is string => t !== null);
    const grounding: SummaryGrounding | undefined =
      sourceTexts.length === transcriptTexts.length
        ? {
            sourceText: sourceTexts.join('\n'),
            metadata: {
              townName,
              boardName,
              meetingTitle: meeting.title,
              meetingDate: meeting.meeting_date,
            },
            meetingId: meeting.id,
          }
        : undefined;

    const summary = await summarizeSegments(
      deps.callStructured,
      {
        boardName,
        townName,
        meetingTitle: meeting.title,
        meetingDate: meeting.meeting_date,
        segments,
      },
      `summary meeting_id=${meeting.id}`,
      grounding,
    );
    // Without grounding there is no full source to check against, so no line.
    // Diagnostic only: a failure here must never fail the meeting.
    try {
      if (grounding) {
        logQualityFlags({
          meetingId: meeting.id,
          stage: 'summary',
          flags: checkSummary({
            summary,
            sourceText: grounding.sourceText,
            metadata: grounding.metadata,
          }),
        });
      }
    } catch {
      console.warn(`quality-flags-failed meeting_id=${meeting.id} stage=summary`);
    }

    const { error: completeErr } = await deps.supabase.rpc('complete_summarization', {
      p_meeting_id: meeting.id,
      p_summary: summary,
    });
    if (completeErr) {
      throw new Error(`complete_summarization RPC failed: ${completeErr.message}`);
    }

    return { kind: 'summarized', meetingId: meeting.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return failRun(deps.supabase, meeting.id, message, 'summarizing_inflight');
  }
}
