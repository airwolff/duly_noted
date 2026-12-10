import { createServiceClient } from '@duly-noted/db';
import { loadEnv } from './env.js';
import { discoverForBoard } from './discover.js';
import { discoverThsLocation, type ThsBoard } from './ths-discover.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const supabase = createServiceClient({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  });

  const { data: boards, error } = await supabase
    .from('boards')
    .select(
      'id, created_at, youtube_channel_id, uploads_playlist_id, ths_location_id, ingest_since_days, title_pattern',
    )
    .or('youtube_channel_id.not.is.null,ths_location_id.not.is.null')
    .order('created_at', { ascending: true });
  if (error) {
    console.error(`cron tick ${new Date().toISOString()} boards query failed: ${error.message}`);
    process.exit(1);
  }

  const startedAt = new Date().toISOString();
  let totalInserted = 0;
  let totalRefreshed = 0;
  let totalPromoted = 0;
  let exitCode = 0;

  const youtubeBoards = (boards ?? []).filter((b) => b.youtube_channel_id !== null);
  for (const board of youtubeBoards) {
    try {
      const outcome = await discoverForBoard(
        { supabase, apiKey: env.YOUTUBE_API_KEY },
        {
          id: board.id,
          youtube_channel_id: board.youtube_channel_id,
          uploads_playlist_id: board.uploads_playlist_id,
          ingest_since_days: board.ingest_since_days,
          title_pattern: board.title_pattern,
        },
      );
      if (outcome.skippedReason) {
        console.log(`cron board=${board.id} skipped: ${outcome.skippedReason}`);
        continue;
      }
      totalInserted += outcome.inserted;
      totalRefreshed += outcome.refreshed;
      totalPromoted += outcome.promoted;
      console.log(
        `cron board=${board.id} inserted=${outcome.inserted} refreshed=${outcome.refreshed} promoted=${outcome.promoted}`,
      );
    } catch (err) {
      exitCode = 1;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`cron board=${board.id} failed: ${message}`);
    }
  }

  // Town Hall Streams: one archive fetch per location, shared by every board
  // on it (root CLAUDE.md §6, ADR 0026).
  const thsByLocation = new Map<number, ThsBoard[]>();
  for (const b of boards ?? []) {
    if (b.ths_location_id === null) continue;
    const group = thsByLocation.get(b.ths_location_id) ?? [];
    group.push({
      id: b.id,
      ths_location_id: b.ths_location_id,
      ingest_since_days: b.ingest_since_days,
      title_pattern: b.title_pattern,
      created_at: b.created_at,
    });
    thsByLocation.set(b.ths_location_id, group);
  }
  for (const [locationId, locationBoards] of thsByLocation) {
    try {
      const o = await discoverThsLocation({ supabase }, locationId, locationBoards);
      totalInserted += o.inserted;
      totalPromoted += o.promoted;
      console.log(
        `cron ths location=${locationId} rows=${o.rows} matched=${o.matched} inserted=${o.inserted} not_ready=${o.notReady} deferred=${o.deferred} promoted=${o.promoted}`,
      );
    } catch (err) {
      exitCode = 1;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`cron ths location=${locationId} failed: ${message}`);
    }
  }

  console.log(
    `cron tick ${startedAt} done boards=${boards?.length ?? 0} ths_locations=${thsByLocation.size} inserted=${totalInserted} refreshed=${totalRefreshed} promoted=${totalPromoted}`,
  );
  process.exit(exitCode);
}

await main();
