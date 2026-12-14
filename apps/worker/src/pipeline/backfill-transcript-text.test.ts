import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { buildEmbeddingInput, spanText, type Utterance } from '@duly-noted/shared';
import type { CallEmbedder } from '../embedding/openai.js';
import { backfillMeeting } from './backfill-transcript-text.js';

const utterances: Utterance[] = [
  { start: 0, end: 3000, text: 'Welcome.', speaker: 'A' },
  { start: 3000, end: 6000, text: 'Budget item.', speaker: 'A' },
  { start: 6000, end: 9000, text: 'I move we approve.', speaker: 'B' },
];

const segs = [0, 1, 2].map((i) => ({
  id: `s${i}`,
  title: `T${i}`,
  description: `D${i}`,
  transcript_excerpt: `E${i}`,
  start_time_seconds: i * 3,
  end_time_seconds: i * 3 + 3,
}));

function stub(segments: typeof segs) {
  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  const client = {
    from(table: string) {
      expect(table).toBe('segments');
      return {
        select: () => ({
          eq: () => ({
            order: () => Promise.resolve({ data: segments, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: (_col: string, id: string) => {
            updates.push({ id, patch });
            return Promise.resolve({ error: null });
          },
        }),
      };
    },
  } as unknown as SupabaseClient<Database>;
  return { client, updates };
}

describe('backfillMeeting', () => {
  it('writes span text, embeds once, writes each embedding', async () => {
    const { client, updates } = stub(segs);
    const embed = vi.fn<CallEmbedder>(async (inputs) => inputs.map(() => [0.1, 0.2]));
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 3 });

    const texts = segs.map((s) => spanText(utterances, s.start_time_seconds, s.end_time_seconds));
    expect(updates.slice(0, 3).map((u) => u.patch)).toEqual(
      texts.map((t) => ({ transcript_text: t })),
    );
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toEqual(
      segs.map((s, i) => buildEmbeddingInput({ ...s, transcript_text: texts[i]! })),
    );
    expect(updates.slice(3).map((u) => u.patch)).toEqual(
      segs.map(() => ({ embedding: '[0.1,0.2]' })),
    );
    expect(updates.every((u) => !('status' in u.patch))).toBe(true);
  });

  it('skips a meeting with no segments', async () => {
    const { client, updates } = stub([]);
    const embed = vi.fn<CallEmbedder>();
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 0 });
    expect(embed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('throws when the embedder returns the wrong count', async () => {
    const { client } = stub(segs);
    const embed = vi.fn<CallEmbedder>(async () => [[0.1]]);
    await expect(backfillMeeting({ supabase: client, embed, utterances }, 'm1')).rejects.toThrow(
      'expected 3 vectors',
    );
  });
});
