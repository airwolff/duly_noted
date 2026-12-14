// Fixed origin to resolve against. Any value that resolves elsewhere is
// off-origin, whatever the page's real host is.
const BASE = 'https://redirect.invalid';

/**
 * Sanitize a `redirectTo` / `next` query-param value. Only same-origin
 * paths are permitted; anything else collapses to `/` so an attacker
 * cannot smuggle off-origin redirects through the auth flow.
 *
 * Prefix checks alone are not enough: URL parsers treat `\` like `/` and
 * strip tabs and newlines, so `/\evil.com` and `/\t/evil.com` resolve to
 * `https://evil.com/` (audit 2026-12-11 F1). Reject those characters
 * outright, then parse and require the origin to be unchanged and the
 * normalized path not to start with `//`.
 */
/** Backslash, ASCII control characters (incl. tab/CR/LF) or DEL. */
function hasUnsafeChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x5c || code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function sanitizeRedirectTo(value: string | null | undefined): string {
  if (!value) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  if (hasUnsafeChar(value)) return '/';
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return '/';
  }
  if (url.origin !== BASE) return '/';
  // Dot segments normalize away, so `/..//evil.com` parses to the pathname
  // `//evil.com`, which a browser reads as protocol-relative (audit
  // 2026-12-14 F1).
  if (url.pathname.startsWith('//')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
