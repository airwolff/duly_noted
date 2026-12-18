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
    expect(flags.filter((f) => f.check === 'executive-session')).toHaveLength(1);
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
