import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import type { ThsFetch } from '@duly-noted/shared';
import { assignRowsToBoards, discoverThsLocation, type ThsBoard } from './ths-discover.js';
import { parseThsArchive } from './ths-archive.js';

const cronFixture = (name: string): string =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');
const sharedFixture = (name: string): string =>
  readFileSync(
    new URL(`../../../packages/shared/src/ths/__fixtures__/${name}`, import.meta.url),
    'utf8',
  );

const UNION_ARCHIVE = cronFixture('town-140-union.html');
const THOMASTON_ARCHIVE = cronFixture('town-141-thomaston.html');
const SEARSPORT_ARCHIVE = cronFixture('town-175-searsport.html');
const UNION_STREAM_PAGE = sharedFixture('stream-77324-union.html');
const UNION_MASTER = sharedFixture('master-union-77324.m3u8');
const UNION_CHUNKLIST = sharedFixture('chunklist-union-77324.m3u8');

const ARCHIVE_URL = 'https://townhallstreams.com/town.php?id=140';
const PAGE_77324 = 'https://townhallstreams.com/stream.php?location_id=140&id=77324';
const PAGE_77988 = 'https://townhallstreams.com/stream.php?location_id=140&id=77988';
const MASTER =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';
const CHUNKLIST =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/chunklist_w2068667266.m3u8';

// 17:00 UTC on 2026-12-10 is midday in Maine.
const NOW = new Date('2026-12-10T17:00:00Z');

// The board-seed patterns from the THS plan (tested against every real title).
const UNION_SELECT = '^(?!.*candidate).*(select ?board|board of selectmen)';
const SELECT = '^(?!.*candidate).*select ?board';

const board = (overrides: Partial<ThsBoard> = {}): ThsBoard => ({
  id: 'board-union-select',
  ths_location_id: 140,
  ingest_since_days: 30,
  title_pattern: UNION_SELECT,
  created_at: '2026-12-11T00:00:00+00:00',
  ...overrides,
});

type Reply = number | { status: number; body: string };

function fetchStub(replies: Record<string, Reply>) {
  const calls: string[] = [];
  const fetchImpl: ThsFetch = async (url) => {
    calls.push(url);
    const r = replies[url];
    if (r === undefined) throw new Error(`unexpected fetch ${url}`);
    const { status, body } = typeof r === 'number' ? { status: r, body: '' } : r;
    return { status, text: async () => body };
  };
  return { fetchImpl, calls };
}

function dbStub(existingStreamIds: number[] = []) {
  const upserts: { row: Record<string, unknown>; opts: unknown }[] = [];
  const promotes: string[] = [];
  const client = {
    from(table: string) {
      expect(table).toBe('meetings');
      return {
        select() {
          return {
            eq() {
              return {
                in(_c: string, ids: number[]) {
                  const data = ids
                    .filter((id) => existingStreamIds.includes(id))
                    .map((id) => ({ ths_stream_id: id }));
                  return Promise.resolve({ data, error: null });
                },
              };
            },
          };
        },
        upsert(row: Record<string, unknown>, opts: unknown) {
          upserts.push({ row, opts });
          return Promise.resolve({ error: null });
        },
      };
    },
    rpc(_name: string, args: { p_board_id: string }) {
      promotes.push(args.p_board_id);
      return Promise.resolve({ data: 1, error: null });
    },
  } as unknown as SupabaseClient<Database>;
  return { client, upserts, promotes };
}

const happyReplies: Record<string, Reply> = {
  [ARCHIVE_URL]: { status: 200, body: UNION_ARCHIVE },
  [PAGE_77324]: { status: 200, body: UNION_STREAM_PAGE },
  [MASTER]: { status: 200, body: UNION_MASTER },
  [CHUNKLIST]: { status: 200, body: UNION_CHUNKLIST },
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('assignRowsToBoards', () => {
  it('skips rows dated after today without probing them', () => {
    const rows = parseThsArchive(UNION_ARCHIVE, 140);
    const ids = assignRowsToBoards(rows, [board()], NOW).map((a) => a.row.streamId);
    // 77989 (Select Board, Dec 15) is upcoming.
    expect(ids).not.toContain(77989);
  });

  it("honours the board's ingest_since_days horizon", () => {
    const rows = parseThsArchive(UNION_ARCHIVE, 140);
    expect(assignRowsToBoards(rows, [board()], NOW).map((a) => a.row.streamId)).toEqual([
      77988, 77324,
    ]);
    // A year's horizon also takes the April 13 joint Select Board & Budget meeting.
    expect(
      assignRowsToBoards(rows, [board({ ingest_since_days: 365 })], NOW).map((a) => a.row.streamId),
    ).toEqual([77988, 77324, 73639]);
  });

  it('gives a joint meeting to the oldest matching board', () => {
    const rows = parseThsArchive(THOMASTON_ARCHIVE, 141);
    const select = board({
      id: 'select',
      ths_location_id: 141,
      title_pattern: SELECT,
      created_at: '2026-12-11T00:00:00+00:00',
    });
    const ecdc = board({
      id: 'ecdc',
      ths_location_id: 141,
      title_pattern: 'economic',
      created_at: '2026-12-12T00:00:00+00:00',
    });
    const assigned = assignRowsToBoards(rows, [ecdc, select], NOW);
    expect(assigned.find((a) => a.row.streamId === 78151)?.board.id).toBe('select');
    expect(assigned.find((a) => a.row.streamId === 78150)?.board.id).toBe('ecdc');
  });

  it("keeps candidate nights and Searsport's test row out under the seed patterns", () => {
    const year = (id: string, loc: number, pattern: string) =>
      board({ id, ths_location_id: loc, title_pattern: pattern, ingest_since_days: 365 });
    const thomaston = assignRowsToBoards(
      parseThsArchive(THOMASTON_ARCHIVE, 141),
      [year('t', 141, SELECT)],
      NOW,
    );
    expect(thomaston.map((a) => a.row.streamId)).not.toContain(74881);
    const searsport = assignRowsToBoards(
      parseThsArchive(SEARSPORT_ARCHIVE, 175),
      [year('s', 175, SELECT)],
      NOW,
    );
    expect(searsport.map((a) => a.row.streamId)).toEqual([77070, 77069, 77067, 77066]);
  });
});

describe('discoverThsLocation', () => {
  it('probes a new matching row and inserts it as a discovered THS meeting', async () => {
    const { fetchImpl, calls } = fetchStub(happyReplies);
    const { client, upserts, promotes } = dbStub([77988]);
    const outcome = await discoverThsLocation(
      { supabase: client, fetchImpl, now: () => NOW },
      140,
      [board()],
    );
    expect(calls).toEqual([ARCHIVE_URL, PAGE_77324, MASTER, CHUNKLIST]);
    expect(upserts).toEqual([
      {
        row: {
          board_id: 'board-union-select',
          source: 'ths',
          ths_location_id: 140,
          ths_stream_id: 77324,
          ths_hls_url: MASTER,
          title: 'Select Board',
          meeting_date: '2026-11-17',
          duration_seconds: 24,
          status: 'discovered',
        },
        opts: { onConflict: 'ths_location_id,ths_stream_id', ignoreDuplicates: true },
      },
    ]);
    expect(promotes).toEqual(['board-union-select']);
    expect(outcome).toEqual({
      locationId: 140,
      rows: 12,
      matched: 2,
      inserted: 1,
      notReady: 0,
      deferred: 0,
      promoted: 1,
    });
  });

  it('skips rows already in meetings without probing them', async () => {
    const { fetchImpl, calls } = fetchStub(happyReplies);
    const { client, upserts } = dbStub([77988, 77324]);
    const outcome = await discoverThsLocation(
      { supabase: client, fetchImpl, now: () => NOW },
      140,
      [board()],
    );
    expect(calls).toEqual([ARCHIVE_URL]);
    expect(upserts).toEqual([]);
    expect(outcome.inserted).toBe(0);
  });

  it('leaves a row whose master playlist 404s for the next run', async () => {
    const { fetchImpl } = fetchStub({ ...happyReplies, [MASTER]: 404 });
    const { client, upserts } = dbStub([77988]);
    const outcome = await discoverThsLocation(
      { supabase: client, fetchImpl, now: () => NOW },
      140,
      [board()],
    );
    expect(upserts).toEqual([]);
    expect(outcome.notReady).toBe(1);
  });

  it('throws, without fetching it, when the master points off the THS CDN', async () => {
    const offCdn = UNION_MASTER.replace(/^chunklist_.*$/m, 'https://example.com/chunklist.m3u8');
    const { fetchImpl, calls } = fetchStub({
      ...happyReplies,
      [MASTER]: { status: 200, body: offCdn },
    });
    const { client, upserts } = dbStub([77988]);
    await expect(
      discoverThsLocation({ supabase: client, fetchImpl, now: () => NOW }, 140, [board()]),
    ).rejects.toThrow(/not a THS chunklist URL/);
    expect(calls).not.toContain('https://example.com/chunklist.m3u8');
    expect(upserts).toEqual([]);
  });

  it('leaves a recording that is still growing (no #EXT-X-ENDLIST) for the next run', async () => {
    const live = UNION_CHUNKLIST.replace('#EXT-X-ENDLIST', '');
    const { fetchImpl } = fetchStub({ ...happyReplies, [CHUNKLIST]: { status: 200, body: live } });
    const { client, upserts } = dbStub([77988]);
    const outcome = await discoverThsLocation(
      { supabase: client, fetchImpl, now: () => NOW },
      140,
      [board()],
    );
    expect(upserts).toEqual([]);
    expect(outcome.notReady).toBe(1);
  });

  it('probes at most probesPerRun new rows and defers the rest', async () => {
    const { fetchImpl, calls } = fetchStub({ ...happyReplies, [PAGE_77988]: 404 });
    const { client } = dbStub([]);
    const outcome = await discoverThsLocation(
      { supabase: client, fetchImpl, now: () => NOW, probesPerRun: 1 },
      140,
      [board()],
    );
    expect(calls).toEqual([ARCHIVE_URL, PAGE_77988]);
    expect(outcome).toMatchObject({ matched: 2, notReady: 1, deferred: 1, inserted: 0 });
  });

  it('throws and inserts nothing when the archive layout changes', async () => {
    const changed = UNION_ARCHIVE.replace(/class="evbox"/g, 'class="event-card"');
    const { fetchImpl } = fetchStub({ [ARCHIVE_URL]: { status: 200, body: changed } });
    const { client, upserts, promotes } = dbStub();
    await expect(
      discoverThsLocation({ supabase: client, fetchImpl, now: () => NOW }, 140, [board()]),
    ).rejects.toThrow(/layout changed/);
    expect(upserts).toEqual([]);
    expect(promotes).toEqual([]);
  });

  it('throws when the archive page itself fails', async () => {
    const { fetchImpl } = fetchStub({ [ARCHIVE_URL]: 503 });
    const { client } = dbStub();
    await expect(
      discoverThsLocation({ supabase: client, fetchImpl, now: () => NOW }, 140, [board()]),
    ).rejects.toThrow(/returned 503/);
  });
});
