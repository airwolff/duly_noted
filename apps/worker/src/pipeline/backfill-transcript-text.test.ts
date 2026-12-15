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
  transcript_text: null as string | null,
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
  it('embeds once, then writes text and embedding together in one update per row', async () => {
    const { client, updates } = stub(segs);
    const embed = vi.fn<CallEmbedder>(async (inputs) => inputs.map(() => [0.1, 0.2]));
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 3 });

    const texts = segs.map((s) => spanText(utterances, s.start_time_seconds, s.end_time_seconds));
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toEqual(
      segs.map((s, i) => buildEmbeddingInput({ ...s, transcript_text: texts[i]! })),
    );
    expect(updates.map((u) => u.id)).toEqual(['s0', 's1', 's2']);
    expect(updates.map((u) => u.patch)).toEqual(
      texts.map((t) => ({ transcript_text: t, embedding: '[0.1,0.2]' })),
    );
    expect(updates.every((u) => !('status' in u.patch))).toBe(true);
  });

  it('leaves a segment that already has transcript_text untouched and does not re-embed it', async () => {
    const filled = { ...segs[1]!, transcript_text: 'Exact text from the new worker.' };
    const { client, updates } = stub([segs[0]!, filled, segs[2]!]);
    const embed = vi.fn<CallEmbedder>(async (inputs) => inputs.map(() => [0.1, 0.2]));
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 2 });
    expect(updates.map((u) => u.id)).toEqual(['s0', 's2']);
    expect(updates.some((u) => u.id === 's1')).toBe(false);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toHaveLength(2);
  });

  it('makes no embedding call for a fully filled meeting', async () => {
    const { client, updates } = stub(segs.map((s) => ({ ...s, transcript_text: 'Exact.' })));
    const embed = vi.fn<CallEmbedder>();
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 0 });
    expect(embed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('skips a meeting with no segments', async () => {
    const { client, updates } = stub([]);
    const embed = vi.fn<CallEmbedder>();
    const out = await backfillMeeting({ supabase: client, embed, utterances }, 'm1');
    expect(out).toEqual({ segments: 0 });
    expect(embed).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('writes nothing when the embed call throws, so a re-run retries every row', async () => {
    const { client, updates } = stub(segs);
    const embed = vi.fn<CallEmbedder>(async () => {
      throw new Error('openai down');
    });
    await expect(backfillMeeting({ supabase: client, embed, utterances }, 'm1')).rejects.toThrow(
      'openai down',
    );
    expect(updates).toEqual([]);
  });

  it('throws when the embedder returns the wrong count', async () => {
    const { client, updates } = stub(segs);
    const embed = vi.fn<CallEmbedder>(async () => [[0.1]]);
    await expect(backfillMeeting({ supabase: client, embed, utterances }, 'm1')).rejects.toThrow(
      'expected 3 vectors',
    );
    expect(updates).toEqual([]);
  });
});
