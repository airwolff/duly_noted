import { describe, expect, it } from 'vitest';
import type { MarkerType } from '../segmentation/taxonomy.js';
import type { Utterance } from '../segmentation/t-tokens.js';
import {
  checkCoverageGaps,
  checkDuplicateStarts,
  checkGenericVoteTitles,
  checkLongSegments,
  checkUncoveredMotions,
} from './structure.js';
import { formatHms } from './time.js';
import type { QualitySegment } from './types.js';

function seg(
  order: number,
  start: number,
  end: number,
  marker: MarkerType = 'AGENDA_ITEM',
  title = 'Budget',
): QualitySegment {
  return {
    sequence_order: order,
    marker_type: marker,
    title,
    description: '',
    start_time_seconds: start,
    end_time_seconds: end,
  };
}

function utt(startSec: number, text: string): Utterance {
  return { start: startSec * 1000, end: startSec * 1000 + 1000, text };
}

describe('formatHms', () => {
  it('formats h:mm:ss', () => {
    expect(formatHms(3725)).toBe('1:02:05');
    expect(formatHms(194)).toBe('0:03:14');
  });
});

describe('checkDuplicateStarts', () => {
  it('flags two segments with the same start', () => {
    const flags = checkDuplicateStarts([seg(0, 194, 300), seg(1, 194, 400)]);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('warn');
    expect(flags[0]?.detail).toContain('0:03:14');
  });
  it('passes distinct starts', () => {
    expect(checkDuplicateStarts([seg(0, 0, 10), seg(1, 10, 20)])).toEqual([]);
  });
});

describe('checkCoverageGaps', () => {
  it('flags a gap of 180s or more', () => {
    const flags = checkCoverageGaps([seg(0, 0, 100), seg(1, 400, 500)]);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('warn');
    expect(flags[0]?.detail).toContain('0:01:40');
    expect(flags[0]?.detail).toContain('0:06:40');
  });
  it('ignores small gaps', () => {
    expect(checkCoverageGaps([seg(0, 0, 100), seg(1, 250, 300)])).toEqual([]);
  });
  it('ignores overlapping or touching segments', () => {
    expect(checkCoverageGaps([seg(0, 0, 500), seg(1, 100, 200), seg(2, 500, 900)])).toEqual([]);
  });
  it('ignores time before the first and after the last segment', () => {
    expect(checkCoverageGaps([seg(0, 1000, 1100)])).toEqual([]);
  });
});

describe('checkLongSegments', () => {
  it('flags segments over 1800s', () => {
    const flags = checkLongSegments([seg(0, 0, 1801)]);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.where).toEqual({ segment: 0 });
  });
  it('passes exactly 1800s', () => {
    expect(checkLongSegments([seg(0, 0, 1800)])).toEqual([]);
  });
});

describe('checkGenericVoteTitles', () => {
  it.each([
    'Vote on prior item',
    'Vote: approve item (unspecified motion)',
    'Vote: motion carried 4-0',
    'Vote on the motion',
    'Vote called with no discussion',
    'Vote: approve prior agenda item',
  ])('flags %s', (title) => {
    expect(checkGenericVoteTitles([seg(0, 0, 10, 'VOTE', title)])).toHaveLength(1);
  });
  it('passes a specific vote title', () => {
    expect(
      checkGenericVoteTitles([seg(0, 0, 10, 'VOTE', "Vote: approve treasurer's warrants")]),
    ).toEqual([]);
  });
  it('only checks VOTE segments', () => {
    expect(checkGenericVoteTitles([seg(0, 0, 10, 'AGENDA_ITEM', 'Vote on prior item')])).toEqual(
      [],
    );
  });
});

describe('checkUncoveredMotions', () => {
  const segs = [seg(0, 0, 100), seg(1, 200, 300)];
  const text = 'I move that the board approve the policy on wages.';
  it('flags a motion in a gap', () => {
    const flags = checkUncoveredMotions([utt(150, text)], segs);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('high');
    expect(flags[0]?.where).toEqual({ meeting: true });
    expect(flags[0]?.detail).toContain('0:02:30');
    expect(flags[0]?.detail).toContain(text.slice(0, 80));
  });
  it('ignores a motion inside a segment', () => {
    expect(checkUncoveredMotions([utt(50, text)], segs)).toEqual([]);
  });
  it('ignores utterances outside the first and last segment', () => {
    expect(checkUncoveredMotions([utt(400, text)], segs)).toEqual([]);
    expect(checkUncoveredMotions([utt(5, text)], [seg(0, 10, 100)])).toEqual([]);
  });
  it.each(['I make a motion to accept', "I'd move approval", 'So moved.', 'I move we adjourn'])(
    'counts %s as a motion',
    (t) => {
      expect(checkUncoveredMotions([utt(150, t)], segs)).toHaveLength(1);
    },
  );
  it('flags a motion whose utterance only starts in the last second of a segment', () => {
    // 17ca2eb0: the vote segment ends at 1:03:43 and the next starts at 1:04:03; this
    // 20-second motion starts at 1:03:42 and falls between them.
    const motion: Utterance = {
      start: 3822_000,
      end: 3841_000,
      text: 'And then further, I move that we ask the Conservation Commission to inquire of the state.',
    };
    const flags = checkUncoveredMotions([motion], [seg(14, 3815, 3823), seg(15, 3843, 3879)]);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.detail).toContain('1:03:42');
  });
  it('does not count "I\'ll move on"', () => {
    expect(checkUncoveredMotions([utt(150, "I'll move on to the next item")], segs)).toEqual([]);
  });
});
