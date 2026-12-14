import { z } from 'zod';

/** Town Hall Streams site origin. Archive and stream pages live here. */
const THS_ORIGIN = 'https://townhallstreams.com';

/**
 * Generic User-Agent for every THS request (root CLAUDE.md §6: no project or
 * personal identifiers). THS serves this the same pages a browser gets.
 */
export const THS_USER_AGENT = 'Mozilla/5.0 (compatible)';

const positiveId = z.number().int().positive();

/** The one archive page per THS location: `town.php?id=<location_id>`. */
export function thsArchiveUrl(locationId: number): string {
  return `${THS_ORIGIN}/town.php?id=${positiveId.parse(locationId)}`;
}

/**
 * A meeting's stream page. Same shape as the `meetings.ths_page_url`
 * generated column (migration 20261202120000), so the two never disagree.
 */
export function thsStreamPageUrl(locationId: number, streamId: number): string {
  return `${THS_ORIGIN}/stream.php?location_id=${positiveId.parse(locationId)}&id=${positiveId.parse(streamId)}`;
}

/**
 * A meeting's master HLS playlist on the THS CDN, after normalisation. The
 * path is Wowza's VOD form: `/vod/_definst_/mp4:<town>_<state>/<file>.mp4/
 * playlist.m3u8`. Only the master is stored; chunklist names carry a
 * per-session token and go stale.
 */
export const thsHlsUrlSchema = z
  .string()
  .regex(
    /^https:\/\/cdn\.townhallstreams\.com\/vod\/_definst_\/mp4:[a-z0-9_]+\/[^/?#\s]+\.mp4\/playlist\.m3u8$/,
    'not a Town Hall Streams master playlist URL',
  );

/**
 * The variant (chunklist) playlist a master points to, once resolved against
 * the master URL: the same CDN host and VOD path shape, ending `.m3u8`. It is
 * fetched, never stored, but is still scraped input, so it is checked before
 * the request (root CLAUDE.md §6; audit 2026-12-11 F11).
 */
export const thsChunklistUrlSchema = z
  .string()
  .regex(
    /^https:\/\/cdn\.townhallstreams\.com\/vod\/_definst_\/mp4:[a-z0-9_]+\/[^/?#\s]+\.mp4\/[^/?#\s]+\.m3u8$/,
    'not a Town Hall Streams chunklist URL',
  );

/**
 * Drop the explicit `:443` some stream pages put on the CDN host (seen on
 * upcoming meetings), so the same stream always stores the same URL.
 */
export function normalizeThsHlsUrl(url: string): string {
  return url.replace(
    /^https:\/\/cdn\.townhallstreams\.com:443\//,
    'https://cdn.townhallstreams.com/',
  );
}
