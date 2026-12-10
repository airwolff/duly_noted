import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { composeWebhookUrl } from '@duly-noted/shared';
import { claimPendingMeeting } from './claim.js';
import { extractHlsAudio, extractYouTubeAudio } from './extract.js';
import { resolveThsHlsUrl } from './ths-source.js';
import { uploadAudio, signAudioUrl } from './upload.js';
import { submitToAssemblyAI } from './asr-submit.js';
import { markFailed } from './fail.js';
import type { CallStructured } from './anthropic.js';
import { runSegmentationOnce } from './segment.js';
import { runSummarizationOnce } from './summarize.js';
import type { CallEmbedder } from '../embedding/openai.js';
import { runEmbeddingOnce } from '../embedding/run.js';

export type RunOutcome =
  | { kind: 'idle' }
  | { kind: 'submitted'; meetingId: string; transcriptId: string }
  | { kind: 'segmented'; meetingId: string; segmentCount: number }
  | { kind: 'summarized'; meetingId: string }
  | { kind: 'embedded'; meetingId: string; segmentCount: number }
  | { kind: 'failed'; meetingId: string; message: string };

export interface RunDeps {
  supabase: SupabaseClient<Database>;
  supabaseUrl: string;
  asrVendorApiKey: string;
  asrWebhookSecret: string;
  callStructured: CallStructured;
  embed: CallEmbedder;
  ytDlpProxyUrl?: string;
}

/**
 * Run the worker pipeline for a single tick. Dispatch order is closest-to-
 * publication first: embed → summarize → segment → pending. Older work drains
 * through the pipeline rather than starving behind newer pending rows. Each
 * handler returns idle if there is no work in its state, falling through to
 * the next. On any error after a claim, the meeting is marked failed and
 * the tick returns; per CLAUDE.md §7 there is no automatic retry.
 */
export async function runPipelineOnce(deps: RunDeps): Promise<RunOutcome> {
  const embedOutcome = await runEmbeddingOnce({
    supabase: deps.supabase,
    embed: deps.embed,
  });
  if (embedOutcome.kind !== 'idle') {
    return embedOutcome;
  }
  const summarizeOutcome = await runSummarizationOnce({
    supabase: deps.supabase,
    callStructured: deps.callStructured,
  });
  if (summarizeOutcome.kind !== 'idle') {
    return summarizeOutcome;
  }
  const segmentOutcome = await runSegmentationOnce({
    supabase: deps.supabase,
    callStructured: deps.callStructured,
  });
  if (segmentOutcome.kind !== 'idle') {
    return segmentOutcome;
  }
  return runPendingOnce(deps);
}

async function runPendingOnce(deps: RunDeps): Promise<RunOutcome> {
  const claim = await claimPendingMeeting(deps.supabase);
  if (!claim) {
    return { kind: 'idle' };
  }
  if (claim.kind === 'malformed') {
    await markFailed(deps.supabase, claim.meetingId, claim.message);
    return { kind: 'failed', meetingId: claim.meetingId, message: claim.message };
  }
  const { meeting } = claim;

  let workDir: string | undefined;
  try {
    workDir = await mkdtemp(path.join(tmpdir(), 'duly-noted-'));
    const audioPath = path.join(workDir, `${meeting.id}.opus`);
    if (meeting.source === 'ths') {
      // Direct from the THS CDN, never through the proxy (ADR 0026).
      const hlsUrl = await resolveThsHlsUrl(deps.supabase, meeting);
      await extractHlsAudio(hlsUrl, audioPath);
    } else {
      await extractYouTubeAudio(meeting.youtube_id, audioPath, deps.ytDlpProxyUrl);
    }

    const storagePath = await uploadAudio(deps.supabase, meeting.id, audioPath);
    const signedUrl = await signAudioUrl(deps.supabase, storagePath);

    const transcriptId = await submitToAssemblyAI({
      apiKey: deps.asrVendorApiKey,
      audioUrl: signedUrl,
      webhookUrl: composeWebhookUrl(deps.supabaseUrl),
      webhookSecret: deps.asrWebhookSecret,
    });

    const { error: updateError } = await deps.supabase
      .from('meetings')
      .update({
        asr_transcript_id: transcriptId,
        audio_url: storagePath,
        status: 'transcribing',
      })
      .eq('id', meeting.id)
      .eq('status', 'extracting');
    if (updateError) {
      throw new Error(`final state update failed: ${updateError.message}`);
    }

    return { kind: 'submitted', meetingId: meeting.id, transcriptId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFailed(deps.supabase, meeting.id, message);
    return { kind: 'failed', meetingId: meeting.id, message };
  } finally {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
