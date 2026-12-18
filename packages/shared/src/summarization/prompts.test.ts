import { describe, expect, it } from 'vitest';
import {
  SUMMARY_MAX_CHARS,
  SUMMARY_MIN_CHARS,
  SUMMARY_TARGET_MAX_WORDS,
  SUMMARY_TARGET_MIN_WORDS,
} from './constants.js';
import {
  buildSummaryUserPrompt,
  SUMMARIZATION_SYSTEM_PROMPT,
  type SummaryPromptSegment,
} from './prompts.js';

const fixtureSegments: SummaryPromptSegment[] = [
  {
    sequence_order: 0,
    marker_type: 'PROCEDURE',
    title: 'Call to order',
    description: 'Chair calls the meeting to order at 7:00 PM.',
    transcript_excerpt: 'Welcome everyone, this meeting is called to order.',
  },
  {
    sequence_order: 1,
    marker_type: 'AGENDA_ITEM',
    title: 'Treasurer report',
    description: 'Treasurer presents the monthly financial report.',
    transcript_excerpt: 'The treasurer presented this month numbers.',
  },
  {
    sequence_order: 2,
    marker_type: 'AGENDA_ITEM',
    title: 'Sidewalk repair bid',
    description: 'Discussion of bids received for sidewalk repairs.',
    transcript_excerpt: 'We received three bids for the sidewalk repair project.',
  },
  {
    sequence_order: 3,
    marker_type: 'VOTE',
    title: 'Vote: accept lowest bid',
    description: 'Board votes to accept the lowest bid.',
    transcript_excerpt: 'All in favor say aye. The motion carries.',
  },
];

describe('SUMMARIZATION_SYSTEM_PROMPT', () => {
  it('includes the verbatim people-grounding directive', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'use only names that appear verbatim in a segment',
    );
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'Do not invent names, titles, or roles for any speaker.',
    );
  });

  it('never corrects a misheard word, and describes a garbled one generically', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'The transcript comes from automatic speech recognition and contains misheard words.',
    );
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'Never replace a word that looks misheard with the word you think was meant',
    );
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('describe it generically');
  });

  it.each([
    'Never add digits to a figure or rebuild a garbled one.',
    'Copy dollar amounts and other figures exactly as they appear',
    'Do not call a figure "as spoken" unless it appears exactly that way',
    'describe the change without the number',
    'Describe a garbled item in general terms rather than leaving it out.',
    'Do not introduce an acronym or an expanded name that the transcript does not contain.',
  ])('contains the rule %j', (phrase) => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(phrase);
  });

  it('asks in words, a unit the model can approximate, not characters', () => {
    // A character target is not an instruction a model can follow: asking for
    // 1200-1800 chars produced 2646. Words track much better.
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      `${SUMMARY_TARGET_MIN_WORDS}–${SUMMARY_TARGET_MAX_WORDS} words`,
    );
    expect(SUMMARIZATION_SYSTEM_PROMPT).not.toContain('characters');
  });

  it('states the target range, not the enforced ceiling', () => {
    // The prompt must aim below the Zod bound. Stating the ceiling is what
    // produced 2075/2268/2315/2352-char summaries against a 2000 cap in
    // production — the model aims at whatever number it is given.
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(String(SUMMARY_TARGET_MIN_WORDS));
    expect(SUMMARIZATION_SYSTEM_PROMPT).not.toContain(String(SUMMARY_MAX_CHARS));
  });

  it('asks for blank-line-separated paragraphs, not one block', () => {
    // The reader splits the stored summary on blank lines; if the prompt stops
    // asking for them every summary renders as a single wall of text again.
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('separated by a blank line');
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('No markdown');
  });

  it('keeps a comfortable margin between the word target and the char ceiling', () => {
    // ~6 chars per word including spaces. The ceiling must clear the top of
    // the target range with room for the overshoot the model reliably adds.
    const targetMaxChars = SUMMARY_TARGET_MAX_WORDS * 6;
    expect(SUMMARY_MAX_CHARS - targetMaxChars).toBeGreaterThanOrEqual(1000);
    expect(SUMMARY_TARGET_MIN_WORDS * 6).toBeGreaterThan(SUMMARY_MIN_CHARS);
  });

  it('replaces the preserve-label rule with a no-bare-speaker-label rule', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).not.toContain('preserve that label unchanged');
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'Never refer to a person by a single-letter speaker label',
    );
  });

  it('keeps conditions and leads with substance', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('Keep the conditions and hedges');
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'not roll calls, minutes approvals or agenda amendments',
    );
  });

  it('credits statements only to stated roles', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain(
      'Credit a statement only to a role stated in the segments or in the "Speakers identified from the transcript" line',
    );
  });

  it('forbids editorializing and inferring outcomes', () => {
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('Do not editorialize');
    expect(SUMMARIZATION_SYSTEM_PROMPT).toContain('Do not infer outcomes');
  });
});

describe('buildSummaryUserPrompt', () => {
  it('renders meeting metadata, agenda list, and segments deterministically', () => {
    const prompt = buildSummaryUserPrompt({
      boardName: 'Lincolnville Selectboard',
      townName: 'Lincolnville',
      meetingTitle: 'Regular Meeting',
      meetingDate: '2026-04-15',
      segments: fixtureSegments,
    });

    expect(prompt).toContain('Board: Lincolnville Selectboard');
    expect(prompt).toContain('Town: Lincolnville');
    expect(prompt).toContain('Title: Regular Meeting');
    expect(prompt).toContain('Date: 2026-04-15');

    expect(prompt).toContain('- Treasurer report');
    expect(prompt).toContain('- Sidewalk repair bid');

    expect(prompt).toContain('[0] PROCEDURE | Call to order');
    expect(prompt).toContain('[1] AGENDA_ITEM | Treasurer report');
    expect(prompt).toContain('[2] AGENDA_ITEM | Sidewalk repair bid');
    expect(prompt).toContain('[3] VOTE | Vote: accept lowest bid');

    const sidewalkIdx = prompt.indexOf('[2] AGENDA_ITEM');
    const voteIdx = prompt.indexOf('[3] VOTE');
    expect(sidewalkIdx).toBeGreaterThan(0);
    expect(voteIdx).toBeGreaterThan(sidewalkIdx);
  });

  it('renders the identified speakers above the segments when given', () => {
    const prompt = buildSummaryUserPrompt({
      boardName: 'Board',
      townName: 'Town',
      meetingTitle: null,
      meetingDate: null,
      segments: fixtureSegments,
      speakers: 'A = Town Manager (Todd); B = Chair',
    });
    const line = 'Speakers identified from the transcript: A = Town Manager (Todd); B = Chair.';
    expect(prompt).toContain(`\n${line}\n`);
    expect(prompt.indexOf(line)).toBeLessThan(prompt.indexOf('Segments (in transcript order):'));
  });

  it('renders no speakers line without speakers', () => {
    for (const speakers of [undefined, '']) {
      const prompt = buildSummaryUserPrompt({
        boardName: 'Board',
        townName: 'Town',
        meetingTitle: null,
        meetingDate: null,
        segments: fixtureSegments,
        ...(speakers === undefined ? {} : { speakers }),
      });
      expect(prompt).not.toContain('Speakers identified');
    }
  });

  it('handles missing meeting title and date', () => {
    const prompt = buildSummaryUserPrompt({
      boardName: 'Board',
      townName: 'Town',
      meetingTitle: null,
      meetingDate: null,
      segments: [],
    });
    expect(prompt).toContain('Title: (untitled)');
    expect(prompt).toContain('Date: (unknown)');
  });

  it('lists every non-PROCEDURE segment as an agenda item', () => {
    const prompt = buildSummaryUserPrompt({
      boardName: 'Board',
      townName: 'Town',
      meetingTitle: null,
      meetingDate: null,
      segments: [
        { ...fixtureSegments[0]!, marker_type: 'AGENDA_ITEM', title: 'Budget' },
        { ...fixtureSegments[0]!, marker_type: 'VOTE', title: 'Vote on budget' },
        { ...fixtureSegments[0]!, marker_type: 'PUBLIC_COMMENT', title: 'Resident on dogs' },
        { ...fixtureSegments[0]!, marker_type: 'PROCEDURE', title: 'Roll call' },
      ],
    });
    expect(prompt).toContain('Agenda items identified (every segment except PROCEDURE):');
    const list = prompt.split('Segments (in transcript order):')[0]!;
    expect(list).toContain('- Budget');
    expect(list).toContain('- Vote on budget');
    expect(list).toContain('- Resident on dogs');
    expect(list).not.toContain('- Roll call');
  });

  it('emits "(none identified)" when only PROCEDURE segments exist', () => {
    const prompt = buildSummaryUserPrompt({
      boardName: 'Board',
      townName: 'Town',
      meetingTitle: null,
      meetingDate: null,
      segments: [
        {
          sequence_order: 0,
          marker_type: 'PROCEDURE',
          title: 'Roll call',
          description: 'Clerk takes attendance.',
          transcript_excerpt: 'Present.',
        },
      ],
    });
    expect(prompt).toContain('(none identified)');
  });
});
