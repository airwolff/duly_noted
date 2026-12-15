import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit } from './test-sql.js';

// B7: tenant isolation across the reader tables (towns, boards, meetings,
// segments) and search_segments, for both reader roles:
//   * authenticated: Slice 5 membership policies
//     (20260510191756_slice_5_reader_ui_rls.sql)
//   * anon: ADR 0024 public_read policies and column-scoped grants
//     (20260808214500_public_read_flag.sql, plus the THS and search grants)
// Closes the deferred Slice 5 coverage: rls.test.ts covers only publications
// and memberships. Needs a local Supabase stack; the CI db-tests job
// provides one (see ./test-env.ts).

const env = localSupabaseEnv();

type Db = SupabaseClient<Database>;

interface Tenant {
  publicationId: string;
  townId: string;
  boardId: string;
  publishedMeetingId: string;
  unpublishedMeetingId: string;
  publishedSegmentId: string;
  unpublishedSegmentId: string;
}

const PASSWORD = 'tenant-isolation-password-1234';
// One word in every fixture segment, so full-text search matches them all and
// only RLS decides which come back.
const stamp = Date.now();
const TOKEN = `zyxquorum${stamp}`;
// Every fixture segment gets the same embedding, so the semantic arm of
// search_segments also ranks all of them and, again, only RLS filters.
const EMBEDDING = `[${Array.from({ length: 1536 }, () => '0.01').join(',')}]`;

describe.skipIf(env === null)('tenant isolation (B7)', () => {
  let admin: Db;
  let anon: Db;
  let memberA: Db;
  let memberAUserId: string;
  // A and B are private (public_read = false); P is public.
  let a: Tenant;
  let b: Tenant;
  let p: Tenant;
  let thsMeetingId: string;

  // Unwraps a query result: throws on an error or on missing data.
  async function check<T>(
    q: PromiseLike<{ data: T; error: { message: string } | null }>,
  ): Promise<Exclude<T, null>> {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    if (data === null) throw new Error('query returned no data');
    return data as Exclude<T, null>;
  }

  async function seedTenant(name: string, publicRead: boolean): Promise<Tenant> {
    // service_role can't insert publications, towns or boards (cloud grants),
    // so those go through the test-only SQL helper. Meetings and segments use
    // the service-role client, as the worker and cron do.
    const pub = { id: crypto.randomUUID() };
    const town = { id: crypto.randomUUID() };
    const board = { id: crypto.randomUUID() };
    await execSql(
      admin,
      `insert into public.publications (id, slug, name, public_read)
       values (${lit(pub.id)}, ${lit(`iso-${name}-${stamp}`)}, ${lit(`Iso ${name}`)}, ${publicRead})`,
    );
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name)
       values (${lit(town.id)}, ${lit(pub.id)}, ${lit(`town-${name}`)}, ${lit(`Town ${name}`)})`,
    );
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name)
       values (${lit(board.id)}, ${lit(town.id)}, ${lit(`board-${name}`)}, ${lit(`Board ${name}`)})`,
    );
    const meeting = async (status: 'published' | 'review') => {
      const youtubeId = `iso${name}${status}${stamp}`.slice(0, 32);
      const row = await check(
        admin
          .from('meetings')
          .insert({ board_id: board.id, youtube_id: youtubeId, status, title: `${name} ${status}` })
          .select('id')
          .single(),
      );
      const segment = await check(
        admin
          .from('segments')
          .insert({
            meeting_id: row.id,
            sequence_order: 1,
            marker_type: 'AGENDA_ITEM',
            title: `${TOKEN} ${name} ${status}`,
            description: `Fixture segment for ${name} ${status}`,
            start_time_seconds: 0,
            end_time_seconds: 60,
            transcript_excerpt: `${TOKEN} excerpt`,
            embedding: EMBEDDING,
          })
          .select('id')
          .single(),
      );
      return { meetingId: row.id, segmentId: segment.id };
    };
    const published = await meeting('published');
    const unpublished = await meeting('review');
    return {
      publicationId: pub.id,
      townId: town.id,
      boardId: board.id,
      publishedMeetingId: published.meetingId,
      unpublishedMeetingId: unpublished.meetingId,
      publishedSegmentId: published.segmentId,
      unpublishedSegmentId: unpublished.segmentId,
    };
  }

  beforeAll(async () => {
    const { url, serviceKey, anonKey } = env!;
    admin = createServiceClient({ supabaseUrl: url, serviceRoleKey: serviceKey });
    const clientOptions = { auth: { autoRefreshToken: false, persistSession: false } };
    anon = createClient<Database>(url, anonKey, clientOptions);

    a = await seedTenant('a', false);
    b = await seedTenant('b', false);
    p = await seedTenant('p', true);

    // A published THS meeting on the public tenant, for the column grants.
    const ths = await check(
      admin
        .from('meetings')
        .insert({
          board_id: p.boardId,
          source: 'ths',
          ths_location_id: 900000 + (stamp % 100000),
          ths_stream_id: 1,
          ths_hls_url:
            'https://cdn.townhallstreams.com/vod/_definst_/mp4:fixture/fixture.mp4/playlist.m3u8',
          status: 'published',
          title: 'p ths published',
        })
        .select('id')
        .single(),
    );
    thsMeetingId = ths.id;

    const email = `iso-member-a-${stamp}@example.test`;
    const created = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
    });
    if (created.error) throw created.error;
    memberAUserId = created.data.user!.id;
    await execSql(
      admin,
      `insert into public.memberships (user_id, publication_id, role)
       values (${lit(memberAUserId)}, ${lit(a.publicationId)}, 'reader')`,
    );
    memberA = createClient<Database>(url, anonKey, clientOptions);
    const signedIn = await memberA.auth.signInWithPassword({ email, password: PASSWORD });
    if (signedIn.error) throw signedIn.error;
  });

  afterAll(async () => {
    if (!admin) return;
    if (memberAUserId) await admin.auth.admin.deleteUser(memberAUserId);
    await deletePublications(
      admin,
      [a, b, p].filter((t) => t !== undefined).map((t) => t.publicationId),
    );
  });

  const ids = (rows: { id: string }[] | null) => (rows ?? []).map((r) => r.id).sort();
  const allTenants = () => [a, b, p];

  // A signed-in member of A reads A through its membership and P through
  // public_read (ADR 0027), never B, and never an unpublished meeting.
  describe('authenticated member of publication A', () => {
    it('sees A and the public P among the fixture towns, not B', async () => {
      const rows = await check(
        memberA
          .from('towns')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.townId),
          ),
      );
      expect(ids(rows)).toEqual([a.townId, p.townId].sort());
    });

    it('sees A and the public P among the fixture boards, not B', async () => {
      const rows = await check(
        memberA
          .from('boards')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.boardId),
          ),
      );
      expect(ids(rows)).toEqual([a.boardId, p.boardId].sort());
    });

    it('sees only the published meetings of A and P', async () => {
      const all = [
        ...allTenants().flatMap((t) => [t.publishedMeetingId, t.unpublishedMeetingId]),
        thsMeetingId,
      ];
      const rows = await check(memberA.from('meetings').select('id').in('id', all));
      expect(ids(rows)).toEqual([a.publishedMeetingId, p.publishedMeetingId, thsMeetingId].sort());
    });

    it('sees only the segments of published meetings in A and P', async () => {
      const all = allTenants().flatMap((t) => [t.publishedSegmentId, t.unpublishedSegmentId]);
      const rows = await check(memberA.from('segments').select('id').in('id', all));
      expect(ids(rows)).toEqual([a.publishedSegmentId, p.publishedSegmentId].sort());
    });

    it('search_segments returns only published segments of A and P', async () => {
      const rows = await check(
        memberA.rpc('search_segments', {
          query_text: TOKEN,
          query_embedding: EMBEDDING,
          match_count: 50,
        }),
      );
      const segmentIds = (rows ?? []).map((r) => r.segment_id).sort();
      expect(segmentIds).toEqual([a.publishedSegmentId, p.publishedSegmentId].sort());
    });

    it('sees publications it belongs to plus public ones, not private others', async () => {
      const rows = await check(
        memberA
          .from('publications')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.publicationId),
          ),
      );
      expect(ids(rows)).toEqual([a.publicationId, p.publicationId].sort());
    });

    it('cannot write to reader tables', async () => {
      const insert = await memberA
        .from('towns')
        .insert({ publication_id: a.publicationId, slug: `rogue-${stamp}`, name: 'Rogue' });
      expect(insert.error).not.toBeNull();

      const update = await memberA
        .from('meetings')
        .update({ title: 'rewritten' })
        .eq('id', a.publishedMeetingId)
        .select('id');
      // Either refused outright or matched no rows; the title must not change.
      expect(update.data ?? []).toEqual([]);
      const after = await check(
        admin.from('meetings').select('title').eq('id', a.publishedMeetingId).single(),
      );
      expect(after.title).toBe('a published');
    });

    it('cannot call worker RPCs', async () => {
      const { error } = await memberA.rpc('claim_pending_meeting_v2');
      expect(error).not.toBeNull();
    });
  });

  // Audit 2026-12-11 F10: signed-in users get anon's column scope, on their
  // own publication (A) and on a public one they don't belong to (P).
  describe('authenticated column scope', () => {
    const READER_MEETING_COLUMNS =
      'id, board_id, status, title, meeting_date, summary, duration_seconds, source, youtube_id, ths_hls_url, ths_page_url';

    it('reads the reader columns of meetings in A and P', async () => {
      for (const t of [a, p]) {
        const row = await check(
          memberA
            .from('meetings')
            .select(READER_MEETING_COLUMNS)
            .eq('id', t.publishedMeetingId)
            .single(),
        );
        expect(row.id).toBe(t.publishedMeetingId);
      }
    });

    it('cannot read pipeline-internal meeting columns in A or P', async () => {
      const internal = [
        'audio_url',
        'transcript_url',
        'asr_transcript_id',
        'last_error',
        'failed_at',
        'ths_location_id',
        'ths_stream_id',
      ] as const;
      for (const t of [a, p]) {
        for (const column of internal) {
          const { error } = await memberA
            .from('meetings')
            .select(column)
            .eq('id', t.publishedMeetingId);
          expect(error, `${column} (${t === a ? 'A' : 'P'})`).not.toBeNull();
        }
        const star = await memberA.from('meetings').select('*').eq('id', t.publishedMeetingId);
        expect(star.error).not.toBeNull();
      }
    });

    it("cannot read boards' ingestion settings in A or P", async () => {
      for (const t of [a, p]) {
        const allowed = await check(
          memberA.from('boards').select('id, slug, name').eq('id', t.boardId).single(),
        );
        expect(allowed.id).toBe(t.boardId);
        for (const column of ['youtube_channel_id', 'title_pattern', 'ths_location_id'] as const) {
          const { error } = await memberA.from('boards').select(column).eq('id', t.boardId);
          expect(error, column).not.toBeNull();
        }
      }
    });

    it('reads the reader columns of segments in A and P, but not their full transcript text', async () => {
      for (const t of [a, p]) {
        const row = await check(
          memberA
            .from('segments')
            .select(
              'id, meeting_id, sequence_order, marker_type, title, description, start_time_seconds, end_time_seconds, transcript_excerpt',
            )
            .eq('id', t.publishedSegmentId)
            .single(),
        );
        expect(row.id).toBe(t.publishedSegmentId);

        const full = await memberA
          .from('segments')
          .select('transcript_text')
          .eq('id', t.publishedSegmentId);
        expect(full.error, `transcript_text (${t === a ? 'A' : 'P'})`).not.toBeNull();
        const star = await memberA.from('segments').select('*').eq('id', t.publishedSegmentId);
        expect(star.error).not.toBeNull();
      }
    });

    it('cannot read the scaffold health table (F17)', async () => {
      for (const client of [memberA, anon]) {
        const { error } = await client.from('_scaffold_health').select('id').limit(1);
        expect(error).not.toBeNull();
      }
    });
  });

  describe('anon (logged-out visitor)', () => {
    it('sees only the public publication', async () => {
      const rows = await check(
        anon
          .from('publications')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.publicationId),
          ),
      );
      expect(ids(rows)).toEqual([p.publicationId]);
    });

    it('sees only the public towns and boards', async () => {
      const towns = await check(
        anon
          .from('towns')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.townId),
          ),
      );
      expect(ids(towns)).toEqual([p.townId]);
      const boards = await check(
        anon
          .from('boards')
          .select('id')
          .in(
            'id',
            allTenants().map((t) => t.boardId),
          ),
      );
      expect(ids(boards)).toEqual([p.boardId]);
    });

    it('sees only published meetings of the public publication', async () => {
      const all = [
        ...allTenants().flatMap((t) => [t.publishedMeetingId, t.unpublishedMeetingId]),
        thsMeetingId,
      ];
      const rows = await check(anon.from('meetings').select('id').in('id', all));
      expect(ids(rows)).toEqual([p.publishedMeetingId, thsMeetingId].sort());
    });

    it('sees only segments of public published meetings', async () => {
      const all = allTenants().flatMap((t) => [t.publishedSegmentId, t.unpublishedSegmentId]);
      const rows = await check(anon.from('segments').select('id').in('id', all));
      expect(ids(rows)).toEqual([p.publishedSegmentId]);
    });

    it('search_segments returns only public published segments', async () => {
      const rows = await check(
        anon.rpc('search_segments', {
          query_text: TOKEN,
          query_embedding: EMBEDDING,
          match_count: 50,
        }),
      );
      const segmentIds = (rows ?? []).map((r) => r.segment_id).sort();
      expect(segmentIds).toEqual([p.publishedSegmentId]);
    });

    it('reads the THS playback columns but not the internal THS ids', async () => {
      const allowed = await check(
        anon
          .from('meetings')
          .select('source, ths_hls_url, ths_page_url')
          .eq('id', thsMeetingId)
          .single(),
      );
      expect(allowed.source).toBe('ths');
      expect(allowed.ths_page_url).toContain('townhallstreams.com/stream.php');

      const internal = await anon.from('meetings').select('ths_location_id').eq('id', thsMeetingId);
      expect(internal.error).not.toBeNull();
    });

    it('cannot read pipeline-internal meeting columns', async () => {
      for (const column of ['audio_url', 'asr_transcript_id', 'last_error'] as const) {
        const { error } = await anon.from('meetings').select(column).eq('id', p.publishedMeetingId);
        expect(error, column).not.toBeNull();
      }
      // select('*') names columns anon may not read, so it fails as a whole
      // (apps/web/CLAUDE.md §4).
      const star = await anon.from('meetings').select('*').eq('id', p.publishedMeetingId);
      expect(star.error).not.toBeNull();
    });

    it("cannot read segments' full transcript text", async () => {
      const { error } = await anon
        .from('segments')
        .select('transcript_text')
        .eq('id', p.publishedSegmentId);
      expect(error).not.toBeNull();
    });

    it("cannot read boards' ingestion settings", async () => {
      const { error } = await anon.from('boards').select('youtube_channel_id').eq('id', p.boardId);
      expect(error).not.toBeNull();
    });

    it('sees no memberships', async () => {
      const { data } = await anon.from('memberships').select('user_id');
      expect(data ?? []).toEqual([]);
    });

    it('cannot write to reader tables', async () => {
      const { error } = await anon
        .from('towns')
        .insert({ publication_id: p.publicationId, slug: `anon-${stamp}`, name: 'Anon' });
      expect(error).not.toBeNull();
    });

    it('cannot call worker RPCs', async () => {
      const { error } = await anon.rpc('claim_pending_meeting_v2');
      expect(error).not.toBeNull();
    });
  });
});
