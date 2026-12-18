import { describe, expect, it } from 'vitest';
import {
  buildHaystack,
  checkBareSpeakerLabels,
  checkUngroundedTerms,
  extractTerms,
} from './grounding.js';
import type { QualityMetadata } from './types.js';

const META: QualityMetadata = {
  townName: 'Springfield',
  boardName: 'Select Board',
  meetingTitle: null,
  meetingDate: null,
};
const WHERE = { segment: 1 };

describe('extractTerms', () => {
  it('extracts capitalized words and normalized numbers', () => {
    const terms = extractTerms(
      "Burgess reported the $556,555 check; Gerwitz-Layton and Linda's dog",
    );
    for (const t of ['Burgess', '556555', 'Gerwitz', 'Layton', 'Linda']) {
      expect(terms).toContain(t);
    }
  });
  it('takes the digits of ordinals', () => {
    expect(extractTerms('the 4th and 21st')).toEqual(expect.arrayContaining(['4', '21']));
  });
});

describe('checkUngroundedTerms', () => {
  it('flags an invented name as high', () => {
    const haystack = buildHaystack(['Todd said the grant was denied'], META);
    const flags = checkUngroundedTerms({
      text: 'Burgess reported the grant was denied',
      where: WHERE,
      field: 'description',
      haystack,
    });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('high');
    expect(flags[0]?.check).toBe('ungrounded-term');
    expect(flags[0]?.detail).toContain('"Burgess"');
  });
  it('accepts grounded names', () => {
    const haystack = buildHaystack(['Thank you, Linda. Gerwitz-Layton spoke.'], META);
    expect(
      checkUngroundedTerms({
        text: "Linda's motion; Gerwitz-Layton",
        where: WHERE,
        field: 'title',
        haystack,
      }),
    ).toEqual([]);
  });
  it('checks months against the month haystack', () => {
    const haystack = buildHaystack(['July is elsewhere', 'next, the November 4th minutes'], META);
    const monthHaystack = buildHaystack(['next, the November 4th minutes'], META);
    const text = 'approve minutes of July 4 special meeting';
    const flags = checkUngroundedTerms({
      text,
      where: WHERE,
      field: 'description',
      haystack,
      monthHaystack,
    });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.detail).toContain('July');
    const ok = buildHaystack(['the July minutes'], META);
    expect(
      checkUngroundedTerms({
        text,
        where: WHERE,
        field: 'description',
        haystack,
        monthHaystack: ok,
      }),
    ).toEqual([]);
  });
  it('treats the meeting date as grounded', () => {
    const meta = { ...META, meetingDate: '2026-11-17' };
    expect(
      checkUngroundedTerms({
        text: 'November 17 meeting',
        where: WHERE,
        field: 'title',
        haystack: buildHaystack([], meta),
      }),
    ).toEqual([]);
  });
  it('ignores stoplist words', () => {
    expect(
      checkUngroundedTerms({
        text: 'Vote: approve consent agenda',
        where: WHERE,
        field: 'title',
        haystack: buildHaystack([], META),
      }),
    ).toEqual([]);
  });
});

describe('checkBareSpeakerLabels', () => {
  it.each([
    'with E confirming the line',
    'B said the bridge',
    'Member A moved to adjourn',
    'with I suggesting a disclaimer',
    'with A confirming the line',
  ])('flags %s', (text) => {
    const flags = checkBareSpeakerLabels(text, WHERE);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.check).toBe('bare-speaker-label');
    expect(flags[0]?.severity).toBe('warn');
  });
  it.each([
    'A resident said',
    'Plan B was chosen',
    'Vote: Article A passed',
    'A proposed ordinance would',
    'Done. A suggested change',
    'A recommended fix',
    'Option C recommended',
    'Phase I proposed',
  ])('does not flag %s', (text) => {
    expect(checkBareSpeakerLabels(text, WHERE)).toEqual([]);
  });
});
