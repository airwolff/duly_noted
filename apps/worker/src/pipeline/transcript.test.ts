import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { assertEnglishTranscript, downloadTranscript } from './transcript.js';

function clientWith(json: string): SupabaseClient<Database> {
  return {
    storage: {
      from: () => ({
        download: () =>
          Promise.resolve({ data: new Blob([json], { type: 'application/json' }), error: null }),
      }),
    },
  } as unknown as SupabaseClient<Database>;
}

describe('downloadTranscript', () => {
  it('parses a stored artifact into utterances', async () => {
    const json = JSON.stringify({
      utterances: [
        { start: 0, end: 1000, text: 'Hello.', speaker: 'A' },
        { start: 1000, end: 2000, text: 'Bye.', speaker: null },
      ],
    });
    const out = await downloadTranscript(clientWith(json), 'm/transcript.json');
    expect(out).toEqual([
      { start: 0, end: 1000, text: 'Hello.', speaker: 'A' },
      { start: 1000, end: 2000, text: 'Bye.', speaker: undefined },
    ]);
  });

  it('throws on an empty utterance list', async () => {
    await expect(
      downloadTranscript(clientWith(JSON.stringify({ utterances: [] })), 'p'),
    ).rejects.toThrow('transcript has no utterances');
  });

  it('throws when storage returns an error', async () => {
    const client = {
      storage: {
        from: () => ({
          download: () => Promise.resolve({ data: null, error: { message: 'nope' } }),
        }),
      },
    } as unknown as SupabaseClient<Database>;
    await expect(downloadTranscript(client, 'p')).rejects.toThrow('storage download failed');
  });
});

describe('assertEnglishTranscript', () => {
  it('throws a clear message for a French transcript', () => {
    expect(() =>
      assertEnglishTranscript({ language_code: 'fr', language_confidence: 0.9951 }),
    ).toThrow(
      'transcript language is fr (confidence 0.9951), expected English; the source audio may be a dubbed track',
    );
  });

  it('passes en, en_us and a missing language_code', () => {
    expect(() => assertEnglishTranscript({ language_code: 'en' })).not.toThrow();
    expect(() => assertEnglishTranscript({ language_code: 'en_us' })).not.toThrow();
    expect(() => assertEnglishTranscript({})).not.toThrow();
  });

  it('reports an unknown confidence when absent', () => {
    expect(() => assertEnglishTranscript({ language_code: 'es' })).toThrow(
      /language is es \(confidence unknown\)/,
    );
  });

  it('downloadTranscript refuses a French artifact', async () => {
    const json = JSON.stringify({
      language_code: 'fr',
      language_confidence: 0.9951,
      utterances: [{ start: 0, end: 1000, text: 'Bonjour.' }],
    });
    await expect(downloadTranscript(clientWith(json), 'p')).rejects.toThrow(/language is fr/);
  });
});
