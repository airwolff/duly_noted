import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMasterPlaylist, parseMediaPlaylist } from './playlist.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const MASTER_URL =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';

describe('parseMasterPlaylist', () => {
  it('resolves the single variant against the master URL', () => {
    expect(parseMasterPlaylist(fixture('master-union-77324.m3u8'), MASTER_URL)).toBe(
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/chunklist_w2068667266.m3u8',
    );
  });

  it.each([
    ['another host', 'https://example.com/chunklist_w1.m3u8'],
    [
      'plain http',
      'http://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/a.mp4/chunklist_w1.m3u8',
    ],
    ['a path outside the VOD tree', '/admin/chunklist_w1.m3u8'],
    ['a non-playlist file', 'media_w1_0.ts'],
    ['a query string', 'chunklist_w1.m3u8?redirect=https://example.com'],
  ])('throws on a variant that resolves to %s', (_label, uri) => {
    const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${uri}\n`;
    expect(() => parseMasterPlaylist(master, MASTER_URL)).toThrow(/not a THS chunklist URL/);
  });

  it('throws on a master with no variant', () => {
    expect(() => parseMasterPlaylist('#EXTM3U\n#EXT-X-VERSION:3\n', MASTER_URL)).toThrow(
      /no variant/,
    );
  });

  it('throws on something that is not a playlist (an HTML error page)', () => {
    expect(() => parseMasterPlaylist('<html>404</html>', MASTER_URL)).toThrow(/#EXTM3U/);
  });
});

describe('parseMediaPlaylist', () => {
  it('sums #EXTINF durations and sees the end marker on a finished recording', () => {
    // The fixture keeps the first 6 and last 3 of the real 2,462 segments.
    const summary = parseMediaPlaylist(fixture('chunklist-union-77324.m3u8'));
    expect(summary.segmentCount).toBe(9);
    expect(summary.durationSeconds).toBeCloseTo(23.979, 3);
    expect(summary.hasEndList).toBe(true);
  });

  it('reports no end marker for a playlist that is still growing', () => {
    const live = fixture('chunklist-union-77324.m3u8').replace('#EXT-X-ENDLIST', '');
    expect(parseMediaPlaylist(live).hasEndList).toBe(false);
  });

  it.each([
    ['a zero duration', '#EXTINF:0,'],
    ['a negative duration', '#EXTINF:-2.5,'],
    ['a non-numeric duration', '#EXTINF:abc,'],
  ])('throws on %s', (_label, bad) => {
    const text = fixture('chunklist-union-77324.m3u8').replace('#EXTINF:3.3,', bad);
    expect(() => parseMediaPlaylist(text)).toThrow(/invalid segment duration/);
  });

  it('throws on a playlist with no segments', () => {
    expect(() => parseMediaPlaylist('#EXTM3U\n#EXT-X-ENDLIST\n')).toThrow(/no segments/);
  });
});
