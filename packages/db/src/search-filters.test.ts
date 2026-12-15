import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit } from './test-sql.js';

// search_segments town, board, date and marker-type filters (migration
// 20261215130000). Needs a local Supabase stack (./test-env.ts).

const env = localSupabaseEnv();

const DIMS = 1536;
const stamp = Date.now();
const TOKEN = `filtertoken${stamp}`;

function vector(values: number[]): string {
  return `[${Array.from({ length: DIMS }, (_, i) => String(values[i] ?? 0)).join(',')}]`;
}

// Fixtures sit on a one-hot direction no other DB test file uses. The keyword
// cases query an orthogonal vector (semantic arm empty); the semantic cases
// query this direction with a query_text that matches nothing (keyword arm
// empty). Other files' fixtures are orthogonal to it and drop out under the
// 0.75 cut-off.
const FINANCE_BOARD = 'finance-committee';
const FIXTURE_EMBEDDING = vector([0, 0, 0, 0, 0, 0, 0, 1]);

type SearchFilters = {
  p_town_slug?: string;
  p_board_slug?: string;
  p_date_from?: string;
  p_date_to?: string;
  p_marker_types?: string[];
};

describe.skipIf(env === null)('search_segments filters', () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  const publicationId = crypto.randomUUID();
  const alphaSlug = `alpha-${stamp}`;
  const betaSlug = `beta-${stamp}`;
  const emptySlug = `empty-${stamp}`;
  let betaMeetingId: string;
  const ids: { alphaJan: string; alphaJune: string; alphaFinance: string; betaJune: string } = {
    alphaJan: '',
    alphaJune: '',
    alphaFinance: '',
    betaJune: '',
  };

  const ALL = () => [ids.alphaJan, ids.alphaJune, ids.alphaFinance, ids.betaJune];
  const ALPHA = () => [ids.alphaJan, ids.alphaJune, ids.alphaFinance];

  async function search(
    filters: SearchFilters = {},
    matchCount = 50,
    queryText = TOKEN,
    queryEmbedding = vector([0, 0, 1]),
  ): Promise<string[]> {
    // With the default query embedding (orthogonal to every fixture
    // embedding) only the keyword arm matches, so counts depend on the filters
    // alone. Callers pass FIXTURE_EMBEDDING to exercise the semantic arm.
    const { data, error } = await anon.rpc('search_segments', {
      query_text: queryText,
      query_embedding: queryEmbedding,
      match_count: matchCount,
      ...filters,
    });
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => r.segment_id);
  }

  async function addTown(slug: string): Promise<{ townId: string; boardId: string }> {
    const townId = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name)
       values (${lit(townId)}, ${lit(publicationId)}, ${lit(slug)}, ${lit(slug)})`,
    );
    const boardId = await addBoard(townId, 'select-board', 'Select Board');
    return { townId, boardId };
  }

  async function addBoard(townId: string, slug: string, name: string): Promise<string> {
    const boardId = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name)
       values (${lit(boardId)}, ${lit(townId)}, ${lit(slug)}, ${lit(name)})`,
    );
    return boardId;
  }

  async function addMeeting(boardId: string, youtubeId: string, date: string): Promise<string> {
    const meeting = await admin
      .from('meetings')
      .insert({
        board_id: boardId,
        youtube_id: `${youtubeId}${stamp}`.slice(0, 32),
        status: 'published',
        title: `Meeting ${youtubeId}`,
        meeting_date: date,
      })
      .select('id')
      .single();
    if (meeting.error) throw meeting.error;
    return meeting.data.id;
  }

  async function addSegment(
    meetingId: string,
    sequenceOrder: number,
    markerType: 'VOTE' | 'DISCUSSION',
    title: string,
  ): Promise<string> {
    const segment = await admin
      .from('segments')
      .insert({
        meeting_id: meetingId,
        sequence_order: sequenceOrder,
        marker_type: markerType,
        title,
        description: 'Filter fixture segment',
        start_time_seconds: 0,
        end_time_seconds: 60,
        transcript_excerpt: `The board discusses ${TOKEN} here.`,
        embedding: FIXTURE_EMBEDDING,
      })
      .select('id')
      .single();
    if (segment.error) throw segment.error;
    return segment.data.id;
  }

  beforeAll(async () => {
    const { url, serviceKey, anonKey } = env!;
    admin = createServiceClient({ supabaseUrl: url, serviceRoleKey: serviceKey });
    anon = createClient<Database>(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    await execSql(
      admin,
      `insert into public.publications (id, slug, name, public_read)
       values (${lit(publicationId)}, ${lit(`filters-${stamp}`)}, 'Filters', true)`,
    );
    const { townId: alphaTownId, boardId: alphaBoard } = await addTown(alphaSlug);
    const { boardId: betaBoard } = await addTown(betaSlug);
    // A second board in the same town, so the board filter is discriminated
    // on its own (the town filter alone cannot separate these two).
    const financeBoard = await addBoard(alphaTownId, FINANCE_BOARD, 'Finance Committee');
    await addTown(emptySlug);

    const alphaJanMeeting = await addMeeting(alphaBoard, 'alphajan', '2026-01-10');
    const alphaJuneMeeting = await addMeeting(alphaBoard, 'alphajune', '2026-06-10');
    const alphaFinanceMeeting = await addMeeting(financeBoard, 'alphafin', '2026-03-10');
    betaMeetingId = await addMeeting(betaBoard, 'betajune', '2026-06-10');

    ids.alphaJan = await addSegment(alphaJanMeeting, 1, 'VOTE', 'Alpha January item');
    ids.alphaJune = await addSegment(alphaJuneMeeting, 1, 'DISCUSSION', 'Alpha June item');
    ids.alphaFinance = await addSegment(alphaFinanceMeeting, 1, 'DISCUSSION', 'Alpha finance item');
    ids.betaJune = await addSegment(betaMeetingId, 1, 'VOTE', 'Beta June item');
  });

  afterAll(async () => {
    if (admin) await deletePublications(admin, [publicationId]);
  });

  it('no filters returns all four', async () => {
    expect((await search()).sort()).toEqual(ALL().sort());
  });

  it("p_town_slug 'alpha' returns its three", async () => {
    expect((await search({ p_town_slug: alphaSlug })).sort()).toEqual(ALPHA().sort());
  });

  it('p_board_slug separates two boards in the same town, and the other town', async () => {
    expect((await search({ p_town_slug: alphaSlug, p_board_slug: 'select-board' })).sort()).toEqual(
      [ids.alphaJan, ids.alphaJune].sort(),
    );
    expect(await search({ p_town_slug: alphaSlug, p_board_slug: FINANCE_BOARD })).toEqual([
      ids.alphaFinance,
    ]);
    expect(await search({ p_town_slug: betaSlug, p_board_slug: 'select-board' })).toEqual([
      ids.betaJune,
    ]);
  });

  it("p_date_from '2026-06-10' returns the two June items (inclusive)", async () => {
    expect((await search({ p_date_from: '2026-06-10' })).sort()).toEqual(
      [ids.alphaJune, ids.betaJune].sort(),
    );
  });

  it("p_date_to '2026-01-10' returns one (inclusive)", async () => {
    expect(await search({ p_date_to: '2026-01-10' })).toEqual([ids.alphaJan]);
  });

  it("p_marker_types ['VOTE'] returns two", async () => {
    expect((await search({ p_marker_types: ['VOTE'] })).sort()).toEqual(
      [ids.alphaJan, ids.betaJune].sort(),
    );
  });

  it('a town with no meetings returns zero rows, no error', async () => {
    expect(await search({ p_town_slug: emptySlug })).toEqual([]);
  });

  describe('semantic arm only (query_text matches nothing)', () => {
    const noMatch = 'qqqqnomatchword';
    const query = FIXTURE_EMBEDDING;
    const semantic = (filters: SearchFilters = {}) => search(filters, 50, noMatch, query);

    it('returns all four with no filters, so the arm is live', async () => {
      expect((await semantic()).sort()).toEqual(ALL().sort());
    });

    it('applies the town filter', async () => {
      expect((await semantic({ p_town_slug: alphaSlug })).sort()).toEqual(ALPHA().sort());
    });

    it('applies the board filter, separating two boards in one town', async () => {
      expect(
        (await semantic({ p_town_slug: alphaSlug, p_board_slug: 'select-board' })).sort(),
      ).toEqual([ids.alphaJan, ids.alphaJune].sort());
      expect(await semantic({ p_town_slug: alphaSlug, p_board_slug: FINANCE_BOARD })).toEqual([
        ids.alphaFinance,
      ]);
      expect(await semantic({ p_town_slug: betaSlug, p_board_slug: 'select-board' })).toEqual([
        ids.betaJune,
      ]);
    });

    it('applies the date filters', async () => {
      expect((await semantic({ p_date_from: '2026-06-10' })).sort()).toEqual(
        [ids.alphaJune, ids.betaJune].sort(),
      );
      expect(await semantic({ p_date_to: '2026-01-10' })).toEqual([ids.alphaJan]);
    });

    it('applies the marker-type filter', async () => {
      expect((await semantic({ p_marker_types: ['VOTE'] })).sort()).toEqual(
        [ids.alphaJan, ids.betaJune].sort(),
      );
    });
  });

  it('filters narrow before the cut', async () => {
    // 60 beta segments that outrank the alpha ones on the keyword arm: the
    // token repeats in the title, which ts_rank_cd weights highest. Without
    // filtering first, the per-arm cut (50 * 2 = 100) would still hold them
    // all, so use match_count 10 (cut of 20) to make the cut bite.
    const extraTitle = `${TOKEN} ${TOKEN} ${TOKEN} ${TOKEN} extra`;
    const bulk = await admin.from('segments').insert(
      Array.from({ length: 60 }, (_, i) => ({
        meeting_id: betaMeetingId,
        sequence_order: 100 + i,
        marker_type: 'DISCUSSION' as const,
        title: extraTitle,
        description: 'Filter fixture segment',
        start_time_seconds: 0,
        end_time_seconds: 60,
        transcript_excerpt: `The board discusses ${TOKEN} here.`,
        embedding: FIXTURE_EMBEDDING,
      })),
    );
    if (bulk.error) throw bulk.error;
    const unfiltered = await search({}, 10);
    expect(unfiltered).not.toContain(ids.alphaJan);
    expect(unfiltered).not.toContain(ids.alphaJune);
    expect(unfiltered).not.toContain(ids.alphaFinance);
    expect((await search({ p_town_slug: alphaSlug }, 10)).sort()).toEqual(ALPHA().sort());
    expect((await search({ p_town_slug: alphaSlug }, 50)).sort()).toEqual(ALPHA().sort());
  });

  it('the old 3-argument call still works', async () => {
    const { data, error } = await anon.rpc('search_segments', {
      query_text: TOKEN,
      query_embedding: vector([0, 0, 1]),
      match_count: 5,
    });
    expect(error).toBeNull();
    expect(data).not.toBeNull();
  });
});
