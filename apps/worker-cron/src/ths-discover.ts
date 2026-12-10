import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import {
  extractThsHlsUrl,
  fetchThsText,
  parseMasterPlaylist,
  parseMediaPlaylist,
  thsArchiveUrl,
  thsStreamPageUrl,
  type ThsFetch,
} from '@duly-noted/shared';
import { chunkIds, matchesBoardTitle, runAutoPromote } from './discover.js';
import { meetingZoneDate } from './meeting-date.js';
import { parseThsArchive, type ThsArchiveRow } from './ths-archive.js';

export interface ThsBoard {
  id: string;
  ths_location_id: number;
  ingest_since_days: number;
  title_pattern: string | null;
  created_at: string;
}

export interface ThsDiscoverDeps {
  supabase: SupabaseClient<Database>;
  fetchImpl?: ThsFetch;
  now?: () => Date;
  /** Defaults to THS_PROBES_PER_RUN. */
  probesPerRun?: number;
}

export interface ThsLocationOutcome {
  locationId: number;
  rows: number;
  matched: number;
  inserted: number;
  /** Recording not up yet (404) or still growing (no ENDLIST); retried next run. */
  notReady: number;
  /** New rows past the per-run probe cap; picked up next run. */
  deferred: number;
  promoted: number;
}

/**
 * New rows probed per location per run. Each probe is three requests
 * (stream page, master, chunklist). The first run after a board is seeded
 * may find more than this; the rest are picked up on later hourly runs.
 */
export const THS_PROBES_PER_RUN = 20;

/** `id` lists in `.in()` filters are batched so the request URL stays short. */
const EXISTING_QUERY_BATCH = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Pair each archive row with the first board (oldest `created_at` first)
 * whose title pattern matches and whose `ingest_since_days` horizon covers
 * the row's date. Rows dated after today in the meeting time zone, and rows
 * no board wants, are dropped. A joint meeting that matches two boards goes
 * to the first (ADR 0026).
 */
export function assignRowsToBoards(
  rows: ThsArchiveRow[],
  boards: ThsBoard[],
  now: Date,
): { row: ThsArchiveRow; board: ThsBoard }[] {
  const today = meetingZoneDate(now);
  const ordered = [...boards].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const withCutoffs = ordered.map((board) => ({
    board,
    cutoff: meetingZoneDate(new Date(now.getTime() - board.ingest_since_days * DAY_MS)),
  }));
  const out: { row: ThsArchiveRow; board: ThsBoard }[] = [];
  for (const row of rows) {
    if (row.meetingDate > today) continue;
    const board = withCutoffs.find(
      (c) => row.meetingDate >= c.cutoff && matchesBoardTitle(row.title, c.board.title_pattern),
    )?.board;
    if (board) out.push({ row, board });
  }
  return out;
}

type ProbeResult =
  | { kind: 'ready'; hlsUrl: string; durationSeconds: number }
  | { kind: 'not-ready'; reason: string };

/**
 * Check a row's recording exists and is finished: stream page → master
 * playlist → chunklist. A 404 at the master or chunklist, or a chunklist
 * without `#EXT-X-ENDLIST`, is "not ready" and retried next run. Anything
 * else unexpected (a stream page that won't parse, a 5xx) throws.
 */
async function probeRow(
  locationId: number,
  row: ThsArchiveRow,
  fetchImpl: ThsFetch | undefined,
): Promise<ProbeResult> {
  const pageUrl = thsStreamPageUrl(locationId, row.streamId);
  const page = await fetchThsText(pageUrl, fetchImpl);
  if (page.status === 404) return { kind: 'not-ready', reason: 'stream page 404' };
  if (page.status !== 200) throw new Error(`THS stream page ${pageUrl} returned ${page.status}`);
  const hlsUrl = extractThsHlsUrl(page.text);

  const master = await fetchThsText(hlsUrl, fetchImpl);
  if (master.status === 404) return { kind: 'not-ready', reason: 'master 404' };
  if (master.status !== 200) throw new Error(`THS master ${hlsUrl} returned ${master.status}`);
  const chunklistUrl = parseMasterPlaylist(master.text, hlsUrl);

  const chunklist = await fetchThsText(chunklistUrl, fetchImpl);
  if (chunklist.status === 404) return { kind: 'not-ready', reason: 'chunklist 404' };
  if (chunklist.status !== 200) {
    throw new Error(`THS chunklist for ${hlsUrl} returned ${chunklist.status}`);
  }
  const summary = parseMediaPlaylist(chunklist.text);
  if (!summary.hasEndList) return { kind: 'not-ready', reason: 'no #EXT-X-ENDLIST' };

  return { kind: 'ready', hlsUrl, durationSeconds: Math.round(summary.durationSeconds) };
}

/**
 * Discover new meetings on one THS location, for every board on it.
 * One archive request per location per run, never per board (root
 * CLAUDE.md §6). Each new matching row is probed and inserted at
 * `discovered`; then each board's auto-promote runs.
 */
export async function discoverThsLocation(
  deps: ThsDiscoverDeps,
  locationId: number,
  boards: ThsBoard[],
): Promise<ThsLocationOutcome> {
  const now = deps.now?.() ?? new Date();
  const archive = await fetchThsText(thsArchiveUrl(locationId), deps.fetchImpl);
  if (archive.status !== 200) {
    throw new Error(`THS archive for location ${locationId} returned ${archive.status}`);
  }
  const rows = parseThsArchive(archive.text, locationId);
  const assigned = assignRowsToBoards(rows, boards, now);

  // Not scoped to a board: (ths_location_id, ths_stream_id) is unique
  // across meetings.
  const existing = new Set<number>();
  for (const batch of chunkIds(
    assigned.map((a) => String(a.row.streamId)),
    EXISTING_QUERY_BATCH,
  )) {
    const { data, error } = await deps.supabase
      .from('meetings')
      .select('ths_stream_id')
      .eq('ths_location_id', locationId)
      .in('ths_stream_id', batch.map(Number));
    if (error) throw new Error(`existing THS meetings query failed: ${error.message}`);
    for (const r of data ?? []) {
      if (r.ths_stream_id !== null) existing.add(r.ths_stream_id);
    }
  }
  const fresh = assigned.filter((a) => !existing.has(a.row.streamId));
  const toProbe = fresh.slice(0, deps.probesPerRun ?? THS_PROBES_PER_RUN);

  let inserted = 0;
  let notReady = 0;
  for (const { row, board } of toProbe) {
    const probe = await probeRow(locationId, row, deps.fetchImpl);
    if (probe.kind === 'not-ready') {
      notReady += 1;
      console.log(
        `cron ths location=${locationId} stream=${row.streamId} not ready: ${probe.reason}`,
      );
      continue;
    }
    // Inserted one at a time so a later probe that throws doesn't lose this one.
    const { error } = await deps.supabase.from('meetings').upsert(
      {
        board_id: board.id,
        source: 'ths',
        ths_location_id: locationId,
        ths_stream_id: row.streamId,
        ths_hls_url: probe.hlsUrl,
        title: row.title,
        meeting_date: row.meetingDate,
        duration_seconds: probe.durationSeconds,
        status: 'discovered',
      },
      { onConflict: 'ths_location_id,ths_stream_id', ignoreDuplicates: true },
    );
    if (error) {
      throw new Error(`THS meeting insert failed for stream ${row.streamId}: ${error.message}`);
    }
    inserted += 1;
  }

  let promoted = 0;
  for (const board of boards) {
    promoted += await runAutoPromote(deps.supabase, board.id);
  }

  return {
    locationId,
    rows: rows.length,
    matched: assigned.length,
    inserted,
    notReady,
    deferred: fresh.length - toProbe.length,
    promoted,
  };
}
