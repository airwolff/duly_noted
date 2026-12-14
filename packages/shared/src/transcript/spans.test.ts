import { describe, expect, it } from 'vitest';
import { spanText, utteranceLine, utterancesInSpan } from './spans.js';

const utterances = [
  { start: 0, end: 4000, text: 'Welcome.', speaker: 'A' },
  { start: 5000, end: 9000, text: 'Second.', speaker: 'B' },
  { start: 10000, end: 12000, text: 'No speaker.' },
];

describe('utteranceLine', () => {
  it('prefixes the speaker when present and returns bare text otherwise', () => {
    expect(utteranceLine(utterances[0]!)).toBe('A: Welcome.');
    expect(utteranceLine(utterances[2]!)).toBe('No speaker.');
  });
});

describe('utterancesInSpan', () => {
  it('includes an utterance starting exactly at startSec and excludes one starting at endSec', () => {
    const got = utterancesInSpan(utterances, 5, 10);
    expect(got).toEqual([utterances[1]]);
  });
});

describe('spanText', () => {
  it('joins speaker-prefixed lines with newlines', () => {
    expect(spanText(utterances, 0, 10)).toBe('A: Welcome.\nB: Second.');
  });
});
