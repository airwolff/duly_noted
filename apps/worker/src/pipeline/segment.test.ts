import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import type { CallStructured } from './anthropic.js';
import { runSegmentationOnce } from './segment.js';

interface UpdateCall {
  patch: Record<string, unknown>;
  filters: { column: string; value: string }[];
}

interface RpcCall {
  fn: string;
  args: unknown;
}

interface StubOptions {
  claimRow: { id: string; transcript_url: string | null; duration_seconds: number | null } | null;
  transcriptJson: string;
  completeError?: string;
  // The row left its claimed status before markFailed ran.
  rowMoved?: boolean;
  downloadError?: string;
}

function makeStubClient(options: StubOptions): {
  client: SupabaseClient<Database>;
  rpcCalls: RpcCall[];
  updateCalls: UpdateCall[];
} {
  const rpcCalls: RpcCall[] = [];
  const updateCalls: UpdateCall[] = [];

  const client = {
    rpc(fn: string, args?: unknown) {
      rpcCalls.push({ fn, args });
      if (fn === 'claim_segmenting_meeting') {
        return Promise.resolve({
          data: options.claimRow ? [options.claimRow] : [],
          error: null,
        });
      }
      if (fn === 'complete_segmentation') {
        if (options.completeError) {
          return Promise.resolve({ data: null, error: { message: options.completeError } });
        }
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: { message: `unexpected rpc: ${fn}` } });
    },
    storage: {
      from() {
        return {
          download() {
            if (options.downloadError) {
              return Promise.resolve({ data: null, error: { message: options.downloadError } });
            }
            return Promise.resolve({
              data: new Blob([options.transcriptJson], { type: 'application/json' }),
              error: null,
            });
          },
        };
      },
    },
    from() {
      return {
        update(patch: Record<string, unknown>) {
          return {
            eq(idColumn: string, id: string) {
              return {
                eq(statusColumn: string, status: string) {
                  return {
                    select() {
                      updateCalls.push({
                        patch,
                        filters: [
                          { column: idColumn, value: id },
                          { column: statusColumn, value: status },
                        ],
                      });
                      return Promise.resolve({
                        data: options.rowMoved ? [] : [{ id }],
                        error: null,
                      });
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient<Database>;

  return { client, rpcCalls, updateCalls };
}

const synthTranscript = JSON.stringify({
  utterances: [
    { start: 0, end: 3000, text: 'Welcome to the meeting.', speaker: 'A' },
    { start: 3000, end: 6000, text: 'First on the agenda is the budget.', speaker: 'A' },
    { start: 6000, end: 9000, text: 'I move we approve.', speaker: 'B' },
  ],
});

describe('runSegmentationOnce', () => {
  it('returns idle when no segmenting row is claimable', async () => {
    const { client } = makeStubClient({ claimRow: null, transcriptJson: '' });
    const callStructured: CallStructured = vi.fn();
    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    expect(outcome).toEqual({ kind: 'idle' });
    expect(callStructured).not.toHaveBeenCalled();
  });

  it('runs the three-step pipeline and calls complete_segmentation on success', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-1',
        transcript_url: 'meetings/meeting-1/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
    });

    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({
        markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }],
      })
      .mockResolvedValueOnce({ end_token: '[T2]' })
      .mockResolvedValueOnce({ title: 'Budget item', description: 'Discussion of the budget.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    if (outcome.kind === 'segmented') {
      expect(outcome.meetingId).toBe('meeting-1');
      expect(outcome.segmentCount).toBe(1);
    }

    expect(callStructured).toHaveBeenCalledTimes(3);
    const completeCall = rpcCalls.find((c) => c.fn === 'complete_segmentation');
    expect(completeCall).toBeDefined();
    const args = completeCall!.args as { p_meeting_id: string; p_segments: unknown[] };
    expect(args.p_meeting_id).toBe('meeting-1');
    expect(args.p_segments).toHaveLength(1);
    const segment = args.p_segments[0] as Record<string, unknown>;
    expect(segment.sequence_order).toBe(0);
    expect(segment.marker_type).toBe('AGENDA_ITEM');
    expect(segment.title).toBe('Budget item');
    expect(segment.start_time_seconds).toBe(0);
    expect(segment.end_time_seconds).toBe(9);
    expect((segment.start_time_seconds as number) < (segment.end_time_seconds as number)).toBe(
      true,
    );
  });

  it('sends the full chapter text without T-tokens as transcript_text, keeping the excerpt', async () => {
    const long = 'word '.repeat(200).trim();
    const transcriptJson = JSON.stringify({
      utterances: [
        { start: 0, end: 3000, text: long, speaker: 'A' },
        { start: 3000, end: 6000, text: long, speaker: 'B' },
        { start: 6000, end: 9000, text: 'Closing.' },
      ],
    });
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-1', transcript_url: 'm/t.json', duration_seconds: 600 },
      transcriptJson,
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }] })
      .mockResolvedValueOnce({ end_token: '[T2]' })
      .mockResolvedValueOnce({ title: 'Item', description: 'Desc.' });
    await runSegmentationOnce({ supabase: client, callStructured });
    const args = rpcCalls.find((c) => c.fn === 'complete_segmentation')!.args as {
      p_segments: Record<string, unknown>[];
    };
    const seg = args.p_segments[0]!;
    const expected = `A: ${long}\nB: ${long}\nClosing.`;
    expect(seg.transcript_text).toBe(expected);
    expect(String(seg.transcript_text)).not.toMatch(/\[T\d+\]/);
    expect((seg.transcript_text as string).length).toBeGreaterThan(500);
    expect(seg.transcript_excerpt).toBe(
      `[T0] A: ${long}\n[T1] B: ${long}\n[T2] Closing.`.slice(0, 500),
    );
  });

  it('marks failed when the transcript has no utterances', async () => {
    const { client, updateCalls, rpcCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-2',
        transcript_url: 'meetings/meeting-2/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: JSON.stringify({ utterances: [] }),
    });
    const callStructured: CallStructured = vi.fn();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/no utterances/);
    }
    expect(callStructured).not.toHaveBeenCalled();
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
    expect(rpcCalls.some((c) => c.fn === 'complete_segmentation')).toBe(false);
  });

  it('marks failed without calling Anthropic when the transcript is not English', async () => {
    const { client, updateCalls, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-fr', transcript_url: 'm/fr.json', duration_seconds: 600 },
      transcriptJson: JSON.stringify({
        language_code: 'fr',
        language_confidence: 0.9951,
        utterances: [{ start: 0, end: 3000, text: 'Bienvenue a la reunion.', speaker: 'A' }],
      }),
    });
    const callStructured: CallStructured = vi.fn();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/transcript language is fr \(confidence 0\.9951\)/);
    }
    expect(callStructured).not.toHaveBeenCalled();
    expect(updateCalls.find((c) => c.patch.status === 'failed')).toBeDefined();
    expect(rpcCalls.some((c) => c.fn === 'complete_segmentation')).toBe(false);
  });

  it('marks failed when claimed row is missing transcript_url', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: { id: 'meeting-3', transcript_url: null, duration_seconds: 600 },
      transcriptJson: '',
    });
    const callStructured: CallStructured = vi.fn();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/transcript_url/);
    }
    expect(callStructured).not.toHaveBeenCalled();
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });

  it('marks failed with enriched message when step 3 returns an oversize title', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-5',
        transcript_url: 'meetings/meeting-5/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
    });
    const oversizeTitle = 'x'.repeat(121);
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({
        markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }],
      })
      .mockResolvedValueOnce({ end_token: '[T2]' })
      // Twice: the correction retry gets one more shot before the row fails.
      .mockResolvedValue({ title: oversizeTitle, description: 'Discussion of the budget.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toBe('title length 121 out of bounds [1, 120]');
    }
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
    expect(failPatch!.patch.last_error).toBe('title length 121 out of bounds [1, 120]');
  });

  it('treats an end_token one line before the start as a one-line chapter', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-6',
        transcript_url: 'meetings/meeting-6/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({
        markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T1]' }],
      })
      .mockResolvedValueOnce({ end_token: '[T0]' })
      .mockResolvedValueOnce({ title: 'Budget item', description: 'The budget came up.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    const args = rpcCalls.find((c) => c.fn === 'complete_segmentation')!.args as {
      p_segments: Record<string, unknown>[];
    };
    expect(args.p_segments[0]!.start_time_seconds).toBe(3);
    expect(args.p_segments[0]!.end_time_seconds).toBe(6);
  });

  it('marks failed when step 2 returns an end_token well before the start', async () => {
    const { client } = makeStubClient({
      claimRow: {
        id: 'meeting-7',
        transcript_url: 'meetings/meeting-7/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({
        markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T2]' }],
      })
      .mockResolvedValueOnce({ end_token: '[T0]' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toBe('step 2 returned end_token [T0] before start_token [T2]');
    }
  });

  it('reports lost, not failed, when the row left chaptering before complete', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-7',
        transcript_url: 'meetings/meeting-7/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
      completeError: 'complete_segmentation: meeting meeting-7 not in chaptering state',
      rowMoved: true,
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }] })
      .mockResolvedValueOnce({ end_token: '[T2]' })
      .mockResolvedValueOnce({ title: 'Budget', description: 'Discussion of the budget.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('lost');
    if (outcome.kind === 'lost') {
      expect(outcome.message).toMatch(/not in chaptering state/);
    }
    // The failure write was attempted only for a row still in chaptering.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.filters).toEqual([
      { column: 'id', value: 'meeting-7' },
      { column: 'status', value: 'chaptering' },
    ]);
  });

  it('marks failed when step 1 returns a T-token not in the lookup', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: {
        id: 'meeting-4',
        transcript_url: 'meetings/meeting-4/transcript.json',
        duration_seconds: 600,
      },
      transcriptJson: synthTranscript,
    });
    const callStructured: CallStructured = vi.fn().mockResolvedValueOnce({
      markers: [{ marker_type: 'VOTE', start_token: '[T99]' }],
    });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/\[T99\]/);
    }
    expect(callStructured).toHaveBeenCalledTimes(1);
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });
});
