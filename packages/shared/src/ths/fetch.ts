import { THS_USER_AGENT } from './urls.js';

export interface ThsFetchResult {
  status: number;
  text: string;
}

/** The slice of `fetch` this module uses, so callers and tests can inject one. */
export type ThsFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Per-request ceiling. THS pages and playlists answer in well under a second. */
export const THS_FETCH_TIMEOUT_MS = 30_000;

/**
 * GET a THS page or playlist with the generic User-Agent and a timeout.
 * Returns the status rather than throwing on non-2xx: callers branch on 404
 * (an upcoming or expired stream) and treat anything else as an error.
 */
export async function fetchThsText(
  url: string,
  fetchImpl: ThsFetch = globalThis.fetch,
): Promise<ThsFetchResult> {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': THS_USER_AGENT },
    signal: AbortSignal.timeout(THS_FETCH_TIMEOUT_MS),
  });
  return { status: res.status, text: await res.text() };
}
