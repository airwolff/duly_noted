import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { claimPendingMeeting } from './claim.js';

const ID = '3b7a0e53-4cc6-4d1c-b8f7-2250ce2cf432';
const BOARD = 'f1e36030-0000-4000-8000-000000000001';
const HLS =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';
const PAGE = 'https://townhallstreams.com/stream.php?location_id=140&id=77324';

function rpcClient(result: { data: unknown; error: { message: string } | null }): {
  client: SupabaseClient<Database>;
  calls: string[];
} {
  const calls: string[] = [];
  const client = {
    rpc(name: string) {
      calls.push(name);
      return Promise.resolve(result);
    },
  } as unknown as SupabaseClient<Database>;
  return { client, calls };
}

const base = { id: ID, board_id: BOARD, title: 'Select Board', duration_seconds: 7981 };

describe('claimPendingMeeting', () => {
  it('claims through the v2 RPC', async () => {
    const { client, calls } = rpcClient({ data: [], error: null });
    await expect(claimPendingMeeting(client)).resolves.toBeNull();
    expect(calls).toEqual(['claim_pending_meeting_v2']);
  });

  it('parses a YouTube row', async () => {
    const row = {
      ...base,
      source: 'youtube',
      youtube_id: 'abc123',
      ths_hls_url: null,
      ths_page_url: null,
    };
    const { client } = rpcClient({ data: [row], error: null });
    const result = await claimPendingMeeting(client);
    expect(result).toEqual({
      kind: 'claimed',
      meeting: { ...base, source: 'youtube', youtube_id: 'abc123' },
    });
  });

  it('parses a THS row', async () => {
    const row = {
      ...base,
      source: 'ths',
      youtube_id: null,
      ths_hls_url: HLS,
      ths_page_url: PAGE,
    };
    const { client } = rpcClient({ data: [row], error: null });
    const result = await claimPendingMeeting(client);
    expect(result).toEqual({
      kind: 'claimed',
      meeting: { ...base, source: 'ths', ths_hls_url: HLS, ths_page_url: PAGE },
    });
  });

  it.each([
    ['a THS row with no playlist URL', { source: 'ths', ths_hls_url: null, ths_page_url: PAGE }],
    [
      'a THS row pointing off the THS CDN',
      {
        source: 'ths',
        ths_hls_url: 'https://5bbb19a5c6aad.streamlock.net/vod/sample.mp4/playlist.m3u8',
        ths_page_url: PAGE,
      },
    ],
    ['a YouTube row with no video id', { source: 'youtube', youtube_id: null }],
    ['an unknown source', { source: 'vimeo', youtube_id: 'abc' }],
  ])('returns %s as malformed, with its id, so the caller can fail it', async (_l, extra) => {
    const { client } = rpcClient({ data: [{ ...base, ...extra }], error: null });
    const result = await claimPendingMeeting(client);
    expect(result).toMatchObject({ kind: 'malformed', meetingId: ID });
  });

  it('throws when the RPC errors', async () => {
    const { client } = rpcClient({ data: null, error: { message: 'permission denied' } });
    await expect(claimPendingMeeting(client)).rejects.toThrow(/permission denied/);
  });
});
