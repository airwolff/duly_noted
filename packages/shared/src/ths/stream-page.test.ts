import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractThsHlsUrl } from './stream-page.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const UNION = fixture('stream-77324-union.html');
const THOMASTON_UPCOMING = fixture('stream-78331-thomaston-upcoming.html');

describe('extractThsHlsUrl', () => {
  it('reads the meeting playlist from originalFile, not the sample.mp4 placeholder', () => {
    expect(extractThsHlsUrl(UNION)).toBe(
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8',
    );
  });

  it('normalises the :443 host that upcoming-meeting pages carry', () => {
    expect(extractThsHlsUrl(THOMASTON_UPCOMING)).toBe(
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:thomaston_me/2026-12-14_1312179_Thomaston_Select_Board_Meeting.mp4/playlist.m3u8',
    );
  });

  it('falls back to the first CDN playlist URL if the originalFile assignment disappears', () => {
    const renamed = UNION.replace('var originalFile =', 'var sourceFile =');
    expect(extractThsHlsUrl(renamed)).toBe(
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8',
    );
  });

  it('never returns the streamlock sample.mp4 placeholder, even when it is the only URL left', () => {
    const onlySample = UNION.replace(/var originalFile = "[^"]*";/, '').replace(
      /var url = "[^"]*";/,
      '',
    );
    expect(onlySample).toContain('streamlock.net/vod/sample.mp4/playlist.m3u8');
    expect(() => extractThsHlsUrl(onlySample)).toThrow(/no meeting playlist URL/);
  });

  it('throws when originalFile points somewhere other than the THS CDN', () => {
    const swapped = UNION.replace(
      /var originalFile = "[^"]*"/,
      'var originalFile = "https://5bbb19a5c6aad.streamlock.net/vod/sample.mp4/playlist.m3u8"',
    );
    expect(() => extractThsHlsUrl(swapped)).toThrow(/not a valid playlist URL/);
  });

  it('throws on a page with no player at all', () => {
    expect(() => extractThsHlsUrl('<html><body>Page not found</body></html>')).toThrow();
  });
});
