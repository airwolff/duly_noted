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
 * Writes segments.transcript_text and re-embeds every segment of one
 * published meeting with a single embed call. Writes only transcript_text
 * and embedding, never status, so re-running is harmless. A meeting with no
 * segments is skipped.
 */
export async function backfillMeeting(
  deps: BackfillDeps,
  meetingId: string,
): Promise<{ segments: number }> {
  const { supabase, embed, utterances } = deps;
  const { data, error } = await supabase
    .from('segments')
    .select('id, title, description, transcript_excerpt, start_time_seconds, end_time_seconds')
    .eq('meeting_id', meetingId)
    .order('start_time_seconds', { ascending: true });
  if (error) {
    throw new Error(`segments fetch failed for meeting ${meetingId}: ${error.message}`);
  }
  const segments = data ?? [];
  if (segments.length === 0) return { segments: 0 };

  const texts = segments.map((s) => spanText(utterances, s.start_time_seconds, s.end_time_seconds));
  for (let i = 0; i < segments.length; i += 1) {
    const { error: upErr } = await supabase
      .from('segments')
      .update({ transcript_text: texts[i]! })
      .eq('id', segments[i]!.id);
    if (upErr) throw new Error(`transcript_text update failed: ${upErr.message}`);
  }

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
      .update({ embedding: `[${vectors[i]!.join(',')}]` })
      .eq('id', segments[i]!.id);
    if (upErr) throw new Error(`embedding update failed: ${upErr.message}`);
  }
  return { segments: segments.length };
}
