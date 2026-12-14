import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit } from './test-sql.js';

// search_segments' semantic arm keeps only segments under cosine distance 0.75
// from the query (migration 20261213120000; audit 2026-12-11 F2). The fixture
// segment's embedding is the unit vector e0, and each query embedding is
// cos(t)·e0 + sin(t)·e1, so its distance from the segment is exactly 1 - cos(t).
// Other test fixtures use a uniform vector, about 0.96 from every query here,
// so they never match on meaning. Needs a local Supabase stack (./test-env.ts).

const env = localSupabaseEnv();

const DIMS = 1536;
const stamp = Date.now();
const TOKEN = `cutoffquorum${stamp}`;
const NONSENSE = `zzqxvplm${stamp}`;

function vector(values: number[]): string {
  return `[${Array.from({ length: DIMS }, (_, i) => String(values[i] ?? 0)).join(',')}]`;
}

/** A query embedding at the given cosine distance from e0. */
function atDistance(distance: number): string {
  const cos = 1 - distance;
  return vector([cos, Math.sqrt(1 - cos * cos)]);
}

describe.skipIf(env === null)('search_segments semantic distance cut-off', () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  const publicationId = crypto.randomUUID();
  let segmentId: string;

  async function search(queryText: string, queryEmbedding: string): Promise<string[]> {
    const { data, error } = await anon.rpc('search_segments', {
      query_text: queryText,
      query_embedding: queryEmbedding,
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

    // A public publication, so anon sees the published segment (ADR 0024).
    const townId = crypto.randomUUID();
    const boardId = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.publications (id, slug, name, public_read)
       values (${lit(publicationId)}, ${lit(`cutoff-${stamp}`)}, 'Cutoff', true)`,
    );
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name)
       values (${lit(townId)}, ${lit(publicationId)}, 'cutoff-town', 'Cutoff Town')`,
    );
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name)
       values (${lit(boardId)}, ${lit(townId)}, 'cutoff-board', 'Cutoff Board')`,
    );
    const meeting = await admin
      .from('meetings')
      .insert({
        board_id: boardId,
        youtube_id: `cutoff${stamp}`.slice(0, 32),
        status: 'published',
        title: 'Cutoff meeting',
      })
      .select('id')
      .single();
    if (meeting.error) throw meeting.error;
    const segment = await admin
      .from('segments')
      .insert({
        meeting_id: meeting.data.id,
        sequence_order: 1,
        marker_type: 'AGENDA_ITEM',
        title: `${TOKEN} road paving bid`,
        description: 'Fixture segment for the distance cut-off',
        start_time_seconds: 0,
        end_time_seconds: 60,
        transcript_excerpt: `${TOKEN} excerpt`,
        embedding: vector([1]),
      })
      .select('id')
      .single();
    if (segment.error) throw segment.error;
    segmentId = segment.data.id;
  });

  afterAll(async () => {
    if (admin) await deletePublications(admin, [publicationId]);
  });

  it('returns a segment under the cut-off on meaning alone', async () => {
    expect(await search(NONSENSE, atDistance(0.7))).toEqual([segmentId]);
  });

  it('returns nothing for a query that matches no keyword and is past the cut-off', async () => {
    expect(await search(NONSENSE, atDistance(0.8))).toEqual([]);
  });

  it('still returns a keyword match whose embedding is past the cut-off', async () => {
    expect(await search(TOKEN, atDistance(0.8))).toEqual([segmentId]);
  });
});
