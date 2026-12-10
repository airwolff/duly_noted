import { describe, expect, it } from 'vitest';
import { normalizeThsHlsUrl, thsArchiveUrl, thsHlsUrlSchema, thsStreamPageUrl } from './urls.js';

describe('THS page URLs', () => {
  it('builds the archive URL for a location', () => {
    expect(thsArchiveUrl(140)).toBe('https://townhallstreams.com/town.php?id=140');
  });

  it('builds the stream page URL in the same shape as meetings.ths_page_url', () => {
    expect(thsStreamPageUrl(140, 77324)).toBe(
      'https://townhallstreams.com/stream.php?location_id=140&id=77324',
    );
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects the id %s', (bad) => {
    expect(() => thsArchiveUrl(bad)).toThrow();
    expect(() => thsStreamPageUrl(140, bad)).toThrow();
  });
});

describe('normalizeThsHlsUrl', () => {
  it('drops an explicit :443 on the CDN host', () => {
    expect(
      normalizeThsHlsUrl(
        'https://cdn.townhallstreams.com:443/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8',
      ),
    ).toBe('https://cdn.townhallstreams.com/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8');
  });

  it('leaves a portless URL alone', () => {
    const url = 'https://cdn.townhallstreams.com/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8';
    expect(normalizeThsHlsUrl(url)).toBe(url);
  });
});

describe('thsHlsUrlSchema', () => {
  it('accepts a real master playlist URL', () => {
    expect(
      thsHlsUrlSchema.safeParse(
        'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8',
      ).success,
    ).toBe(true);
  });

  it.each([
    ['the streamlock sample', 'https://5bbb19a5c6aad.streamlock.net/vod/sample.mp4/playlist.m3u8'],
    ['plain http', 'http://cdn.townhallstreams.com/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8'],
    [
      'an un-normalised :443',
      'https://cdn.townhallstreams.com:443/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8',
    ],
    [
      'a chunklist',
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:x_me/a.mp4/chunklist_w1.m3u8',
    ],
    [
      'a query string',
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:x_me/a.mp4/playlist.m3u8?x=1',
    ],
  ])('rejects %s', (_label, url) => {
    expect(thsHlsUrlSchema.safeParse(url).success).toBe(false);
  });
});
