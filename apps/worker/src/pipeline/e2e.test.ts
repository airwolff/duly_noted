import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient, type Database } from '@duly-noted/db';
import {
  deletePublications,
  execSql,
  lit,
  localSupabaseEnv,
  querySql,
} from '@duly-noted/db/testing';
import {
  EMBEDDING_DIMENSIONS,
  step1JsonSchema,
  step2JsonSchema,
  step3JsonSchema,
  summaryJsonSchema,
} from '@duly-noted/shared';
import type { CallStructured } from './anthropic.js';
import type { CallEmbedder } from '../embedding/openai.js';
import { extractHlsAudio, extractYouTubeAudio } from './extract.js';
import { runPipelineOnce, type RunDeps, type RunOutcome } from './run.js';

// B7 end-to-end pipeline test: one meeting from `pending` to `published`
// against a local Supabase stack, through the real worker code, the real
// claim/complete RPCs, real Storage and the real RLS-scoped reader queries.
//
// Faked, because CI has no yt-dlp/ffmpeg and must never call a paid vendor:
//   * audio extraction (writes a few bytes instead of running yt-dlp/ffmpeg)
//   * AssemblyAI submit, THS playlist check (fake fetch; any other outbound
//     https request throws, so a missed fake can't reach a real vendor)
//   * Claude (canned answers chosen by the JSON schema each step passes)
//   * OpenAI embeddings (constant vectors)
//   * the asr-webhook Edge Function: it runs on Deno and can't run inside
//     this Node test, so the test performs its two effects (store the
//     transcript, move the row to `segmenting`). The function itself is not
//     covered here.
//
// Needs a local Supabase stack; the CI db-tests job provides one
// (packages/db/src/test-env.ts).

vi.mock('./extract.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./extract.js')>();
  const fakeAudio = Buffer.from('OggS e2e fake audio');
  return {
    ...actual,
    extractYouTubeAudio: vi.fn(async (_youtubeId: string, outPath: string) => {
      await writeFile(outPath, fakeAudio);
    }),
    extractHlsAudio: vi.fn(async (_hlsUrl: string, outPath: string) => {
      await writeFile(outPath, fakeAudio);
    }),
  };
});

const env = localSupabaseEnv();

const BUCKET = 'meeting-artifacts';
const stamp = Date.now();
// A word that appears only in this test's segment, for the search check.
const WORD = `quorumzebra${stamp}`;
const SEGMENT_TITLE = `${WORD} budget vote`;
const SUMMARY =
  'The board reviewed the proposed budget, heard public comment on road ' +
  'maintenance and the transfer station, and voted to send the budget to ' +
  'town meeting. Members asked staff to report back on paving costs before ' +
  'the next regular session.';
const EMBEDDING_LITERAL = `[${Array.from({ length: EMBEDDING_DIMENSIONS }, () => '0.01').join(',')}]`;
const THS_HLS_URL = `https://cdn.townhallstreams.com/vod/_definst_/mp4:e2e/e2e${stamp}.mp4/playlist.m3u8`;
const TRANSCRIPT = {
  utterances: [
    { start: 0, end: 4000, text: 'Call to order.', speaker: 'A' },
    { start: 4000, end: 9000, text: 'Next is the budget for the coming year.', speaker: 'A' },
    { start: 9000, end: 15000, text: 'I move we send it to town meeting.', speaker: 'B' },
    { start: 15000, end: 20000, text: 'All in favor. Motion carries.', speaker: 'A' },
  ],
};
// Pipeline states a worker tick can claim from.
const CLAIMABLE = ['pending', 'segmenting', 'summarizing', 'embedding'];

describe.skipIf(env === null)('pipeline end to end (B7)', () => {
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  let deps: RunDeps;
  const publicationId = crypto.randomUUID();
  const boardId = crypto.randomUUID();
  let parked: { id: string; status: string }[] = [];
  const storagePaths: string[] = [];
  const assemblySubmits: Record<string, unknown>[] = [];
  const thsRequests: string[] = [];

  const realFetch = globalThis.fetch;
  async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.assemblyai.com/v2/transcript') {
      assemblySubmits.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ id: `e2e-transcript-${assemblySubmits.length}`, status: 'queued' });
    }
    if (url.startsWith('https://cdn.townhallstreams.com/')) {
      thsRequests.push(url);
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000\nchunklist.m3u8\n');
    }
    if (url.startsWith('https://')) {
      throw new Error(`e2e: unexpected outbound request to ${url}`);
    }
    return realFetch(input, init);
  }

  const callStructured = vi.fn<CallStructured>(async ({ jsonSchema }) => {
    if (jsonSchema === step1JsonSchema) {
      return { markers: [{ marker_type: 'AGENDA_ITEM', start_token: '[T1]' }] };
    }
    if (jsonSchema === step2JsonSchema) return { end_token: '[T3]' };
    if (jsonSchema === step3JsonSchema) {
      return {
        title: SEGMENT_TITLE,
        description: 'The board discussed the budget and voted to send it on.',
      };
    }
    if (jsonSchema === summaryJsonSchema) return { summary: SUMMARY };
    throw new Error('e2e: structured call with an unexpected schema');
  });

  const embed = vi.fn<CallEmbedder>(async (inputs) =>
    inputs.map(() => Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.01)),
  );

  async function meetingRow(id: string) {
    const { data, error } = await admin
      .from('meetings')
      .select('status, audio_url, asr_transcript_id, transcript_url, summary, last_error')
      .eq('id', id)
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  async function insertMeeting(fields: Database['public']['Tables']['meetings']['Insert']) {
    const { data, error } = await admin.from('meetings').insert(fields).select('id').single();
    if (error) throw new Error(error.message);
    return data.id;
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', fakeFetch);
    const { url, serviceKey, anonKey } = env!;
    admin = createServiceClient({ supabaseUrl: url, serviceRoleKey: serviceKey });
    anon = createClient<Database>(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    deps = {
      supabase: admin,
      supabaseUrl: url,
      asrVendorApiKey: 'e2e-not-a-real-key',
      asrWebhookSecret: 'e2e-webhook-secret',
      callStructured,
      embed,
    };

    // Ticks claim the oldest claimable row in the whole database, and the
    // seed has a pending meeting. Park every other claimable row for the
    // test and put it back afterwards (local stack only).
    parked = await querySql<{ id: string; status: string }>(
      admin,
      `select id, status::text from public.meetings
        where status::text in (${CLAIMABLE.map(lit).join(', ')})`,
    );
    if (parked.length > 0) {
      await execSql(
        admin,
        `update public.meetings set status = 'discovered'
          where id in (${parked.map((r) => lit(r.id)).join(', ')})`,
      );
    }

    // A public publication, so the reader check runs as anon. service_role
    // can't insert these tables (cloud grants), hence the SQL helper.
    const townId = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.publications (id, slug, name, public_read)
       values (${lit(publicationId)}, ${lit(`e2e-${stamp}`)}, 'E2E', true)`,
    );
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name)
       values (${lit(townId)}, ${lit(publicationId)}, 'e2e-town', 'E2E Town')`,
    );
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name)
       values (${lit(boardId)}, ${lit(townId)}, 'e2e-board', 'E2E Select Board')`,
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!admin) return;
    if (storagePaths.length > 0) await admin.storage.from(BUCKET).remove(storagePaths);
    await deletePublications(admin, [publicationId]);
    for (const row of parked) {
      await execSql(
        admin,
        `update public.meetings set status = ${lit(row.status)} where id = ${lit(row.id)}`,
      );
    }
  });

  it('takes a YouTube meeting from pending to published and shows it to readers', async () => {
    const meetingId = await insertMeeting({
      board_id: boardId,
      youtube_id: `e2e${stamp}`.slice(0, 32),
      status: 'pending',
      title: 'E2E Select Board Meeting',
      meeting_date: '2026-12-01',
      duration_seconds: 1200,
    });

    // 1. pending → transcribing: audio extracted (faked), uploaded to real
    //    Storage, submitted to AssemblyAI (faked).
    const submitted = await runPipelineOnce(deps);
    expect(submitted).toEqual({
      kind: 'submitted',
      meetingId,
      transcriptId: 'e2e-transcript-1',
    });
    expect(vi.mocked(extractYouTubeAudio)).toHaveBeenCalledTimes(1);
    const audioPath = `meetings/${meetingId}/audio.opus`;
    storagePaths.push(audioPath);
    let row = await meetingRow(meetingId);
    expect(row).toMatchObject({
      status: 'transcribing',
      audio_url: audioPath,
      asr_transcript_id: 'e2e-transcript-1',
    });
    const audio = await admin.storage.from(BUCKET).download(audioPath);
    expect(audio.error).toBeNull();
    expect(await audio.data?.text()).toBe('OggS e2e fake audio');
    expect(assemblySubmits[0]).toMatchObject({
      webhook_url: `${env!.url}/functions/v1/asr-webhook`,
      webhook_auth_header_name: 'X-DulyNoted-Webhook',
      webhook_auth_header_value: 'e2e-webhook-secret',
    });
    expect(String(assemblySubmits[0]?.audio_url)).toContain(audioPath);

    // 2. transcribing → segmenting: what asr-webhook does on 'completed'.
    const transcriptPath = `meetings/${meetingId}/transcript.json`;
    storagePaths.push(transcriptPath);
    const upload = await admin.storage
      .from(BUCKET)
      .upload(transcriptPath, JSON.stringify(TRANSCRIPT), { contentType: 'application/json' });
    expect(upload.error).toBeNull();
    const advanced = await admin
      .from('meetings')
      .update({ transcript_url: transcriptPath, status: 'segmenting' })
      .eq('id', meetingId)
      .eq('status', 'transcribing')
      .select('id');
    expect(advanced.error).toBeNull();
    expect(advanced.data).toHaveLength(1);

    // 3. segmenting → summarizing → embedding → published, one tick each.
    const outcomes: RunOutcome[] = [];
    for (let i = 0; i < 3; i += 1) outcomes.push(await runPipelineOnce(deps));
    expect(outcomes).toEqual([
      { kind: 'segmented', meetingId, segmentCount: 1 },
      { kind: 'summarized', meetingId },
      { kind: 'embedded', meetingId, segmentCount: 1 },
    ]);
    expect(await runPipelineOnce(deps)).toEqual({ kind: 'idle' });

    row = await meetingRow(meetingId);
    expect(row).toMatchObject({ status: 'published', summary: SUMMARY, last_error: null });
    const stored = await admin
      .from('segments')
      .select('title, start_time_seconds, end_time_seconds, embedding, transcript_text')
      .eq('meeting_id', meetingId);
    expect(stored.error).toBeNull();
    expect(stored.data).toHaveLength(1);
    expect(stored.data?.[0]).toMatchObject({
      title: SEGMENT_TITLE,
      start_time_seconds: 4,
      end_time_seconds: 20,
    });
    expect(stored.data?.[0]?.embedding).not.toBeNull();
    // The new RPC keys round-trip: complete_segmentation stored the full text.
    for (const segment of stored.data ?? []) {
      expect(segment.transcript_text).not.toBeNull();
      expect(segment.transcript_text).toContain('send it to town meeting');
      expect(segment.transcript_text).not.toMatch(/\[T\d+\]/);
    }

    // 4. A logged-out reader sees the meeting and its segment, and search
    //    finds it, through RLS and anon's column grants.
    const page = await anon
      .from('meetings')
      .select('id, title, summary, source, youtube_id, segments(id, title, start_time_seconds)')
      .eq('id', meetingId)
      .single();
    expect(page.error).toBeNull();
    expect(page.data).toMatchObject({ id: meetingId, summary: SUMMARY, source: 'youtube' });
    expect(page.data?.segments).toEqual([
      expect.objectContaining({ title: SEGMENT_TITLE, start_time_seconds: 4 }),
    ]);
    const search = await anon.rpc('search_segments', {
      query_text: WORD,
      query_embedding: EMBEDDING_LITERAL,
      match_count: 5,
    });
    expect(search.error).toBeNull();
    expect(search.data?.map((r) => r.meeting_id)).toContain(meetingId);
  });

  it('extracts a Town Hall Streams meeting from its HLS playlist, not YouTube', async () => {
    vi.mocked(extractYouTubeAudio).mockClear();
    const meetingId = await insertMeeting({
      board_id: boardId,
      source: 'ths',
      ths_location_id: 900000 + (stamp % 100000),
      ths_stream_id: 1,
      ths_hls_url: THS_HLS_URL,
      status: 'pending',
      title: 'E2E THS Meeting',
    });

    const outcome = await runPipelineOnce(deps);
    expect(outcome).toMatchObject({ kind: 'submitted', meetingId });
    storagePaths.push(`meetings/${meetingId}/audio.opus`);
    expect(thsRequests).toContain(THS_HLS_URL);
    expect(vi.mocked(extractHlsAudio)).toHaveBeenCalledWith(THS_HLS_URL, expect.any(String));
    expect(vi.mocked(extractYouTubeAudio)).not.toHaveBeenCalled();
    expect((await meetingRow(meetingId)).status).toBe('transcribing');
  });
});
