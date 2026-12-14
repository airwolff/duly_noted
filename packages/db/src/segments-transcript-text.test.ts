import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit } from './test-sql.js';

// segments.transcript_text feeds the C-weight of search_tsv, falling back to
// transcript_excerpt when null (migration 20261215120000). Needs a local
// Supabase stack (./test-env.ts).

const env = localSupabaseEnv();

const DIMS = 1536;
const stamp = Date.now();
const TOKEN = `fulltexttoken${stamp}`;
const TOKEN2 = `excerptonlytoken${stamp}`;

function vector(values: number[]): string {
  return `[${Array.from({ length: DIMS }, (_, i) => String(values[i] ?? 0)).join(',')}]`;
}

describe.skipIf(env === null)('segments.transcript_text keyword indexing', () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  const publicationId = crypto.randomUUID();
  let fullTextSegmentId: string;
  let excerptSegmentId: string;

  async function search(queryText: string): Promise<string[]> {
    // A query embedding orthogonal to every fixture embedding, so only the
    // keyword arm can match.
    const { data, error } = await anon.rpc('search_segments', {
      query_text: queryText,
      query_embedding: vector([0, 0, 1]),
      match_count: 50,
    });
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => r.segment_id);
  }

  beforeAll(async () => {
    const { url, serviceKey, anonKey } = env!;
    admin = createServiceClient({ supabaseUrl: url, serviceRoleKey: serviceKey });
    anon = createClient<Database>(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const townId = crypto.randomUUID();
    const boardId = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.publications (id, slug, name, public_read)
       values (${lit(publicationId)}, ${lit(`fulltext-${stamp}`)}, 'Full text', true)`,
    );
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name)
       values (${lit(townId)}, ${lit(publicationId)}, 'fulltext-town', 'Full Text Town')`,
    );
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name)
       values (${lit(boardId)}, ${lit(townId)}, 'fulltext-board', 'Full Text Board')`,
    );
    const meeting = await admin
      .from('meetings')
      .insert({
        board_id: boardId,
        youtube_id: `fulltext${stamp}`.slice(0, 32),
        status: 'published',
        title: 'Full text meeting',
      })
      .select('id')
      .single();
    if (meeting.error) throw meeting.error;

    const withText = await admin
      .from('segments')
      .insert({
        meeting_id: meeting.data.id,
        sequence_order: 1,
        marker_type: 'AGENDA_ITEM',
        title: 'Zoning variance request',
        description: 'Fixture segment with full transcript text',
        start_time_seconds: 0,
        end_time_seconds: 60,
        transcript_excerpt: 'The chair opens the item.',
        transcript_text: `The chair opens the item. Later a resident says ${TOKEN} twice.`,
        embedding: vector([1]),
      })
      .select('id')
      .single();
    if (withText.error) throw withText.error;
    fullTextSegmentId = withText.data.id;

    const excerptOnly = await admin
      .from('segments')
      .insert({
        meeting_id: meeting.data.id,
        sequence_order: 2,
        marker_type: 'DISCUSSION',
        title: 'Budget amendment',
        description: 'Fixture segment with an excerpt only',
        start_time_seconds: 60,
        end_time_seconds: 120,
        transcript_excerpt: `The clerk reads ${TOKEN2} aloud.`,
        embedding: vector([1]),
      })
      .select('id')
      .single();
    if (excerptOnly.error) throw excerptOnly.error;
    excerptSegmentId = excerptOnly.data.id;
  });

  afterAll(async () => {
    if (admin) await deletePublications(admin, [publicationId]);
  });

  it('matches a word that appears only in transcript_text', async () => {
    expect(await search(TOKEN)).toEqual([fullTextSegmentId]);
  });

  it('falls back to the excerpt when transcript_text is null', async () => {
    expect(await search(TOKEN2)).toEqual([excerptSegmentId]);
  });

  it('anon can still run search_segments after the column change', async () => {
    const { error } = await anon.rpc('search_segments', {
      query_text: TOKEN,
      query_embedding: vector([0, 0, 1]),
      match_count: 5,
    });
    expect(error).toBeNull();
  });
});
