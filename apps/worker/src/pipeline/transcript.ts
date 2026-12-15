import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import type { Utterance } from '@duly-noted/shared';

export const BUCKET = 'meeting-artifacts';

const utteranceSchema = z.object({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
  speaker: z.union([z.string(), z.null()]).optional(),
});

export const transcriptArtifactSchema = z.object({
  utterances: z.array(utteranceSchema),
});

export async function downloadTranscript(
  supabase: SupabaseClient<Database>,
  storagePath: string,
): Promise<Utterance[]> {
  const { data, error } = await supabase.storage.from(BUCKET).download(storagePath);
  if (error || !data) {
    throw new Error(`storage download failed for ${storagePath}: ${error?.message ?? 'no data'}`);
  }
  const text = await data.text();
  const json: unknown = JSON.parse(text);
  const parsed = transcriptArtifactSchema.parse(json);
  if (parsed.utterances.length === 0) {
    throw new Error('transcript has no utterances');
  }
  return parsed.utterances.map((u) => ({
    start: u.start,
    end: u.end,
    text: u.text,
    speaker: u.speaker ?? undefined,
  }));
}
