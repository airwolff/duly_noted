import { normalizeThsHlsUrl, thsHlsUrlSchema } from './urls.js';

const ORIGINAL_FILE_RE = /var\s+originalFile\s*=\s*"([^"]+)"/;
const CDN_PLAYLIST_RE =
  /https:\/\/cdn\.townhallstreams\.com(?::443)?\/vod\/[^"'\s<>]+?\/playlist\.m3u8/g;

/**
 * Pull the meeting's master HLS URL out of a THS `stream.php` page.
 *
 * The page sets it as `var originalFile = "…"` in the player script. If that
 * assignment is ever renamed, fall back to the first THS CDN playlist URL on
 * the page. Either way the result is normalised (no `:443`) and validated:
 * the page also carries a commented-out `sample.mp4` placeholder on a
 * `streamlock.net` host, which neither path can return, because both accept
 * only the THS CDN host and the schema rejects `sample.mp4` by shape.
 *
 * Throws when nothing valid is found. Scraped HTML is untrusted input
 * (root CLAUDE.md §6), so a layout change fails loudly rather than storing
 * a wrong URL.
 */
export function extractThsHlsUrl(html: string): string {
  const assigned = ORIGINAL_FILE_RE.exec(html)?.[1];
  const candidates = assigned
    ? [assigned]
    : Array.from(html.matchAll(CDN_PLAYLIST_RE), (m) => m[0]).filter(
        (url) => !/sample\.mp4/i.test(url),
      );

  for (const candidate of candidates) {
    const parsed = thsHlsUrlSchema.safeParse(normalizeThsHlsUrl(candidate));
    if (parsed.success) return parsed.data;
  }
  throw new Error(
    assigned
      ? `THS stream page originalFile is not a valid playlist URL: ${assigned.slice(0, 200)}`
      : 'THS stream page has no meeting playlist URL',
  );
}
