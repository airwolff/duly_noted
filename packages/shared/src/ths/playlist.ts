import { z } from 'zod';
import { thsChunklistUrlSchema } from './urls.js';

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function assertM3u8(all: string[], kind: string): void {
  if (all[0] !== '#EXTM3U') {
    throw new Error(`THS ${kind} playlist does not start with #EXTM3U`);
  }
}

/**
 * Return the absolute URL of the first variant in a master playlist. THS
 * serves one muxed rendition, so the first is the only one. Its name
 * (`chunklist_w<token>.m3u8`) carries a per-session token, which is why the
 * master, not this URL, is what gets stored. A variant that resolves off the
 * THS CDN, or to anything but an `.m3u8` with the THS VOD path shape, throws.
 */
export function parseMasterPlaylist(text: string, masterUrl: string): string {
  const all = lines(text);
  assertM3u8(all, 'master');
  const infIndex = all.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const uri = infIndex >= 0 ? all[infIndex + 1] : undefined;
  if (!uri || uri.startsWith('#')) {
    throw new Error('THS master playlist has no variant stream');
  }
  const resolved = new URL(uri, masterUrl).toString();
  const parsed = thsChunklistUrlSchema.safeParse(resolved);
  if (!parsed.success) {
    throw new Error(
      `THS master playlist variant is not a THS chunklist URL: ${resolved.slice(0, 200)}`,
    );
  }
  return parsed.data;
}

const segmentDurationSchema = z.number().finite().positive();

export interface MediaPlaylistSummary {
  durationSeconds: number;
  segmentCount: number;
  /** True when the playlist ends `#EXT-X-ENDLIST`: a finished recording. */
  hasEndList: boolean;
}

/**
 * Sum a media playlist's `#EXTINF` durations. Every duration is validated,
 * and a playlist with no segments throws: an empty or garbled chunklist must
 * not produce a meeting with a zero or NaN duration.
 */
export function parseMediaPlaylist(text: string): MediaPlaylistSummary {
  const all = lines(text);
  assertM3u8(all, 'media');
  let total = 0;
  let segmentCount = 0;
  for (const line of all) {
    if (!line.startsWith('#EXTINF:')) continue;
    const raw = line.slice('#EXTINF:'.length).split(',')[0] ?? '';
    const parsed = segmentDurationSchema.safeParse(Number(raw));
    if (!parsed.success) {
      throw new Error(`THS media playlist has an invalid segment duration: ${line.slice(0, 80)}`);
    }
    total += parsed.data;
    segmentCount += 1;
  }
  if (segmentCount === 0) {
    throw new Error('THS media playlist has no segments');
  }
  return {
    durationSeconds: total,
    segmentCount,
    hasEndList: all.includes('#EXT-X-ENDLIST'),
  };
}
