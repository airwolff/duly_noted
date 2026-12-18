import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import {
  SUMMARY_MAX_CHARS,
  SUMMARY_MIN_CHARS,
  type QualityMetadata,
  type SummaryPromptInput,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import { runSummarizationOnce, summarizeSegments } from './summarize.js';

interface UpdateCall {
  patch: Record<string, unknown>;
  filters: { column: string; value: string }[];
}

interface RpcCall {
  fn: string;
  args: unknown;
}

type ClaimRow = {
  id: string;
  board_id: string;
  title: string | null;
  meeting_date: string | null;
  youtube_id: string;
};

type SegmentRow = {
  sequence_order: number;
  marker_type: 'AGENDA_ITEM' | 'PUBLIC_COMMENT' | 'DISCUSSION' | 'VOTE' | 'PROCEDURE';
  title: string;
  description: string;
  transcript_excerpt: string;
  transcript_text: string | null;
};

interface StubOptions {
  claimRow: ClaimRow | null;
  boardLookup?: { name: string; towns: { name: string } } | null;
  boardLookupError?: string;
  segments?: SegmentRow[];
  segmentsError?: string;
  completeError?: string;
  // The row left its claimed status before markFailed ran.
  rowMoved?: boolean;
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
      if (fn === 'claim_summarizing_meeting') {
        return Promise.resolve({
          data: options.claimRow ? [options.claimRow] : [],
          error: null,
        });
      }
      if (fn === 'complete_summarization') {
        if (options.completeError) {
          return Promise.resolve({ data: null, error: { message: options.completeError } });
        }
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: { message: `unexpected rpc: ${fn}` } });
    },
    from(table: string) {
      if (table === 'boards') {
        return {
          select() {
            return {
              eq() {
                return {
                  single() {
                    if (options.boardLookupError) {
                      return Promise.resolve({
                        data: null,
                        error: { message: options.boardLookupError },
                      });
                    }
                    return Promise.resolve({
                      data: options.boardLookup ?? null,
                      error: null,
                    });
                  },
                };
              },
            };
          },
        };
      }
      if (table === 'segments') {
        return {
          select() {
            return {
              eq() {
                return {
                  order() {
                    if (options.segmentsError) {
                      return Promise.resolve({
                        data: null,
                        error: { message: options.segmentsError },
                      });
                    }
                    return Promise.resolve({ data: options.segments ?? [], error: null });
                  },
                };
              },
            };
          },
        };
      }
      // meetings — used only by markFailed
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

const validSummary = 'x'.repeat(SUMMARY_MIN_CHARS);

const baseClaim: ClaimRow = {
  id: 'meeting-1',
  board_id: 'board-1',
  title: 'Regular Meeting',
  meeting_date: '2026-04-15',
  youtube_id: 'abc123',
};

const baseBoard = { name: 'Lincolnville Selectboard', towns: { name: 'Lincolnville' } };

const baseSegments: SegmentRow[] = [
  {
    sequence_order: 0,
    marker_type: 'PROCEDURE',
    title: 'Call to order',
    description: 'Chair calls the meeting to order.',
    transcript_excerpt: 'This meeting is called to order.',
    transcript_text: 'A: This meeting is called to order.',
  },
  {
    sequence_order: 1,
    marker_type: 'AGENDA_ITEM',
    title: 'Treasurer report',
    description: 'Monthly financials presented.',
    transcript_excerpt: 'The treasurer presented the report.',
    transcript_text: 'B: The treasurer presented the report. Ostrander gave the figures.',
  },
  {
    sequence_order: 2,
    marker_type: 'VOTE',
    title: 'Vote: accept report',
    description: 'Board accepts the report unanimously.',
    transcript_excerpt: 'All in favor say aye.',
    transcript_text: 'A: All in favor say aye.',
  },
];

describe('runSummarizationOnce', () => {
  it('returns idle when no summarizing row is claimable', async () => {
    const { client } = makeStubClient({ claimRow: null });
    const callStructured: CallStructured = vi.fn();
    const outcome = await runSummarizationOnce({ supabase: client, callStructured });
    expect(outcome).toEqual({ kind: 'idle' });
    expect(callStructured).not.toHaveBeenCalled();
  });

  it('runs the summarization call and writes via complete_summarization on success', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    const callStructured: CallStructured = vi.fn().mockResolvedValueOnce({ summary: validSummary });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('summarized');
    if (outcome.kind === 'summarized') {
      expect(outcome.meetingId).toBe('meeting-1');
    }
    expect(callStructured).toHaveBeenCalledTimes(1);

    const completeCall = rpcCalls.find((c) => c.fn === 'complete_summarization');
    expect(completeCall).toBeDefined();
    const args = completeCall!.args as { p_meeting_id: string; p_summary: string };
    expect(args.p_meeting_id).toBe('meeting-1');
    expect(args.p_summary).toBe(validSummary);
  });

  it('marks failed when the meeting has no segments (no LLM call)', async () => {
    const { client, rpcCalls, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: [],
    });
    const callStructured: CallStructured = vi.fn();

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/no segments/);
    }
    expect(callStructured).not.toHaveBeenCalled();
    expect(rpcCalls.some((c) => c.fn === 'complete_summarization')).toBe(false);
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });

  it('marks failed with enriched message when the LLM output fails Zod length validation', async () => {
    const { client, rpcCalls, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    const tooShort = 'too short';
    // Both attempts violate the bound: the correction retry gets one more shot
    // and the meeting fails only after it too comes back out of range.
    const callStructured: CallStructured = vi.fn().mockResolvedValue({ summary: tooShort });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toBe(
        `summary length ${tooShort.length} out of bounds [${SUMMARY_MIN_CHARS}, ${SUMMARY_MAX_CHARS}]`,
      );
    }
    expect(callStructured).toHaveBeenCalledTimes(2);
    expect(rpcCalls.some((c) => c.fn === 'complete_summarization')).toBe(false);
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
    expect(failPatch!.patch.last_error).toBe(
      `summary length ${tooShort.length} out of bounds [${SUMMARY_MIN_CHARS}, ${SUMMARY_MAX_CHARS}]`,
    );
  });

  it('recovers when the correction retry lands inside the bound', async () => {
    // Reproduces the production failure: three of the first three meetings died
    // at 2075/2268 chars against the cap of the day, after the ASR spend was
    // committed. Sized off the constants so a bound change cannot silently
    // turn this into a test that never exercises the retry.
    const { client, rpcCalls, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    const overLong = 'x'.repeat(SUMMARY_MAX_CHARS + 75);
    const inBounds = 'y'.repeat(SUMMARY_MAX_CHARS - 200);
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: overLong })
      .mockResolvedValueOnce({ summary: inBounds });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('summarized');
    expect(callStructured).toHaveBeenCalledTimes(2);
    const complete = rpcCalls.find((c) => c.fn === 'complete_summarization');
    expect(complete).toBeDefined();
    expect((complete!.args as { p_summary: string }).p_summary).toBe(inBounds);
    expect(updateCalls.some((c) => c.patch.status === 'failed')).toBe(false);
  });

  it('marks failed when the LLM call throws (post-retry exhaustion)', async () => {
    const { client, rpcCalls, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockRejectedValueOnce(new Error('upstream timeout'));

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/upstream timeout/);
    }
    expect(rpcCalls.some((c) => c.fn === 'complete_summarization')).toBe(false);
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });

  it('marks failed when complete_summarization RPC errors', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
      completeError: 'meeting not in summarizing_inflight state',
    });
    const callStructured: CallStructured = vi.fn().mockResolvedValueOnce({ summary: validSummary });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.message).toMatch(/complete_summarization/);
    }
    const failPatch = updateCalls.find((c) => c.patch.status === 'failed');
    expect(failPatch).toBeDefined();
  });
  it('reports lost when the row left summarizing_inflight before the failure write', async () => {
    const { client, updateCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
      completeError: 'meeting not in summarizing_inflight state',
      rowMoved: true,
    });
    const callStructured: CallStructured = vi.fn().mockResolvedValueOnce({ summary: validSummary });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('lost');
    expect(updateCalls[0]!.filters).toContainEqual({
      column: 'status',
      value: 'summarizing_inflight',
    });
  });
});

const PAD = 'x'.repeat(SUMMARY_MIN_CHARS);
const DIRTY_SUMMARY = `Zebulon Pike presented the report. ${PAD}`;
const CLEAN_SUMMARY = `The treasurer presented the report. ${PAD}`;

const META: QualityMetadata = {
  townName: 'Lincolnville',
  boardName: 'Lincolnville Selectboard',
  meetingTitle: 'Regular Meeting',
  meetingDate: '2026-04-15',
};

const INPUT: SummaryPromptInput = {
  boardName: META.boardName,
  townName: META.townName,
  meetingTitle: META.meetingTitle,
  meetingDate: META.meetingDate,
  segments: baseSegments,
};

const GROUNDING = {
  sourceText: baseSegments.map((s) => s.transcript_text).join('\n'),
  metadata: META,
  meetingId: 'meeting-1',
};

function promptsOf(callStructured: CallStructured): string[] {
  return (
    callStructured as unknown as { mock: { calls: [{ userPrompt: string }][] } }
  ).mock.calls.map((c) => c[0].userPrompt);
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

describe('summarizeSegments: quality retry gate', () => {
  it('retries a summary with an ungrounded name once, naming the problem, and keeps a clean retry', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY })
      .mockResolvedValueOnce({ summary: CLEAN_SUMMARY });
    const logs = captureLogs();

    const summary = await summarizeSegments(callStructured, INPUT, 'summary', GROUNDING);
    logs.restore();

    expect(summary).toBe(CLEAN_SUMMARY);
    expect(callStructured).toHaveBeenCalledTimes(2);
    const [first, retry] = promptsOf(callStructured);
    expect(retry!.startsWith(first!)).toBe(true);
    expect(retry!.slice(first!.length)).toBe(
      `\n\nCorrection needed. Your previous summary was: "${DIRTY_SUMMARY}". These problems were found: "Zebulon" in the summary does not appear in the transcript\n"Pike" in the summary does not appear in the transcript. Rewrite the summary so every name, number and month appears in the meeting metadata or segments above; describe anything unclear in general terms; never refer to a person by a single-letter speaker label.`,
    );
    expect(logs.lines()).toContain(
      'quality-retry meeting_id=meeting-1 target=summary flags_before=2 flags_after=0 kept=retry',
    );
  });

  it('keeps the original summary when the retry is no better', async () => {
    const noBetter = `Ezekiel Pike presented the report. ${PAD}`;
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY })
      .mockResolvedValueOnce({ summary: noBetter });
    const logs = captureLogs();

    const summary = await summarizeSegments(callStructured, INPUT, 'summary', GROUNDING);
    logs.restore();

    expect(summary).toBe(DIRTY_SUMMARY);
    expect(callStructured).toHaveBeenCalledTimes(2);
    expect(logs.lines()).toContain(
      'quality-retry meeting_id=meeting-1 target=summary flags_before=2 flags_after=2 kept=original',
    );
  });

  it('keeps the original summary when the retry fails length validation', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY })
      .mockResolvedValueOnce({ summary: 'too short' });
    const logs = captureLogs();

    const summary = await summarizeSegments(callStructured, INPUT, 'summary', GROUNDING);
    logs.restore();

    expect(summary).toBe(DIRTY_SUMMARY);
    expect(callStructured).toHaveBeenCalledTimes(2);
    expect(
      logs
        .lines()
        .some((l) =>
          l.startsWith(
            'quality-retry meeting_id=meeting-1 target=summary flags_before=2 flags_after=failed kept=original',
          ),
        ),
    ).toBe(true);
  });

  it('makes no grounding retry without grounding, or for a clean summary', async () => {
    const ungated: CallStructured = vi.fn().mockResolvedValueOnce({ summary: DIRTY_SUMMARY });
    expect(await summarizeSegments(ungated, INPUT, 'summary')).toBe(DIRTY_SUMMARY);
    expect(ungated).toHaveBeenCalledTimes(1);

    const clean: CallStructured = vi.fn().mockResolvedValueOnce({ summary: CLEAN_SUMMARY });
    expect(await summarizeSegments(clean, INPUT, 'summary', GROUNDING)).toBe(CLEAN_SUMMARY);
    expect(clean).toHaveBeenCalledTimes(1);
  });

  it('runs the grounding retry after the length retry, leaving the length retry as it was', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    const overLongDirty = `Zebulon Pike presented the report. ${'x'.repeat(SUMMARY_MAX_CHARS)}`;
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: overLongDirty })
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY })
      .mockResolvedValueOnce({ summary: CLEAN_SUMMARY });
    const logs = captureLogs();

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('summarized');
    expect(callStructured).toHaveBeenCalledTimes(3);
    const [first, lengthRetry, groundingRetry] = promptsOf(callStructured);
    expect(lengthRetry!.slice(first!.length)).toMatch(/^\n\nYour previous response was rejected: /);
    expect(groundingRetry!.slice(first!.length)).toMatch(/^\n\nCorrection needed\./);
    expect(
      (rpcCalls.find((c) => c.fn === 'complete_summarization')!.args as { p_summary: string })
        .p_summary,
    ).toBe(CLEAN_SUMMARY);
  });

  it("grounds the summary in the segments' transcript_text, not only their excerpts", async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    // "Ostrander" is in a segment's transcript_text, not its excerpt.
    const named = `Ostrander presented the report. ${PAD}`;
    const callStructured: CallStructured = vi.fn().mockResolvedValueOnce({ summary: named });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('summarized');
    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(
      (rpcCalls.find((c) => c.fn === 'complete_summarization')!.args as { p_summary: string })
        .p_summary,
    ).toBe(named);
  });

  it('skips the grounding check when a segment has no transcript_text', async () => {
    const { client, rpcCalls } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments.map((s, i) => (i === 1 ? { ...s, transcript_text: null } : s)),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY });

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });

    expect(outcome.kind).toBe('summarized');
    expect(callStructured).toHaveBeenCalledTimes(1);
    expect(
      (rpcCalls.find((c) => c.fn === 'complete_summarization')!.args as { p_summary: string })
        .p_summary,
    ).toBe(DIRTY_SUMMARY);
  });

  it('logs no summary text or flagged term', async () => {
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY })
      .mockResolvedValueOnce({ summary: CLEAN_SUMMARY });
    const logs = captureLogs();

    await summarizeSegments(callStructured, INPUT, 'summary', GROUNDING);
    logs.restore();

    const logged = logs.lines().join('\n');
    expect(logged).toContain('quality-retry');
    for (const text of ['Zebulon', 'Pike', 'presented the report']) {
      expect(logged).not.toContain(text);
    }
  });
});

describe('runSummarizationOnce: quality-flags log', () => {
  const QUALITY_FLAGS_LINE = /^quality-flags meeting_id=\S+ stage=summary high=\d+ warn=\d+$/;

  it('logs counts only for the final summary flags', async () => {
    const { client } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments,
    });
    // Both attempts are dirty, so the kept summary still has its flags.
    const callStructured: CallStructured = vi.fn().mockResolvedValue({ summary: DIRTY_SUMMARY });
    const logs = captureLogs();

    const outcome = await runSummarizationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(outcome.kind).toBe('summarized');
    const lines = logs.lines().filter((l) => l.startsWith('quality-flags'));
    expect(lines).toEqual(['quality-flags meeting_id=meeting-1 stage=summary high=2 warn=0']);
    expect(lines[0]).toMatch(QUALITY_FLAGS_LINE);
    for (const text of ['Zebulon', 'Pike', 'presented the report', 'transcript']) {
      expect(lines[0]).not.toContain(text);
    }
  });

  it('logs no quality-flags line when grounding is skipped', async () => {
    const { client } = makeStubClient({
      claimRow: baseClaim,
      boardLookup: baseBoard,
      segments: baseSegments.map((s, i) => (i === 1 ? { ...s, transcript_text: null } : s)),
    });
    const callStructured: CallStructured = vi
      .fn()
      .mockResolvedValueOnce({ summary: DIRTY_SUMMARY });
    const logs = captureLogs();

    await runSummarizationOnce({ supabase: client, callStructured });
    logs.restore();

    expect(logs.lines().some((l) => l.startsWith('quality-flags'))).toBe(false);
  });
});
