import { createServiceClient } from '@duly-noted/db';
import { loadEnv } from '../src/env.js';
import { createOpenAIEmbedder } from '../src/embedding/openai.js';
import { downloadTranscript } from '../src/pipeline/transcript.js';
import { backfillMeeting } from '../src/pipeline/backfill-transcript-text.js';

/**
 * One-off backfill: writes segments.transcript_text (the full agenda-item
 * text) and re-embeds each segment, for every published meeting. Writes only
 * transcript_text and embedding, never status. One embed call per meeting.
 *
 * Fills only segments whose transcript_text is null, so rows written by the
 * segmentation worker (exact text) are never overwritten, and a fully filled
 * meeting makes no embedding call. Each row's transcript_text and embedding
 * are written together in one update, only after the embed call succeeds, so
 * a row is either still null or fully current. Re-running is safe: it
 * retries exactly the rows still null.
 *
 * The text is an approximation: segments store whole-second bounds, so
 * spanText keeps the utterances whose start time falls in [startSec, endSec)
 * with endSec ceil'd, which can include or drop one boundary utterance (±1).
 *
 * A failure on one meeting is logged and counted, and the run continues with
 * the next meeting; the process exits 1 at the end if any meeting failed.
 * Re-running retries the failed meetings' still-null rows.
 *
 * Invoke with: pnpm -F worker backfill:transcript-text
 */

async function main(): Promise<void> {
  const env = loadEnv();
  const supabase = createServiceClient({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  });
  const embed = createOpenAIEmbedder(env.OPENAI_API_KEY);

  const { data, error } = await supabase
    .from('meetings')
    .select('id, transcript_url')
    .eq('status', 'published')
    .order('id', { ascending: true });
  if (error) throw new Error(`meetings fetch failed: ${error.message}`);
  const meetings = data ?? [];
  console.log(`backfill-transcript-text: ${meetings.length} published meetings`);

  let done = 0;
  let totalSegments = 0;
  const failed: string[] = [];
  for (const meeting of meetings) {
    try {
      if (!meeting.transcript_url) throw new Error('no transcript_url');
      const utterances = await downloadTranscript(supabase, meeting.transcript_url);
      const { segments } = await backfillMeeting({ supabase, embed, utterances }, meeting.id);
      console.log(`backfill-transcript-text: ${meeting.id} ${segments} segments`);
      done += 1;
      totalSegments += segments;
    } catch (err) {
      failed.push(meeting.id);
      console.error(
        `backfill-transcript-text: ${meeting.id} FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  console.log(
    `backfill-transcript-text: ${done} meetings ok, ${failed.length} failed, ${totalSegments} segments`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
