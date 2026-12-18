import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import {
  EXECUTIVE_SESSION_PLACEHOLDER,
  SPEAKER_MAP_SYSTEM_PROMPT,
  STEP_1_SYSTEM_PROMPT,
  STEP_2_SYSTEM_PROMPT,
  STEP_3_SYSTEM_PROMPT,
  type QualityMetadata,
  type Step1Marker,
  type Utterance,
  buildTTokenInput,
  speakerMapJsonSchema,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import {
  LONG_CHAPTER_SECONDS,
  MARKER_PRIORITY,
  STEP_3_CONTEXT_AFTER,
  STEP_3_CONTEXT_BEFORE,
  VOTE_RESULT_PATTERN,
  VOTE_RESULT_SCAN_CHARS,
  dedupeMarkers,
  runSegmentationOnce,
  segmentTranscript,
  shiftVoteResultMarkers,
} from './segment.js';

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

const META: QualityMetadata = {
  townName: 'Springfield',
  boardName: 'Select Board',
  meetingTitle: 'Regular Meeting',
  meetingDate: '2026-04-15',
};

const STUB_MEETING = {
  board_id: 'board-1',
  title: META.meetingTitle,
  meeting_date: META.meetingDate,
};
const STUB_BOARD = { name: META.boardName, towns: { name: META.townName } };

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
    from(table: string) {
      if (table === 'boards') {
        return {
          select() {
            return {
              eq() {
                return {
                  single() {
                    return Promise.resolve({ data: STUB_BOARD, error: null });
                  },
                };
              },
            };
          },
        };
      }
      // meetings: the metadata lookup, and markFailed's update.
      return {
        select() {
          return {
            eq() {
              return {
                single() {
                  return Promise.resolve({ data: STUB_MEETING, error: null });
                },
              };
            },
          };
        },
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

/** The speaker-map call's answer when it identifies nobody. Every run makes that call first. */
const NO_SPEAKERS = { speakers: [] };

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
      .mockResolvedValueOnce(NO_SPEAKERS)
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

    expect(callStructured).toHaveBeenCalledTimes(4);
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
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({ markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }] })
      .mockResolvedValueOnce({ end_token: '[T2]' })
      .mockResolvedValueOnce({ title: 'Item', description: 'Discussion.' });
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
      .mockResolvedValueOnce(NO_SPEAKERS)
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
      .mockResolvedValueOnce(NO_SPEAKERS)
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
      .mockResolvedValueOnce(NO_SPEAKERS)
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
      .mockResolvedValueOnce(NO_SPEAKERS)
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
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [{ marker_type: 'VOTE', start_token: '[T99]' }],
      });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/\[T99\]/);
    }
    expect(callStructured).toHaveBeenCalledTimes(2);
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });
});

function nineUtteranceTranscript(): string {
  return JSON.stringify({
    utterances: Array.from({ length: 9 }, (_, i) => ({
      start: i * 1000,
      end: i * 1000 + 900,
      text: `Line ${i}.`,
      speaker: 'A',
    })),
  });
}

interface StructuredCallArgs {
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: unknown;
  maxTokens: number;
}

function callsOf(callStructured: CallStructured): StructuredCallArgs[] {
  return (callStructured as unknown as { mock: { calls: [StructuredCallArgs][] } }).mock.calls.map(
    (c) => c[0],
  );
}

function completedSegments(rpcCalls: RpcCall[]): Record<string, unknown>[] {
  const call = rpcCalls.find((c) => c.fn === 'complete_segmentation');
  if (!call) throw new Error('complete_segmentation not called');
  return (call.args as { p_segments: Record<string, unknown>[] }).p_segments;
}

describe('dedupeMarkers', () => {
  it('keeps the marker earliest in MARKER_PRIORITY for a shared start token', () => {
    expect(MARKER_PRIORITY).toEqual([
      'AGENDA_ITEM',
      'PUBLIC_COMMENT',
      'VOTE',
      'DISCUSSION',
      'PROCEDURE',
    ]);
    expect(
      dedupeMarkers([
        { marker_type: 'PROCEDURE', start_token: '[T0]' },
        { marker_type: 'VOTE', start_token: '[T3]' },
        { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
        { marker_type: 'DISCUSSION', start_token: '[T5]' },
      ]),
    ).toEqual([
      { marker_type: 'PROCEDURE', start_token: '[T0]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
      { marker_type: 'DISCUSSION', start_token: '[T5]' },
    ]);
  });
});

describe('runSegmentationOnce: contiguous chapters', () => {
  const claimRow = { id: 'meeting-c', transcript_url: 'm/c.json', duration_seconds: 600 };

  it('produces one segment for duplicate step-1 markers on the same token', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow,
      transcriptJson: nineUtteranceTranscript(),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'VOTE', start_token: '[T3]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValueOnce({ title: 'Item', description: 'Discussion.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    const segments = completedSegments(rpcCalls);
    expect(segments).toHaveLength(1);
    expect(segments[0]!.marker_type).toBe('AGENDA_ITEM');
    expect(callStructured).toHaveBeenCalledTimes(4);
  });

  it('ends each chapter where the next starts and calls step 2 only for the last', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow,
      transcriptJson: nineUtteranceTranscript(),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'DISCUSSION', start_token: '[T3]' },
          { marker_type: 'VOTE', start_token: '[T6]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    const segments = completedSegments(rpcCalls);
    expect(segments).toHaveLength(3);
    expect(String(segments[0]!.transcript_text).split('\n')).toEqual([
      'A: Line 0.',
      'A: Line 1.',
      'A: Line 2.',
    ]);
    expect(String(segments[1]!.transcript_text).split('\n')).toEqual([
      'A: Line 3.',
      'A: Line 4.',
      'A: Line 5.',
    ]);
    expect(String(segments[2]!.transcript_text).split('\n')).toHaveLength(3);

    const calls = callsOf(callStructured);
    expect(calls).toHaveLength(1 + 1 + 1 + 3);
    const step2Calls = calls.filter((c) => c.systemPrompt === STEP_2_SYSTEM_PROMPT);
    expect(step2Calls).toHaveLength(1);
    const step2Transcript = step2Calls[0]!.userPrompt.split('Transcript:\n')[1]!;
    expect(step2Transcript.startsWith('[T6]')).toBe(true);
    expect(step2Transcript).not.toContain('[T5]');
  });

  it('makes one step-2 call for a marker on the final utterance and yields a one-line chapter', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow,
      transcriptJson: nineUtteranceTranscript(),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'PROCEDURE', start_token: '[T8]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    const calls = callsOf(callStructured);
    expect(calls.filter((c) => c.systemPrompt === STEP_2_SYSTEM_PROMPT)).toHaveLength(1);
    const segments = completedSegments(rpcCalls);
    expect(segments).toHaveLength(2);
    expect(String(segments[0]!.transcript_text).split('\n')).toHaveLength(8);
    expect(segments[1]!.transcript_text).toBe('A: Line 8.');
  });

  it('handles a first marker at [T0] followed immediately by the next marker', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow,
      transcriptJson: nineUtteranceTranscript(),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    const segments = completedSegments(rpcCalls);
    expect(segments[0]!.transcript_text).toBe('A: Line 0.');
    expect(segments[0]!.start_time_seconds).toBe(0);
    expect(segments[0]!.end_time_seconds).toBe(1);
    expect(String(segments[1]!.transcript_text).split('\n')).toHaveLength(8);
  });

  it('gives step 3 up to three context lines before and after each chapter', async () => {
    const { client } = makeStubClient({
      claimRow,
      transcriptJson: nineUtteranceTranscript(),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'DISCUSSION', start_token: '[T3]' },
          { marker_type: 'VOTE', start_token: '[T6]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    await runSegmentationOnce({ supabase: client, callStructured });

    expect(STEP_3_CONTEXT_BEFORE).toBe(3);
    expect(STEP_3_CONTEXT_AFTER).toBe(3);
    const step3 = callsOf(callStructured)
      .filter((c) => c.systemPrompt === STEP_3_SYSTEM_PROMPT)
      .map((c) => c.userPrompt);
    expect(step3).toHaveLength(3);

    expect(step3[1]).toBe(
      [
        'marker_type: DISCUSSION',
        '',
        'Context before (not part of this chapter):',
        '[T0] A: Line 0.',
        '[T1] A: Line 1.',
        '[T2] A: Line 2.',
        '',
        'Chapter text:',
        '[T3] A: Line 3.',
        '[T4] A: Line 4.',
        '[T5] A: Line 5.',
        '',
        'Context after (not part of this chapter):',
        '[T6] A: Line 6.',
        '[T7] A: Line 7.',
        '[T8] A: Line 8.',
      ].join('\n'),
    );
    expect(step3[0]).not.toContain('Context before');
    expect(step3[0]).toContain('Context after (not part of this chapter):');
    expect(step3[0]!.startsWith('marker_type: AGENDA_ITEM\n\nChapter text:\n[T0]')).toBe(true);
    expect(step3[2]).toContain('Context before (not part of this chapter):');
    expect(step3[2]).not.toContain('Context after');
  });
});

describe('segmentTranscript: executive-session redaction', () => {
  const PRIVATE = 'Quillfeather Marrowby';
  const utterances = [
    'Welcome to the meeting.',
    'I move that we enter into executive session to discuss a personnel matter.',
    'Second.',
    `The board discussed ${PRIVATE} and the confidential complaint.`,
    `More confidential detail about ${PRIVATE}.`,
    'I move that we exit executive session and return to regular session.',
    'Next we turn to the road budget.',
  ].map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text, speaker: 'A' }));

  it('never sends or returns the private text, and reports a closed session', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'PROCEDURE', start_token: '[T1]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T6]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T6]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const result = await segmentTranscript(callStructured, 'meeting-x', utterances, META);

    const prompts = callsOf(callStructured).map((c) => c.userPrompt);
    for (const prompt of prompts) {
      expect(prompt).not.toContain(PRIVATE);
    }
    expect(prompts[0]).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    const speakerMapCalls = callsOf(callStructured).filter(
      (c) => c.systemPrompt === SPEAKER_MAP_SYSTEM_PROMPT,
    );
    expect(speakerMapCalls).toHaveLength(1);
    expect(speakerMapCalls[0]!.userPrompt).not.toContain(PRIVATE);
    expect(speakerMapCalls[0]!.userPrompt).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    const step1 = callsOf(callStructured).filter((c) => c.systemPrompt === STEP_1_SYSTEM_PROMPT);
    expect(step1[0]!.userPrompt).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    for (const segment of result.segments) {
      for (const value of Object.values(segment)) {
        expect(String(value)).not.toContain(PRIVATE);
      }
    }
    expect(result.segments[1]!.transcript_text).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    expect(result.segments[1]!.transcript_excerpt).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    expect(result.executiveSessionUnclosed).toBe(false);
    expect(result.utterances).toHaveLength(utterances.length);
    expect(result.utterances.map((u) => u.text).join('\n')).not.toContain(PRIVATE);

    const logged = log.mock.calls.map((c) => String(c[0]));
    expect(logged).toContain(
      'exec-session-redacted meeting_id=meeting-x utterances=2 unclosed=false',
    );
    expect(logged.join('\n')).not.toContain(PRIVATE);
    log.mockRestore();
  });

  it('keeps the private text out of complete_segmentation via runSegmentationOnce', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-x', transcript_url: 'm/x.json', duration_seconds: 600 },
      transcriptJson: JSON.stringify({ utterances }),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'PROCEDURE', start_token: '[T1]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T6]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    log.mockRestore();

    expect(outcome.kind).toBe('segmented');
    for (const prompt of callsOf(callStructured).map((c) => c.userPrompt)) {
      expect(prompt).not.toContain(PRIVATE);
    }
    const segments = completedSegments(rpcCalls);
    expect(JSON.stringify(segments)).not.toContain(PRIVATE);
    expect(String(segments[1]!.transcript_text)).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
  });
});

// Ten contiguous five-minute utterances: [Tn] runs from n*5 to (n+1)*5 minutes.
const FIVE_MINUTES_MS = 300_000;
function fiveMinuteUtterances(count = 10): Utterance[] {
  return Array.from({ length: count }, (_, i) => ({
    start: i * FIVE_MINUTES_MS,
    end: (i + 1) * FIVE_MINUTES_MS,
    text: `Line ${i}.`,
    speaker: 'A',
  }));
}

const RESPLIT_NOTE = 'This span is currently one chapter of about';

function resplitCalls(callStructured: CallStructured): StructuredCallArgs[] {
  return callsOf(callStructured).filter(
    (c) => c.systemPrompt === STEP_1_SYSTEM_PROMPT && c.userPrompt.startsWith(RESPLIT_NOTE),
  );
}

describe('segmentTranscript: re-split of long chapters', () => {
  it('sets the long-chapter threshold at 30 minutes', () => {
    expect(LONG_CHAPTER_SECONDS).toBe(1800);
  });

  it('makes one step1-resplit call for a 40-minute chapter, holding only its lines', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
          { marker_type: 'PROCEDURE', start_token: '[T9]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValueOnce({ markers: [] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await segmentTranscript(callStructured, 'meeting-r', fiveMinuteUtterances(), META);
    const logged = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(logged).toContain(
      'step1-resplit meeting_id=meeting-r start_token=[T1] minutes=40 returned=0 kept=0',
    );

    const resplits = resplitCalls(callStructured);
    expect(resplits).toHaveLength(1);
    expect(resplits[0]!.userPrompt).toBe(
      [
        'This span is currently one chapter of about 40 minutes, opened by a AGENDA_ITEM marker at [T1]. Mark a DISCUSSION marker at each clear topic shift inside it. Do not return [T1]. If the span is a single uninterrupted presentation, return an empty markers array.',
        '',
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `[T${n}] A: Line ${n}.`),
      ].join('\n'),
    );
    expect(callsOf(callStructured)).toHaveLength(1 + 1 + 1 + 1 + 3);
  });

  it('merges inside markers as DISCUSSION and drops those outside or on the start token', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
          { marker_type: 'PROCEDURE', start_token: '[T9]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'DISCUSSION', start_token: '[T0]' },
          { marker_type: 'DISCUSSION', start_token: '[T1]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T4]' },
          { marker_type: 'DISCUSSION', start_token: '[T6]' },
          { marker_type: 'DISCUSSION', start_token: '[T9]' },
          { marker_type: 'VOTE', start_token: '[T99]' },
        ],
      })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-r',
      fiveMinuteUtterances(),
      META,
    );
    log.mockRestore();

    expect(segments.map((s) => [s.marker_type, s.transcript_text.split('\n').length])).toEqual([
      ['PROCEDURE', 1],
      ['AGENDA_ITEM', 3],
      ['DISCUSSION', 2],
      ['DISCUSSION', 3],
      ['PROCEDURE', 1],
    ]);
    expect(segments[2]!.transcript_text).toBe('A: Line 4.\nA: Line 5.');
    expect(segments[3]!.start_time_seconds).toBe(1800);
    expect(segments[3]!.end_time_seconds).toBe(2700);
    expect(resplitCalls(callStructured)).toHaveLength(1);
    expect(
      callsOf(callStructured).filter((c) => c.systemPrompt === STEP_3_SYSTEM_PROMPT),
    ).toHaveLength(5);
  });

  it('makes no re-split call for a chapter of exactly 30 minutes', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T6]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-r',
      fiveMinuteUtterances(),
      META,
    );

    expect(segments[0]!.end_time_seconds - segments[0]!.start_time_seconds).toBe(1800);
    expect(resplitCalls(callStructured)).toHaveLength(0);
    expect(callsOf(callStructured)).toHaveLength(1 + 1 + 1 + 2);
  });

  it('keeps the step-2 end for a re-split last chapter and calls step 2 once', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T2]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValueOnce({ markers: [{ marker_type: 'DISCUSSION', start_token: '[T5]' }] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-r',
      fiveMinuteUtterances(),
      META,
    );
    log.mockRestore();

    expect(segments.map((s) => s.transcript_text)).toEqual([
      'A: Line 0.\nA: Line 1.',
      'A: Line 2.\nA: Line 3.\nA: Line 4.',
      'A: Line 5.\nA: Line 6.\nA: Line 7.\nA: Line 8.',
    ]);
    expect(segments[2]!.marker_type).toBe('DISCUSSION');
    expect(segments[2]!.end_time_seconds).toBe(2700);
    const calls = callsOf(callStructured);
    expect(calls.filter((c) => c.systemPrompt === STEP_2_SYSTEM_PROMPT)).toHaveLength(1);
    expect(resplitCalls(callStructured)).toHaveLength(1);
    expect(resplitCalls(callStructured)[0]!.userPrompt).toContain('[T8] A: Line 8.');
    expect(resplitCalls(callStructured)[0]!.userPrompt).not.toContain('[T9]');
  });

  it('leaves the segments unchanged when the re-split returns no markers', async () => {
    const markers = {
      markers: [
        { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
        { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
      ],
    };
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce(markers)
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValueOnce({ markers: [] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-r',
      fiveMinuteUtterances(),
      META,
    );
    log.mockRestore();

    expect(resplitCalls(callStructured)).toHaveLength(1);
    expect(segments.map((s) => [s.start_time_seconds, s.end_time_seconds])).toEqual([
      [0, 300],
      [300, 3000],
    ]);
    expect(segments[1]!.transcript_text.split('\n')).toHaveLength(9);
  });
});

function utterancesOf(texts: string[]): Utterance[] {
  return texts.map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text, speaker: 'A' }));
}

const TALLY_THEN_NEXT = 'All in favor? Aye. 4-0-0. Next item is the comp plan.';

describe('shiftVoteResultMarkers', () => {
  const utterances = utterancesOf([
    'Call to order.',
    'I move we approve the paving bid.',
    'Second.',
    TALLY_THEN_NEXT,
    'The comp plan draft is in your packet.',
    'Questions on the plan.',
  ]);

  it.each([
    'all in favor? aye. 4-0-0. Next is the comp plan',
    'motion carries. Moving on to',
    'passed 4 to 1',
    'approved unanimously',
    'the ayes have it',
    'All those in favour say aye',
    'The motion failed.',
    'The vote is 3 to 2.',
    'all in favor of the amendment',
    'all in favor of the motion',
    'All those in favor of the article say aye',
  ])('matches the vote result %j', (text) => {
    expect(VOTE_RESULT_PATTERN.test(text)).toBe(true);
  });

  it.each([
    'each speaker gets 2 to 3 minutes',
    'the fair runs 7 to 9 pm',
    'the meeting on 12-18-2026',
    'the 24-25 budget',
    'Section 3-2',
    "by unanimous consent we'll take item 7",
    'all in favor of the park',
    'all in favorable conditions the work goes faster',
    'Next item is the comp plan.',
  ])('does not match %j', (text) => {
    expect(VOTE_RESULT_PATTERN.test(text)).toBe(false);
  });

  it('only scans the first VOTE_RESULT_SCAN_CHARS characters of the utterance', () => {
    expect(VOTE_RESULT_SCAN_CHARS).toBe(300);
    const late = utterancesOf([
      'I move we approve the paving bid.',
      `${'Next we turn to the comp plan. '.repeat(10)}The motion carries.`,
      'The comp plan draft is in your packet.',
    ]);
    expect(late[1]!.text.indexOf('motion carries')).toBeGreaterThan(VOTE_RESULT_SCAN_CHARS);
    const markers: Step1Marker[] = [
      { marker_type: 'VOTE', start_token: '[T0]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
    ];
    expect(shiftVoteResultMarkers(markers, late)).toEqual(markers);
  });

  it('moves the next marker past a vote result that opens it', () => {
    const markers: Step1Marker[] = [
      { marker_type: 'PROCEDURE', start_token: '[T0]' },
      { marker_type: 'VOTE', start_token: '[T1]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
    ];
    expect(shiftVoteResultMarkers(markers, utterances)).toEqual([
      { marker_type: 'PROCEDURE', start_token: '[T0]' },
      { marker_type: 'VOTE', start_token: '[T1]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T4]' },
    ]);
    // The input is not mutated.
    expect(markers[2]!.start_token).toBe('[T3]');
  });

  it('does not shift when the previous marker is not a VOTE', () => {
    const markers: Step1Marker[] = [
      { marker_type: 'DISCUSSION', start_token: '[T1]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
    ];
    expect(shiftVoteResultMarkers(markers, utterances)).toEqual(markers);
  });

  it('does not shift a VOTE marker that follows a VOTE', () => {
    const markers: Step1Marker[] = [
      { marker_type: 'VOTE', start_token: '[T1]' },
      { marker_type: 'VOTE', start_token: '[T3]' },
    ];
    expect(shiftVoteResultMarkers(markers, utterances)).toEqual(markers);
  });

  it('does not shift into the next marker', () => {
    const markers: Step1Marker[] = [
      { marker_type: 'VOTE', start_token: '[T1]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
      { marker_type: 'DISCUSSION', start_token: '[T4]' },
    ];
    expect(shiftVoteResultMarkers(markers, utterances)).toEqual(markers);
  });

  it('does not shift past the last utterance', () => {
    const short = utterancesOf(['I move we approve.', 'Second.', TALLY_THEN_NEXT]);
    const markers: Step1Marker[] = [
      { marker_type: 'VOTE', start_token: '[T0]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T2]' },
    ];
    expect(shiftVoteResultMarkers(markers, short)).toEqual(markers);
  });

  it('does not shift on a plain utterance', () => {
    const markers: Step1Marker[] = [
      { marker_type: 'VOTE', start_token: '[T1]' },
      { marker_type: 'AGENDA_ITEM', start_token: '[T4]' },
    ];
    expect(shiftVoteResultMarkers(markers, utterances)).toEqual(markers);
  });

  it('keeps the tally in the VOTE chapter end to end', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'VOTE', start_token: '[T1]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T5]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });

    const { segments } = await segmentTranscript(callStructured, 'meeting-v', utterances, META);

    expect(segments[1]!.marker_type).toBe('VOTE');
    expect(segments[1]!.transcript_text).toBe(
      ['A: I move we approve the paving bid.', 'A: Second.', `A: ${TALLY_THEN_NEXT}`].join('\n'),
    );
    expect(segments[2]!.transcript_text.startsWith('A: The comp plan draft')).toBe(true);
    const step2 = callsOf(callStructured).filter((c) => c.systemPrompt === STEP_2_SYSTEM_PROMPT);
    expect(step2).toHaveLength(1);
    expect(step2[0]!.userPrompt).toContain('start_token: [T4]');
  });
});

describe('segmentTranscript: fix round 1', () => {
  function withTexts(texts: Record<number, string>): Utterance[] {
    return fiveMinuteUtterances().map((u, i) => ({ ...u, text: texts[i] ?? u.text }));
  }

  it('does not shift a marker a second time after the re-split merge', async () => {
    const utterances = withTexts({
      2: 'All in favor? Aye. 4-0-0. Next is the comp plan.',
      3: 'Motion carries. Moving on to the plan itself.',
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'VOTE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T2]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValueOnce({ markers: [{ marker_type: 'DISCUSSION', start_token: '[T6]' }] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(callStructured, 'meeting-s', utterances, META);
    log.mockRestore();

    // The first pass moved the item from [T2] to [T3]; the second leaves it there.
    expect(resplitCalls(callStructured)).toHaveLength(1);
    expect(resplitCalls(callStructured)[0]!.userPrompt).toContain('marker at [T3]');
    expect(segments.map((s) => s.transcript_text.split('\n')[0])).toEqual([
      'A: Line 0.',
      'A: Motion carries. Moving on to the plan itself.',
      'A: Line 6.',
    ]);
  });

  it('keeps the chapter and logs when the re-split call throws', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockRejectedValueOnce(new Error('anthropic response truncated at max_tokens=16000'))
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-f',
      fiveMinuteUtterances(),
      META,
    );
    const warned = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();

    expect(warned).toContain(
      'step1-resplit-failed meeting_id=meeting-f start_token=[T1] error=anthropic response truncated at max_tokens=16000',
    );
    expect(segments.map((s) => [s.start_time_seconds, s.end_time_seconds])).toEqual([
      [0, 300],
      [300, 3000],
    ]);
  });

  it('keeps the chapter, and logs no transcript text, when the re-split output fails to parse', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T1]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T9]' })
      .mockResolvedValueOnce({ markers: [{ marker_type: 'Line 4.', start_token: '[T4]' }] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(
      callStructured,
      'meeting-f',
      fiveMinuteUtterances(),
      META,
    );
    const warned = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();

    const failed = warned.filter((w) => w.startsWith('step1-resplit-failed '));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      /^step1-resplit-failed meeting_id=meeting-f start_token=\[T1\] error=/,
    );
    expect(failed[0]).not.toContain('Line 4.');
    expect(segments).toHaveLength(2);
    expect(segments[1]!.transcript_text.split('\n')).toHaveLength(9);
  });

  it('keeps executive-session text out of the re-split prompt', async () => {
    const PRIVATE = 'Quillfeather Marrowby';
    const utterances = [
      'Welcome to the meeting.',
      'I move that we enter into executive session to discuss a personnel matter.',
      'Second.',
      `The board discussed ${PRIVATE} and the confidential complaint.`,
      `More confidential detail about ${PRIVATE}.`,
      'I move that we exit executive session and return to regular session.',
      'Next we turn to the road budget.',
    ].map((text, i) => ({
      start: i * FIVE_MINUTES_MS,
      end: (i + 1) * FIVE_MINUTES_MS,
      text,
      speaker: 'A',
    }));
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({ markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }] })
      .mockResolvedValueOnce({ end_token: '[T6]' })
      .mockResolvedValueOnce({ markers: [] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await segmentTranscript(callStructured, 'meeting-x', utterances, META);
    log.mockRestore();

    const resplits = resplitCalls(callStructured);
    expect(resplits).toHaveLength(1);
    expect(resplits[0]!.userPrompt).not.toContain(PRIVATE);
    expect(resplits[0]!.userPrompt).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
  });

  it('does not shift a re-split marker on the last chapter end past that end', async () => {
    const utterances = withTexts({ 8: 'Motion carries 3-0-0.' });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'VOTE', start_token: '[T2]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T8]' })
      .mockResolvedValueOnce({ markers: [{ marker_type: 'DISCUSSION', start_token: '[T8]' }] })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { segments } = await segmentTranscript(callStructured, 'meeting-e', utterances, META);
    log.mockRestore();

    expect(segments).toHaveLength(3);
    expect(segments[2]!.transcript_text).toBe('A: Motion carries 3-0-0.');
    expect(segments[2]!.start_time_seconds).toBe(2400);
    expect(segments[2]!.end_time_seconds).toBe(2700);
  });
});

describe('segmentTranscript: quality retry gate', () => {
  const ROAD = [
    'Welcome to the meeting.',
    'The road budget is next.',
    'I move we approve the road budget.',
  ].map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text, speaker: 'A' }));
  const ROAD_JSON = JSON.stringify({ utterances: ROAD });

  const DIRTY = {
    title: 'Zebulon Pike road budget',
    description: 'The board took up the road budget.',
  };
  const CLEAN = { title: 'Road budget', description: 'The board took up the road budget.' };

  /** The speaker map, then step 1 and step 2 for one chapter over all three lines, then the given step-3 answers. */
  function oneChapter(...step3: unknown[]): CallStructured {
    const fn = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({ markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T0]' }] })
      .mockResolvedValueOnce({ end_token: '[T2]' });
    for (const answer of step3) {
      if (answer instanceof Error) fn.mockRejectedValueOnce(answer);
      else fn.mockResolvedValueOnce(answer);
    }
    return fn as CallStructured;
  }

  function step3Calls(callStructured: CallStructured): StructuredCallArgs[] {
    return callsOf(callStructured).filter((c) => c.systemPrompt === STEP_3_SYSTEM_PROMPT);
  }

  function captureLogs(): { lines: () => string[]; restore: () => void } {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let captured: string[] = [];
    return {
      lines: () => captured,
      restore: () => {
        captured = [...log.mock.calls, ...warn.mock.calls].map((c) => c.map(String).join(' '));
        log.mockRestore();
        warn.mockRestore();
      },
    };
  }

  it('retries a chapter with an ungrounded name once, naming the problem, and keeps a clean retry', async () => {
    const callStructured = oneChapter(DIRTY, CLEAN);
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    expect(callStructured).toHaveBeenCalledTimes(5);
    const [first, retry] = step3Calls(callStructured);
    expect(retry!.jsonSchema).toBe(first!.jsonSchema);
    expect(retry!.maxTokens).toBe(first!.maxTokens);
    expect(retry!.userPrompt.startsWith(first!.userPrompt)).toBe(true);
    const note = retry!.userPrompt.slice(first!.userPrompt.length);
    expect(note).toBe(
      `\n\nCorrection needed. Your previous title was: "${DIRTY.title}". Your previous description was: "${DIRTY.description}". These problems were found: "Zebulon" in the title does not appear in the transcript\n"Pike" in the title does not appear in the transcript. Rewrite the title and description so every name, number and month appears in the chapter text or context lines; describe anything unclear in general terms; never refer to a person by a single-letter speaker label.`,
    );
    expect(segments[0]!.title).toBe(CLEAN.title);
    expect(segments[0]!.description).toBe(CLEAN.description);
    expect(logs.lines()).toContain(
      'quality-retry meeting_id=meeting-q target=segment:0 flags_before=2 flags_after=0 kept=retry',
    );
  });

  it('keeps the original when the retry is no better, and never retries twice', async () => {
    const noBetter = { title: 'Ezekiel Pike road budget', description: DIRTY.description };
    const callStructured = oneChapter(DIRTY, noBetter);
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    expect(callStructured).toHaveBeenCalledTimes(5);
    expect(segments[0]!.title).toBe(DIRTY.title);
    expect(logs.lines()).toContain(
      'quality-retry meeting_id=meeting-q target=segment:0 flags_before=2 flags_after=2 kept=original',
    );
  });

  it('keeps a retry with fewer flags even when some remain', async () => {
    const better = { title: 'Pike road budget', description: DIRTY.description };
    const callStructured = oneChapter(DIRTY, better);
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    expect(segments[0]!.title).toBe(better.title);
    expect(logs.lines()).toContain(
      'quality-retry meeting_id=meeting-q target=segment:0 flags_before=2 flags_after=1 kept=retry',
    );
  });

  it('keeps the original and completes the meeting when the retry fails validation', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-q', transcript_url: 'm/q.json', duration_seconds: 600 },
      transcriptJson: ROAD_JSON,
    });
    const callStructured = oneChapter(DIRTY, { title: 'x'.repeat(500), description: 'Fine.' });
    const logs = captureLogs();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('segmented');
    expect(callStructured).toHaveBeenCalledTimes(5);
    expect(completedSegments(rpcCalls)[0]!.title).toBe(DIRTY.title);
    expect(
      logs
        .lines()
        .some((l) =>
          l.startsWith(
            'quality-retry meeting_id=meeting-q target=segment:0 flags_before=2 flags_after=failed kept=original',
          ),
        ),
    ).toBe(true);
  });

  it('keeps the original and completes the meeting when the retry call throws', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-q', transcript_url: 'm/q.json', duration_seconds: 600 },
      transcriptJson: ROAD_JSON,
    });
    const callStructured = oneChapter(DIRTY, new Error('upstream timeout'));
    const logs = captureLogs();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('segmented');
    expect(completedSegments(rpcCalls)[0]!.title).toBe(DIRTY.title);
  });

  it('logs a count-only quality-flags line from runSegmentationOnce', async () => {
    const { client } = makeStubClient({
      claimRow: { id: 'meeting-q', transcript_url: 'm/q.json', duration_seconds: 600 },
      transcriptJson: ROAD_JSON,
    });
    // The retry is just as dirty, so the original and its flags are kept.
    const callStructured = oneChapter(DIRTY, DIRTY);
    const logs = captureLogs();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('segmented');
    const lines = logs.lines().filter((l) => l.startsWith('quality-flags'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^quality-flags meeting_id=meeting-q stage=segments high=\d+ warn=\d+ exec_unclosed=(?:true|false)$/,
    );
    expect(lines[0]).toBe(
      'quality-flags meeting_id=meeting-q stage=segments high=2 warn=0 exec_unclosed=false',
    );
    for (const text of [DIRTY.title, DIRTY.description, 'Zebulon', 'Pike', 'road budget']) {
      expect(lines[0]).not.toContain(text);
    }
  });

  it('grounds names in the meeting metadata that runSegmentationOnce loads', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-q', transcript_url: 'm/q.json', duration_seconds: 600 },
      transcriptJson: ROAD_JSON,
    });
    // The town name appears only in the metadata, not in the transcript.
    const titled = { title: `${META.townName} road budget`, description: CLEAN.description };
    const callStructured = oneChapter(titled);

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('segmented');
    expect(callStructured).toHaveBeenCalledTimes(4);
    expect(completedSegments(rpcCalls)[0]!.title).toBe(titled.title);
  });

  it('makes no retry call for a clean chapter', async () => {
    const callStructured = oneChapter(CLEAN);
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    expect(callStructured).toHaveBeenCalledTimes(4);
    expect(segments[0]!.title).toBe(CLEAN.title);
    expect(logs.lines().some((l) => l.startsWith('quality-retry'))).toBe(false);
  });

  it('retries a description that uses a bare speaker label', async () => {
    const bare = { title: 'Road budget', description: 'B said the road budget is ready.' };
    const fixed = { title: 'Road budget', description: 'The board said the road budget is ready.' };
    const callStructured = oneChapter(bare, fixed);
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    expect(callStructured).toHaveBeenCalledTimes(5);
    expect(step3Calls(callStructured)[1]!.userPrompt).toContain(
      'These problems were found: Bare speaker label "B" is not a name.',
    );
    expect(segments[0]!.description).toBe(fixed.description);
  });

  it('logs no title, description or flagged term', async () => {
    const callStructured = oneChapter(DIRTY, CLEAN);
    const logs = captureLogs();

    await segmentTranscript(callStructured, 'meeting-q', ROAD, META);
    logs.restore();

    const logged = logs.lines().join('\n');
    expect(logged).toContain('quality-retry');
    for (const text of [DIRTY.title, DIRTY.description, CLEAN.title, 'Zebulon', 'Pike']) {
      expect(logged).not.toContain(text);
    }
  });

  it('keeps executive-session text out of the retry prompt', async () => {
    const PRIVATE = 'Quillfeather Marrowby';
    const utterances = [
      'Welcome to the meeting.',
      'I move that we enter into executive session to discuss a personnel matter.',
      'Second.',
      `The board discussed ${PRIVATE} and the confidential complaint.`,
      `More confidential detail about ${PRIVATE}.`,
      'I move that we exit executive session and return to regular session.',
      'Next we turn to the road budget.',
    ].map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text, speaker: 'A' }));
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce(NO_SPEAKERS)
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'AGENDA_ITEM', start_token: '[T0]' },
          { marker_type: 'PROCEDURE', start_token: '[T1]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T6]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T6]' })
      .mockResolvedValueOnce({ title: 'Welcome', description: 'The meeting opens.' })
      .mockResolvedValueOnce({ title: 'Executive session', description: 'The board met.' })
      .mockResolvedValueOnce({ title: 'Zebulon road budget', description: 'The road budget.' })
      .mockResolvedValueOnce({ title: 'Road budget', description: 'The road budget.' });
    const logs = captureLogs();

    const { segments } = await segmentTranscript(callStructured, 'meeting-x', utterances, META);
    logs.restore();

    const calls = step3Calls(callStructured);
    expect(calls).toHaveLength(4);
    const retry = calls[3]!;
    expect(retry.userPrompt).toContain('Correction needed.');
    expect(retry.userPrompt).toContain(EXECUTIVE_SESSION_PLACEHOLDER);
    expect(retry.userPrompt).not.toContain(PRIVATE);
    expect(segments[2]!.title).toBe('Road budget');
    expect(logs.lines().join('\n')).not.toContain(PRIVATE);
  });
});

describe('segmentTranscript: speaker map', () => {
  // Invented meeting: B chairs, A is the town manager, C a member.
  const MEETING = [
    ['B', 'I call the meeting to order. Roll call.'],
    ['B', 'Todd?'],
    ['A', 'Here.'],
    ['B', "Next is the town manager's report."],
    ['A', 'The culvert on Mill Road is repaired.'],
    ['C', 'I move we accept the report.'],
  ].map(([speaker, text], i) => ({
    start: i * 1000,
    end: i * 1000 + 900,
    text: text!,
    speaker: speaker!,
  }));
  const PLAIN = buildTTokenInput(MEETING).text;
  const IDENTIFIED = '[T4] A (Town Manager, Todd): The culvert on Mill Road is repaired.';
  const VERIFIED = { A: { role: 'Town Manager', name: 'Todd' } };

  const SPEAKERS = {
    speakers: [
      {
        label: 'A',
        role: 'Town Manager',
        name: 'Todd',
        evidence: [
          { token: '[T1]', quote: 'Todd?' },
          { token: '[T3]', quote: "town manager's report" },
        ],
      },
      // Inferred with no evidence: the verifier drops it.
      { label: 'C', role: 'Treasurer', name: null, evidence: [] },
    ],
  };

  function pipeline(speakerMapAnswer: unknown): CallStructured {
    const fn = vi.fn();
    if (speakerMapAnswer instanceof Error) fn.mockRejectedValueOnce(speakerMapAnswer);
    else fn.mockResolvedValueOnce(speakerMapAnswer);
    return fn
      .mockResolvedValueOnce({
        markers: [
          { marker_type: 'PROCEDURE', start_token: '[T0]' },
          { marker_type: 'AGENDA_ITEM', start_token: '[T3]' },
        ],
      })
      .mockResolvedValueOnce({ end_token: '[T5]' })
      .mockResolvedValue({ title: 'Item', description: 'Discussion.' }) as CallStructured;
  }

  function captureLogs(): { lines: () => string[]; restore: () => void } {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let captured: string[] = [];
    return {
      lines: () => captured,
      restore: () => {
        captured = [...log.mock.calls, ...warn.mock.calls].map((c) => c.map(String).join(' '));
        log.mockRestore();
        warn.mockRestore();
      },
    };
  }

  it('makes one speaker-map call first, over the plain T-lines, and logs counts only', async () => {
    const callStructured = pipeline(SPEAKERS);
    const logs = captureLogs();

    const result = await segmentTranscript(callStructured, 'meeting-s', MEETING, META);
    logs.restore();

    const calls = callsOf(callStructured);
    expect(calls.filter((c) => c.systemPrompt === SPEAKER_MAP_SYSTEM_PROMPT)).toHaveLength(1);
    expect(calls[0]!.systemPrompt).toBe(SPEAKER_MAP_SYSTEM_PROMPT);
    expect(calls[0]!.jsonSchema).toBe(speakerMapJsonSchema);
    expect(calls[0]!.userPrompt).toBe(PLAIN);
    expect(calls[1]!.systemPrompt).toBe(STEP_1_SYSTEM_PROMPT);

    expect(result.speakerMap).toEqual(VERIFIED);
    expect(logs.lines()).toContain(
      'speaker-map meeting_id=meeting-s labels=2 identified=1 dropped=1',
    );
    const logged = logs.lines().join('\n');
    for (const text of ['Todd', 'Town Manager', 'Treasurer']) {
      expect(logged).not.toContain(text);
    }
  });

  it('carries the verified identity into the step-1, step-2 and step-3 prompts', async () => {
    const callStructured = pipeline(SPEAKERS);
    const logs = captureLogs();

    await segmentTranscript(callStructured, 'meeting-s', MEETING, META);
    logs.restore();

    const calls = callsOf(callStructured);
    const step1 = calls.filter((c) => c.systemPrompt === STEP_1_SYSTEM_PROMPT);
    const step2 = calls.filter((c) => c.systemPrompt === STEP_2_SYSTEM_PROMPT);
    const step3 = calls.filter((c) => c.systemPrompt === STEP_3_SYSTEM_PROMPT);
    expect(step1).toHaveLength(1);
    expect(step2).toHaveLength(1);
    expect(step3).toHaveLength(2);
    expect(step1[0]!.userPrompt).toBe(buildTTokenInput(MEETING, VERIFIED).text);
    expect(step1[0]!.userPrompt).toContain(IDENTIFIED);
    expect(step1[0]!.userPrompt).toContain('[T2] A (Town Manager, Todd): Here.');
    expect(step1[0]!.userPrompt).toContain('[T5] C: I move we accept the report.');
    expect(step2[0]!.userPrompt).toContain(IDENTIFIED);
    expect(step3[1]!.userPrompt).toContain(
      `Chapter text:\n[T3] B: Next is the town manager's report.\n${IDENTIFIED}`,
    );
    expect(step3[0]!.userPrompt).toContain('Context after (not part of this chapter):');
    expect(step3[0]!.userPrompt).toContain(IDENTIFIED);
  });

  it('keeps the identity out of transcript_text and the excerpt', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-s', transcript_url: 'm/s.json', duration_seconds: 600 },
      transcriptJson: JSON.stringify({ utterances: MEETING }),
    });
    const callStructured = pipeline(SPEAKERS);
    const logs = captureLogs();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('segmented');
    const segments = completedSegments(rpcCalls);
    expect(segments[1]!.transcript_text).toBe(
      [
        "B: Next is the town manager's report.",
        'A: The culvert on Mill Road is repaired.',
        'C: I move we accept the report.',
      ].join('\n'),
    );
    expect(segments[1]!.transcript_excerpt).toBe(
      [
        "[T3] B: Next is the town manager's report.",
        '[T4] A: The culvert on Mill Road is repaired.',
        '[T5] C: I move we accept the report.',
      ].join('\n'),
    );
    for (const segment of segments) {
      expect(JSON.stringify(segment)).not.toContain('Todd)');
      expect(JSON.stringify(segment)).not.toContain('(Town Manager');
    }
  });

  it('continues with plain prompts and logs a warning when the speaker-map call throws', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: { id: 'meeting-s', transcript_url: 'm/s.json', duration_seconds: 600 },
      transcriptJson: JSON.stringify({ utterances: MEETING }),
    });
    const callStructured = pipeline(new Error('upstream timeout'));
    const logs = captureLogs();

    const outcome = await runSegmentationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('segmented');
    expect(completedSegments(rpcCalls)).toHaveLength(2);
    expect(logs.lines()).toContain(
      'speaker-map-failed meeting_id=meeting-s error=upstream timeout',
    );
    expect(logs.lines().some((l) => l.startsWith('speaker-map meeting_id='))).toBe(false);
    const calls = callsOf(callStructured);
    expect(calls.filter((c) => c.systemPrompt === SPEAKER_MAP_SYSTEM_PROMPT)).toHaveLength(1);
    const step1 = calls.find((c) => c.systemPrompt === STEP_1_SYSTEM_PROMPT)!;
    expect(step1.userPrompt).toBe(PLAIN);
    for (const call of calls) {
      expect(call.userPrompt).not.toContain('(Town Manager');
    }
  });

  it('continues with an empty map, logging no model output, when the answer fails validation', async () => {
    const callStructured = pipeline({
      speakers: [{ label: 'A', name: 'The culvert on Mill Road' }],
    });
    const logs = captureLogs();

    const result = await segmentTranscript(callStructured, 'meeting-s', MEETING, META);
    logs.restore();

    expect(result.speakerMap).toEqual({});
    expect(result.segments).toHaveLength(2);
    const failed = logs.lines().filter((l) => l.startsWith('speaker-map-failed '));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      /^speaker-map-failed meeting_id=meeting-s error=invalid speaker-map output \(/,
    );
    expect(failed[0]).not.toContain('culvert');
    const step1 = callsOf(callStructured).find((c) => c.systemPrompt === STEP_1_SYSTEM_PROMPT)!;
    expect(step1.userPrompt).toBe(PLAIN);
  });
});
