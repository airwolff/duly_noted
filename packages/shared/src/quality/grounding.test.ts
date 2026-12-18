import { describe, expect, it } from 'vitest';
import {
  HIGH_NUMBER_MIN_DIGITS,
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

describe('checkUngroundedTerms tuning (baseline false positives)', () => {
  const run = (text: string, transcript: string[], monthTranscript?: string[]) =>
    checkUngroundedTerms({
      text,
      where: WHERE,
      field: 'description',
      haystack: buildHaystack(transcript, META),
      monthHaystack: monthTranscript ? buildHaystack(monthTranscript, META) : undefined,
    });

  it('reads an abbreviated month before a day as the month (24dd1b5f)', () => {
    const text =
      'statutory notice requirements were met, with posting on Feb 27 and newspaper publications';
    const near = ['The notice was posted on the public bulletin board on February 27th.'];
    expect(run(text, near, near)).toEqual([]);
  });
  it('still checks an abbreviated month against the month window (80f5df24)', () => {
    const text = 'Clarification was made that the Dec. 9 workshop will be broadcast';
    const flags = run(
      text,
      ['Clarification: either December 8th or December 10th, the 9 workshop'],
      ['Clarification: the 9 workshop'],
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]?.detail).toContain('December');
  });
  it('does not expand a capitalized "Jan" that is not followed by a day', () => {
    expect(run('Jan reported the budget', ['the budget in January'])).toHaveLength(1);
  });
  it('reads an abbreviated weekday as the weekday (6796cf74)', () => {
    const text = 'the scope of catering events (Wed–Sat, 11am–9pm through July)';
    expect(run(text, ['meets Wednesday, June 24th', 'events sat from 11 to 9 in July'])).toEqual(
      [],
    );
  });
  it.each([
    ['Mowing, Culverts, Winter Sand', 'mowing, culvert replacement, winter sand'],
    ['Sitting as the Board of Assessors', 'Somebody could sit down there; the assessors'],
    ['Convening as the Board of Assessors', 'that we convene as the board of assessors'],
    ['Seconded by Doug and approved', 'So second. Doug, yes.'],
    ['the Elliotts filed a second abatement', 'Stephanie and Daniel Elliott.'],
    ['protecting the Harringtons farm stand', 'Chris and Karen Harrington'],
    ['Transfers from building reserve', 'we move to a transfer of $7,000'],
    ['Pole permit request', 'for 3 or possibly 4 poles beyond that'],
    ['Cemetery Trustee', 'we have a cemetery trustees position'],
    [
      'Scheduling the board priorities workshop',
      'the committee meeting that is scheduled for tomorrow',
    ],
  ])('matches inflected forms: %s', (text, transcript) => {
    expect(run(text, [transcript])).toEqual([]);
  });
  it('inflection matching keeps invented names flagged', () => {
    const transcript = ['Todd said the bridge in Burgessville is closed', 'the normal order'];
    const flags = run('Burgess reported; Norm moved; Chris seconded', transcript);
    expect(flags.map((f) => f.detail)).toEqual([
      expect.stringContaining('"Burgess"'),
      expect.stringContaining('"Norm"'),
      expect.stringContaining('"Chris"'),
    ]);
  });
  it.each([
    'Following approval of the two licenses (5-0), the board took up Lee Street.',
    'During public comment, a resident spoke.',
    'After accepting the minutes, the board adjourned.',
    'Fixed asset accounting services for FY audit',
    'Selectboard returned from executive session and received brief updates.',
    'Reappointment of member with attendance issues tabled',
    'Appointment of Building Inspector',
    'Scheduling of December workshops',
    'a MaineDOT Clean Ports Planning Project meeting',
    'Headline actions included authorizing the plan.',
    'Outcome of the vote is not reflected in the record.',
    'Final warrant language will come in August.',
    'Entry into executive session',
    'Attendees introduced at the outset included the clerk.',
    'Consultant Max presented the plan.',
    'the ongoing Comprehensive Plan work',
    'Procedural handling of announcements',
    'The meeting adjourned at 5:57 PM.',
    'with 105 in town YTD',
    'Shiloh for VP',
  ])('does not flag generic words: %s', (text) => {
    const transcript = [
      'the December 8th Lee Street Max Shiloh 5 0 57 105 August fixed building inspector clean ports planning project plan',
    ];
    expect(run(text, transcript, transcript)).toEqual([]);
  });
  it('rates a long missing number high (3b7a0e53 rebuilt figure)', () => {
    const flags = run('amended from $739,490 to $740.490', ['from $739.90 to $740.490']);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('high');
    expect(flags[0]?.detail).toContain('"739490"');
  });
  it('keeps a short missing number at warn', () => {
    const flags = run('a fee of $95', ['a fee of ninety-five dollars']);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('warn');
  });
  it('rates a missing number high from HIGH_NUMBER_MIN_DIGITS digits, separators stripped', () => {
    expect(HIGH_NUMBER_MIN_DIGITS).toBe(5);
    const severity = (text: string) => run(text, ['nothing numeric here'])[0]?.severity;
    expect(severity('a credit of $1,739')).toBe('warn');
    expect(severity('a credit of $17.39')).toBe('warn');
    expect(severity('a credit of $12,345')).toBe('high');
    expect(severity('a credit of $173.95')).toBe('warn');
  });
  it('leaves two-digit cents out of the severity count', () => {
    const severity = (text: string) => run(text, ['nothing numeric here'])[0]?.severity;
    expect(severity('a refund of $173.95')).toBe('warn');
    expect(severity('a credit of $9,277.50')).toBe('warn');
    expect(severity('a land value of $248,200')).toBe('high');
    // Not cents: three digits after the point count in full.
    expect(severity('an appropriation of $740.490')).toBe('high');
  });
  it('matches a long number whose digits agree when only the punctuation differs', () => {
    expect(run('increase the appropriation to $740,490', ['to $740.490 to reflect'])).toEqual([]);
  });
  it('still flags a rebuilt figure whose digits differ', () => {
    const flags = run('amended from $739,490', ['from $739.90 to $740.490']);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.severity).toBe('high');
  });
  it('does not conflate short numbers that differ only by punctuation', () => {
    expect(run('a rate of 1.5', ['a rate of 15'])).toHaveLength(1);
    expect(run('a rate of 15', ['a rate of 1.5'])).toHaveLength(1);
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
