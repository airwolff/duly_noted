import { describe, expect, it } from 'vitest';
import { buildEmbeddingInput, EMBEDDING_INPUT_MAX_CHARS } from './inputs.js';

describe('buildEmbeddingInput', () => {
  it('concatenates title, description, and transcript excerpt with single spaces', () => {
    expect(
      buildEmbeddingInput({
        title: 'Budget item',
        description: 'Discussion of the budget.',
        transcript_excerpt: 'We discussed the budget today.',
      }),
    ).toBe('Budget item Discussion of the budget. We discussed the budget today.');
  });

  it('trims trailing whitespace on each field', () => {
    expect(
      buildEmbeddingInput({
        title: 'Title  ',
        description: '  Description.\n',
        transcript_excerpt: 'Excerpt.',
      }),
    ).toBe('Title Description. Excerpt.');
  });

  it('throws when the combined input is empty', () => {
    expect(() =>
      buildEmbeddingInput({ title: '', description: '', transcript_excerpt: '' }),
    ).toThrow(/empty/);
  });

  it('uses transcript_text instead of the excerpt when present', () => {
    const input = buildEmbeddingInput({
      title: 'T',
      description: 'D',
      transcript_excerpt: 'the excerpt',
      transcript_text: 'full text',
    });
    expect(input.endsWith('full text')).toBe(true);
    expect(input).not.toContain('the excerpt');
  });

  it('falls back to the excerpt when transcript_text is null', () => {
    expect(
      buildEmbeddingInput({
        title: 'T',
        description: 'D',
        transcript_excerpt: 'the excerpt',
        transcript_text: null,
      }),
    ).toBe('T D the excerpt');
  });

  it('caps the input at EMBEDDING_INPUT_MAX_CHARS', () => {
    const input = buildEmbeddingInput({
      title: 'T',
      description: 'D',
      transcript_excerpt: 'x',
      transcript_text: 'y'.repeat(50_000),
    });
    expect(EMBEDDING_INPUT_MAX_CHARS).toBe(24_000);
    expect(input.length).toBe(24_000);
  });
});
