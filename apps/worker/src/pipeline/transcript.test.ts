import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { downloadTranscript } from './transcript.js';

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
