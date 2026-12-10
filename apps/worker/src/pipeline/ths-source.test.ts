import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import type { ThsFetch } from '@duly-noted/shared';
import { resolveThsHlsUrl } from './ths-source.js';

// The real Union stream page, from the shared package's THS fixtures.
const UNION_PAGE = readFileSync(
  new URL(
    '../../../../packages/shared/src/ths/__fixtures__/stream-77324-union.html',
    import.meta.url,
  ),
  'utf8',
);
const PAGE_URL = 'https://townhallstreams.com/stream.php?location_id=140&id=77324';
const CURRENT =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';
const STALE =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_0000000_Select_Board.mp4/playlist.m3u8';

function fetchStub(responses: Record<string, number | { status: number; body: string }>) {
  const calls: string[] = [];
  const fetchImpl: ThsFetch = async (url) => {
    calls.push(url);
    const r = responses[url];
    if (r === undefined) throw new Error(`unexpected fetch ${url}`);
    const { status, body } = typeof r === 'number' ? { status: r, body: '' } : r;
    return { status, text: async () => body };
  };
  return { fetchImpl, calls };
}

function updateClient(error: { message: string } | null = null) {
  const updates: { patch: Record<string, unknown>; id: string }[] = [];
  const client = {
    from() {
      return {
        update(patch: Record<string, unknown>) {
          return {
            eq(_col: string, id: string) {
              updates.push({ patch, id });
              return Promise.resolve({ error });
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient<Database>;
  return { client, updates };
}

describe('resolveThsHlsUrl', () => {
  it('returns the stored URL when its master playlist answers 200, without touching the row', async () => {
    const { fetchImpl, calls } = fetchStub({ [CURRENT]: 200 });
    const { client, updates } = updateClient();
    const url = await resolveThsHlsUrl(
      client,
      { id: 'm1', ths_hls_url: CURRENT, ths_page_url: PAGE_URL },
      fetchImpl,
    );
    expect(url).toBe(CURRENT);
    expect(calls).toEqual([CURRENT]);
    expect(updates).toEqual([]);
  });

  it('on 404, re-scrapes the stream page once and stores the new URL when it answers 200', async () => {
    const { fetchImpl, calls } = fetchStub({
      [STALE]: 404,
      [PAGE_URL]: { status: 200, body: UNION_PAGE },
      [CURRENT]: 200,
    });
    const { client, updates } = updateClient();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const url = await resolveThsHlsUrl(
      client,
      { id: 'm1', ths_hls_url: STALE, ths_page_url: PAGE_URL },
      fetchImpl,
    );
    expect(url).toBe(CURRENT);
    expect(calls).toEqual([STALE, PAGE_URL, CURRENT]);
    expect(updates).toEqual([{ patch: { ths_hls_url: CURRENT }, id: 'm1' }]);
  });

  it('fails when the re-scraped page still names the same 404ing URL', async () => {
    const { fetchImpl, calls } = fetchStub({
      [CURRENT]: 404,
      [PAGE_URL]: { status: 200, body: UNION_PAGE },
    });
    const { client, updates } = updateClient();
    await expect(
      resolveThsHlsUrl(
        client,
        { id: 'm1', ths_hls_url: CURRENT, ths_page_url: PAGE_URL },
        fetchImpl,
      ),
    ).rejects.toThrow(/THS stream unavailable \(404\)/);
    expect(calls).toEqual([CURRENT, PAGE_URL]);
    expect(updates).toEqual([]);
  });

  it('fails when the re-scraped URL also 404s, and stores nothing', async () => {
    const { fetchImpl } = fetchStub({
      [STALE]: 404,
      [PAGE_URL]: { status: 200, body: UNION_PAGE },
      [CURRENT]: 404,
    });
    const { client, updates } = updateClient();
    await expect(
      resolveThsHlsUrl(client, { id: 'm1', ths_hls_url: STALE, ths_page_url: PAGE_URL }, fetchImpl),
    ).rejects.toThrow(/re-scraped .* returned 404/);
    expect(updates).toEqual([]);
  });

  it('fails when the stream page itself is gone (expired recording)', async () => {
    const { fetchImpl } = fetchStub({ [STALE]: 404, [PAGE_URL]: 404 });
    const { client } = updateClient();
    await expect(
      resolveThsHlsUrl(client, { id: 'm1', ths_hls_url: STALE, ths_page_url: PAGE_URL }, fetchImpl),
    ).rejects.toThrow(/re-scrape of .* returned 404/);
  });

  it('does not re-scrape on a non-404 error', async () => {
    const { fetchImpl, calls } = fetchStub({ [CURRENT]: 503 });
    const { client } = updateClient();
    await expect(
      resolveThsHlsUrl(
        client,
        { id: 'm1', ths_hls_url: CURRENT, ths_page_url: PAGE_URL },
        fetchImpl,
      ),
    ).rejects.toThrow(/returned 503/);
    expect(calls).toEqual([CURRENT]);
  });
});
