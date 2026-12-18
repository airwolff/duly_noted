import { describe, expect, it } from 'vitest';
import { STEP_1_SYSTEM_PROMPT, STEP_3_SYSTEM_PROMPT } from './prompts.js';

describe('STEP_1_SYSTEM_PROMPT', () => {
  it.each([
    'A VOTE chapter starts at the motion',
    'never return two markers with the same start token',
    'Adjournment and entering or leaving executive session are always PROCEDURE',
    'mark a DISCUSSION at each clear topic shift',
    'about 20 minutes',
    "Each substantive item the chair or a report-giver announces opens a new chapter, even in the middle of a manager's report.",
    'Discussion that continues after the result is announced belongs to a new chapter, not the VOTE chapter.',
  ])('contains the rule %j', (phrase) => {
    expect(STEP_1_SYSTEM_PROMPT).toContain(phrase);
  });

  it('keeps the T-token rules', () => {
    expect(STEP_1_SYSTEM_PROMPT).toContain(
      'NEVER invent a token; reference only tokens that appear in the input.',
    );
    expect(STEP_1_SYSTEM_PROMPT).toContain(
      'the [T{n}] token of the FIRST sentence of that chapter',
    );
  });
});

describe('STEP_3_SYSTEM_PROMPT', () => {
  it.each([
    "Use a person's name only if it appears verbatim in the chapter text or the context lines",
    'Never refer to a person by a single-letter speaker label',
    'Do not infer outcomes',
    'Say "unanimously" or give a vote count only if one is spoken',
    'Do not supply a month or year that is not said',
    'A VOTE title names the motion',
    'context lines are not part of the chapter',
    'The transcript comes from automatic speech recognition and contains misheard words.',
    'Never replace a word that looks misheard with the word you think was meant',
    'describe it generically',
    'Never add digits to a figure or rebuild a garbled one.',
    'Copy dollar amounts and other figures exactly as they appear in the text',
    'Do not call a figure "as spoken" unless it appears exactly that way',
    'describe the change without the number',
    'Describe a garbled item in general terms rather than leaving it out.',
    'Do not introduce an acronym or an expanded name that the transcript does not contain.',
    'If the chapter covers more than one item or topic, the description names each one.',
  ])('contains the rule %j', (phrase) => {
    expect(STEP_3_SYSTEM_PROMPT).toContain(phrase);
  });

  it('has one figures rule, not two', () => {
    expect(STEP_3_SYSTEM_PROMPT.match(/Copy dollar amounts/g)).toHaveLength(1);
    expect(STEP_3_SYSTEM_PROMPT).not.toContain('figures as spoken');
  });

  it('no longer carries the invented-name example', () => {
    expect(STEP_3_SYSTEM_PROMPT).not.toContain('Jane Smith');
  });

  it('keeps the T-token rule', () => {
    expect(STEP_3_SYSTEM_PROMPT).toContain(
      'The chapter text below is bounded by [T{n}] tokens marking its start and end.',
    );
  });

  it('trusts a parenthesised identity and never guesses one', () => {
    expect(STEP_3_SYSTEM_PROMPT).toContain(
      'A role or name in parentheses after a speaker letter has been verified from the transcript.',
    );
    expect(STEP_3_SYSTEM_PROMPT).toContain('[T12] B (Town Manager, Todd): text');
    expect(STEP_3_SYSTEM_PROMPT).toContain(
      'When a speaker letter has no role or name in parentheses, do not guess who the speaker is',
    );
    expect(STEP_3_SYSTEM_PROMPT).toContain(
      "Never credit one speaker's words to another speaker's role.",
    );
  });
});
