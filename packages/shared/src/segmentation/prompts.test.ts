import { describe, expect, it } from 'vitest';
import { STEP_1_SYSTEM_PROMPT, STEP_3_SYSTEM_PROMPT } from './prompts.js';

describe('STEP_1_SYSTEM_PROMPT', () => {
  it.each([
    'A VOTE chapter starts at the motion',
    'never return two markers with the same start token',
    'Adjournment and entering or leaving executive session are always PROCEDURE',
    'mark a DISCUSSION at each clear topic shift',
    'about 20 minutes',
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
  ])('contains the rule %j', (phrase) => {
    expect(STEP_3_SYSTEM_PROMPT).toContain(phrase);
  });

  it('no longer carries the invented-name example', () => {
    expect(STEP_3_SYSTEM_PROMPT).not.toContain('Jane Smith');
  });

  it('keeps the T-token rule', () => {
    expect(STEP_3_SYSTEM_PROMPT).toContain(
      'The chapter text below is bounded by [T{n}] tokens marking its start and end.',
    );
  });
});
