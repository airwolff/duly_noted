export const EMBEDDING_INPUT_MAX_CHARS = 24_000;

export interface EmbeddingInputFields {
  title: string;
  description: string;
  transcript_excerpt: string;
  transcript_text?: string | null;
}

export function buildEmbeddingInput(fields: EmbeddingInputFields): string {
  const parts = [
    fields.title.trim(),
    fields.description.trim(),
    (fields.transcript_text ?? fields.transcript_excerpt).trim(),
  ];
  const joined = parts.join(' ').trim().slice(0, EMBEDDING_INPUT_MAX_CHARS);
  if (joined === '') {
    throw new Error('buildEmbeddingInput: cannot build an empty input');
  }
  return joined;
}
