import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { extractThsHlsUrl, fetchThsText, type ThsFetch } from '@duly-noted/shared';

export interface ThsMeetingRef {
  id: string;
  ths_hls_url: string;
  ths_page_url: string;
}

/**
 * Confirm a THS meeting's master playlist is still served, and return the
 * URL to extract from.
 *
 * On a 404 the stream page is re-scraped once (ADR 0026): THS can move a
 * recording to a new file after discovery. If the page now names a
 * different URL and that one answers 200, it is written back to
 * `meetings.ths_hls_url` so the reader plays the same file. Anything else
 * throws, and the caller marks the meeting failed. There is no further
 * retry (root CLAUDE.md §7).
 */
export async function resolveThsHlsUrl(
  supabase: SupabaseClient<Database>,
  meeting: ThsMeetingRef,
  fetchImpl?: ThsFetch,
): Promise<string> {
  const first = await fetchThsText(meeting.ths_hls_url, fetchImpl);
  if (first.status === 200) return meeting.ths_hls_url;
  if (first.status !== 404) {
    throw new Error(`THS master playlist returned ${first.status} for ${meeting.ths_hls_url}`);
  }

  const page = await fetchThsText(meeting.ths_page_url, fetchImpl);
  if (page.status !== 200) {
    throw new Error(
      `THS stream unavailable (404); re-scrape of ${meeting.ths_page_url} returned ${page.status}`,
    );
  }
  const fresh = extractThsHlsUrl(page.text);
  if (fresh === meeting.ths_hls_url) {
    throw new Error(`THS stream unavailable (404) for ${meeting.ths_page_url}`);
  }

  const second = await fetchThsText(fresh, fetchImpl);
  if (second.status !== 200) {
    throw new Error(
      `THS stream unavailable: ${meeting.ths_hls_url} returned 404 and the re-scraped ${fresh} returned ${second.status}`,
    );
  }

  const { error } = await supabase
    .from('meetings')
    .update({ ths_hls_url: fresh })
    .eq('id', meeting.id);
  if (error) {
    throw new Error(`could not store re-scraped THS URL for ${meeting.id}: ${error.message}`);
  }
  console.log(`ths re-scrape meeting=${meeting.id} old=${meeting.ths_hls_url} new=${fresh}`);
  return fresh;
}
