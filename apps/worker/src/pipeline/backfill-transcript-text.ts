import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { buildEmbeddingInput, spanText, type Utterance } from '@duly-noted/shared';
import type { CallEmbedder } from '../embedding/openai.js';

export interface BackfillDeps {
  supabase: SupabaseClient<Database>;
  embed: CallEmbedder;
  utterances: Utterance[];
}

/**
 * Fills segments.transcript_text and re-embeds the segments of one published
 * meeting that do not have it yet, with a single embed call. Rows whose
 * transcript_text is already set (exact text from the segmentation worker)
 * are left untouched. Nothing is written until the embed call succeeds, and
 * each row then gets transcript_text and embedding in one update, so a row is
 * either untouched (still null) or fully current. A failure partway leaves
 * the remaining rows null and a re-run retries exactly those. Never writes
 * status. A meeting with no segments, or with every segment already filled,
 * is skipped without an embedding call. Returns the number of segments filled.
 */
export async function backfillMeeting(
  deps: BackfillDeps,
  meetingId: string,
): Promise<{ segments: number }> {
  const { supabase, embed, utterances } = deps;
  const { data, error } = await supabase
    .from('segments')
    .select(
      'id, title, description, transcript_excerpt, transcript_text, start_time_seconds, end_time_seconds',
    )
    .eq('meeting_id', meetingId)
    .order('start_time_seconds', { ascending: true });
  if (error) {
    throw new Error(`segments fetch failed for meeting ${meetingId}: ${error.message}`);
  }
  const segments = (data ?? []).filter((s) => s.transcript_text === null);
  if (segments.length === 0) return { segments: 0 };

  const texts = segments.map((s) => spanText(utterances, s.start_time_seconds, s.end_time_seconds));
  const inputs = segments.map((s, i) =>
    buildEmbeddingInput({
      title: s.title,
      description: s.description,
      transcript_excerpt: s.transcript_excerpt,
      transcript_text: texts[i]!,
    }),
  );
  const vectors = await embed(inputs);
  if (vectors.length !== segments.length) {
    throw new Error(
      `meeting ${meetingId}: expected ${segments.length} vectors, got ${vectors.length}`,
    );
  }
  for (let i = 0; i < segments.length; i += 1) {
    const { error: upErr } = await supabase
      .from('segments')
      .update({ transcript_text: texts[i]!, embedding: `[${vectors[i]!.join(',')}]` })
      .eq('id', segments[i]!.id);
    if (upErr) throw new Error(`segment update failed: ${upErr.message}`);
  }
  return { segments: segments.length };
}
