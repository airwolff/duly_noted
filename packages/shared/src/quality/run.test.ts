import { describe, expect, it } from 'vitest';
import type { Utterance } from '../segmentation/t-tokens.js';
import { checkSegments, checkSummary } from './run.js';
import type { QualityMetadata, QualitySegment } from './types.js';

const META: QualityMetadata = {
  townName: 'Springfield',
  boardName: 'Select Board',
  meetingTitle: null,
  meetingDate: null,
};

function utt(sec: number, text: string): Utterance {
  return { start: sec * 1000, end: sec * 1000 + 1000, text };
}

function seg(
  order: number,
  start: number,
  end: number,
  description = 'Todd gave the report',
): QualitySegment {
  return {
    sequence_order: order,
    marker_type: 'AGENDA_ITEM',
    title: 'Call to order',
    description,
    start_time_seconds: start,
    end_time_seconds: end,
  };
}

describe('checkSegments', () => {
  const utterances = [
    utt(0, 'Call to order'),
    utt(10, 'Todd gave the report'),
    utt(100, 'I move to approve the minutes'),
    utt(200, 'More talk'),
  ];
  it('combines structural and grounding checks, high first', () => {
    const segments = [seg(1, 0, 50), seg(2, 0, 60, 'Burgess gave the report'), seg(3, 150, 250)];
    const flags = checkSegments({ utterances, segments, metadata: META });
    expect(flags.map((f) => f.check).sort()).toEqual([
      'duplicate-start',
      'uncovered-motion',
      'ungrounded-term',
    ]);
    expect(flags[0]?.severity).toBe('high');
    expect(flags[1]?.severity).toBe('high');
    expect(flags[2]?.check).toBe('duplicate-start');
  });
  it('flags an unclosed executive session once', () => {
    const flags = checkSegments({
      utterances,
      segments: [seg(1, 0, 250)],
      metadata: META,
      executiveSessionUnclosed: true,
    });
    const exec = flags.filter((f) => f.check === 'executive-session');
    expect(exec).toHaveLength(1);
    // Recordings routinely stop when a board goes into executive session (ruling R6).
    expect(exec[0]?.severity).toBe('warn');
  });
});

describe('checkSummary', () => {
  it('flags ungrounded names and bare labels', () => {
    const flags = checkSummary({
      summary: 'Norm moved the ballot. B said yes.',
      sourceText: 'Someone moved the ballot and then said yes.',
      metadata: META,
    });
    expect(flags.map((f) => f.check).sort()).toEqual(['bare-speaker-label', 'ungrounded-term']);
  });
});

describe('month window', () => {
  const filler = (from: number, n: number): Utterance[] =>
    Array.from({ length: n }, (_, i) => utt(from + i, 'filler words'));
  const base = (extra: Utterance[]): Utterance[] => [utt(0, 'start'), utt(10, 'middle'), ...extra];
  const run = (utterances: Utterance[], segments: QualitySegment[]) =>
    checkSegments({ utterances, segments, metadata: META }).filter(
      (f) => f.check === 'ungrounded-term' && f.detail.includes('July'),
    );

  it('flags a month 4 utterances after the segment', () => {
    const u = base([...filler(100, 3), utt(103, 'in July we met')]);
    expect(run(u, [seg(1, 0, 10, 'July item')])).toHaveLength(1);
  });
  it('accepts a month exactly 3 utterances after the segment', () => {
    const u = base([...filler(100, 2), utt(102, 'in July we met')]);
    expect(run(u, [seg(1, 0, 10, 'July item')])).toEqual([]);
  });
  it('flags a month when the segment contains no utterances', () => {
    const u = [utt(0, 'in July we met'), utt(500, 'later')];
    expect(run(u, [seg(1, 100, 200, 'July item')])).toHaveLength(1);
  });
});

describe('checkSummary months', () => {
  it('does not flag a month anywhere in the source text', () => {
    const flags = checkSummary({
      summary: 'Approved the July minutes.',
      sourceText: 'Long ago, in July, minutes were taken.',
      metadata: META,
    });
    expect(flags.filter((f) => f.check === 'ungrounded-term')).toEqual([]);
  });
});
