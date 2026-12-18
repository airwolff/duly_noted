import { describe, expect, it } from 'vitest';
import { EXECUTIVE_SESSION_PLACEHOLDER, redactExecutiveSessions } from './executive-session.js';
import type { Utterance } from './t-tokens.js';

function u(texts: string[]): Utterance[] {
  return texts.map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text, speaker: 'A' }));
}

function redactedIdx(out: Utterance[]): number[] {
  return out.flatMap((x, i) => (x.text === EXECUTIVE_SESSION_PLACEHOLDER ? [i] : []));
}

describe('redactExecutiveSessions', () => {
  it('redacts private lines between a motion to enter and a motion to exit', () => {
    const input = u([
      'I make a motion at 6:18 that we exit regular session, enter executive session for general assistance.',
      'Second.',
      'Discussing the confidential matter.',
      'More discussion of the confidential matter.',
      'I make a motion at 6:25 that we exit executive session and return to regular session.',
    ]);
    const r = redactExecutiveSessions(input);
    expect(redactedIdx(r.utterances)).toEqual([2, 3]);
    expect(r.utterances[0]).toEqual(input[0]);
    expect(r.utterances[1]).toEqual(input[1]);
    expect(r.utterances[4]).toEqual(input[4]);
    expect(r.redactedCount).toBe(2);
    expect(r.unclosed).toBe(false);
    expect(r.utterances[2]).toMatchObject({ start: 2000, end: 2900, speaker: 'A' });
  });

  it('handles second and vote in the same utterance, with fragments', () => {
    const r = redactExecutiveSessions(
      u([
        'Okay, I make a motion at 6:18 that we exit regular session, enter into executive session under MRSA 1, Statute 405. Second. I have a second. And all in favor? Aye.',
        'We',
        'are',
        'Discussing the confidential matter.',
        'Okay, I make a motion at 6:25 that we exit executive session and return to regular session.',
      ]),
    );
    // "We" and "are" do not match the vote regex, so redaction starts at index 1.
    expect(redactedIdx(r.utterances)).toEqual([1, 2, 3]);
    expect(r.unclosed).toBe(false);
  });

  it('keeps the public vote lines and flags an unclosed session', () => {
    const r = redactExecutiveSessions(
      u([
        'I move that the board enter into executive session pursuant to Title 1 MRSA Section 405 to discuss real property.',
        'Second.',
        'All in favor?',
        'Discussing the confidential matter.',
        'Still discussing the confidential matter.',
      ]),
    );
    expect(redactedIdx(r.utterances)).toEqual([3, 4]);
    expect(r.redactedCount).toBe(2);
    expect(r.unclosed).toBe(true);
  });

  it('starts redaction right after the entry when no vote line follows', () => {
    const r = redactExecutiveSessions(
      u([
        'I move that we go into executive session to discuss a personnel matter.',
        'Discussing the confidential matter.',
      ]),
    );
    expect(redactedIdx(r.utterances)).toEqual([1]);
    expect(r.unclosed).toBe(true);
  });

  it('does not trigger on an announcement with the motion cue in another sentence', () => {
    const r = redactExecutiveSessions(
      u([
        "Moved and seconded. Any discussion? Seeing none, all in favor? Okay. At this point, our regular meeting is over and we're going to go into executive session in a while.",
        'Next we thank everyone for coming.',
      ]),
    );
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(false);
  });

  it('does not trigger on a question about an executive session', () => {
    const r = redactExecutiveSessions(
      u(['Anything else before we go into an executive session?', 'No.']),
    );
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(false);
  });

  it('does not redact when the recording opens at an exit', () => {
    const input = u([
      "Okay, we're returning from executive session. Do we have a motion to exit executive session?",
      'So moved.',
    ]);
    const r = redactExecutiveSessions(input);
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(false);
    expect(r.utterances).toEqual(input);
  });

  it('does not trigger on a mention of executive session minutes', () => {
    const r = redactExecutiveSessions(
      u([
        'We have meeting minutes from our last meeting, both executive session and the select board meeting.',
      ]),
    );
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(false);
  });

  it('does not treat "exit regular session" as an exit', () => {
    const r = redactExecutiveSessions(
      u([
        'I move that we enter executive session.',
        'Second.',
        'Discussing the confidential matter.',
        'I move that we exit regular session for the night.',
        'More confidential matter.',
      ]),
    );
    expect(redactedIdx(r.utterances)).toEqual([2, 3, 4]);
    expect(r.unclosed).toBe(true);
  });

  it('redacts two sessions independently', () => {
    const r = redactExecutiveSessions(
      u([
        'Motion to enter executive session.',
        'Second.',
        'Private one.',
        'Motion to exit executive session.',
        'Public business.',
        'I move to go into executive session again.',
        'Second.',
        'Private two.',
        'We are returning to regular session.',
      ]),
    );
    expect(redactedIdx(r.utterances)).toEqual([2, 7]);
    expect(r.redactedCount).toBe(2);
    expect(r.unclosed).toBe(false);
  });

  it('redacts a long line that merely contains the word second', () => {
    const r = redactExecutiveSessions(
      u([
        'I move that we enter executive session.',
        'The second thing about the confidential matter is the amount.',
      ]),
    );
    expect(redactedIdx(r.utterances)).toEqual([1]);
  });

  it('redacts nothing when only a vote line sits between entry and exit', () => {
    const r = redactExecutiveSessions(
      u([
        'I move that we enter executive session.',
        'Second.',
        'Motion to exit executive session.',
      ]),
    );
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(false);
  });

  it('flags unclosed when the entry is the last utterance', () => {
    const r = redactExecutiveSessions(u(['I move that we enter executive session.']));
    expect(r.redactedCount).toBe(0);
    expect(r.unclosed).toBe(true);
  });

  describe('announced or conditional returns are not exits', () => {
    function withTrap(entry: string[], trap: string): Utterance[] {
      return u([
        ...entry,
        'Second.',
        'All in favor?',
        'Aye.',
        'First private line about the confidential matter.',
        trap,
        'Second private line about the confidential matter.',
        'We are back in open session.',
        'Public business resumes.',
      ]);
    }

    it('does not end redaction at "no action will be taken coming out of executive session"', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        'No action will be taken coming out of executive session.',
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
      expect(r.utterances[7]).toEqual(input[7]);
      expect(r.utterances[8]).toEqual(input[8]);
    });

    it('does not end redaction at "we\'ll return to regular session after this"', () => {
      const r = redactExecutiveSessions(
        withTrap(
          ['I move we enter executive session to discuss a property matter.'],
          "Okay, we'll return to regular session after this.",
        ),
      );
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('does not take an entry motion naming the return as the exit', () => {
      const input = u([
        'We need a motion to enter into executive session.',
        'I move we enter into executive session under the statute and return to open session afterward.',
        'Second.',
        'All in favor?',
        'Aye.',
        'First private line about the confidential matter.',
        'Second private line about the confidential matter.',
        'We are back in open session.',
        'Public business resumes.',
      ]);
      const r = redactExecutiveSessions(input);
      // The second motion line is not a vote line, so it is redacted too:
      // fail-safe errs toward redacting more.
      expect(redactedIdx(r.utterances)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(r.unclosed).toBe(false);
      expect(r.utterances[7]).toEqual(input[7]);
    });

    it('treats a future-tense return as no exit, redacting to the end', () => {
      const r = redactExecutiveSessions(
        u([
          'I move we enter executive session.',
          'Second.',
          'Private line.',
          'When we return to open session we will vote.',
          'Another private line.',
        ]),
      );
      expect(redactedIdx(r.utterances)).toEqual([2, 3, 4]);
      expect(r.unclosed).toBe(true);
    });

    it('still closes at a real exit after an earlier sentence with a future word', () => {
      const input = u([
        'I move we enter executive session.',
        'Second.',
        'Private line.',
        'We will take a vote now. We are back in open session.',
        'Public business.',
      ]);
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([2]);
      expect(r.unclosed).toBe(false);
      expect(r.utterances[4]).toEqual(input[4]);
    });

    it('does not end redaction at a negated return', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        'We are not back in open session yet; one more item',
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('does not end redaction at a contracted negation', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        "We can't return to open session until this is done.",
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('does not end redaction at a cue after the exit phrase', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        "Let's return to open session after this vote.",
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('does not end redaction at a question', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        'Do we come out of executive session now? One more item',
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('does not end redaction at reported speech', () => {
      const input = withTrap(
        ['I move we enter executive session for a personnel matter.'],
        'He said back in session earlier, about something else',
      );
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4, 5, 6]);
      expect(r.unclosed).toBe(false);
    });

    it('still closes at an ordinary real exit', () => {
      const input = u([
        'I move we enter executive session to discuss a contract.',
        'Second.',
        'All in favor?',
        'Aye.',
        'Private line about the contract.',
        'Motion to come out of executive session.',
        'Public business.',
      ]);
      const r = redactExecutiveSessions(input);
      expect(redactedIdx(r.utterances)).toEqual([4]);
      expect(r.unclosed).toBe(false);
      expect(r.utterances[5]).toEqual(input[5]);
      expect(r.utterances[6]).toEqual(input[6]);
    });
  });

  it('does not mutate the input', () => {
    const input = u(['Motion to enter executive session.', 'Second.', 'Private.']);
    const copy = structuredClone(input);
    redactExecutiveSessions(input);
    expect(input).toEqual(copy);
  });
});
