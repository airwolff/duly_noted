import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';

// Windows passed to reap_stale_meetings. In-flight work runs inside one
// worker tick; an hour is well past the longest tick seen. A transcript
// normally lands within minutes of the audio's length, so 12h without the
// AssemblyAI webhook means it is not coming.
export const REAP_INFLIGHT_MINUTES = 60;
export const REAP_TRANSCRIBING_HOURS = 12;

/**
 * Marks meetings stranded in an in-flight status as failed (audit
 * 2026-12-11 F3) and returns how many. Throws on an RPC error; the poll
 * loop logs it and carries on.
 */
export async function reapStaleMeetings(supabase: SupabaseClient<Database>): Promise<number> {
  const { data, error } = await supabase.rpc('reap_stale_meetings', {
    p_inflight_minutes: REAP_INFLIGHT_MINUTES,
    p_transcribing_hours: REAP_TRANSCRIBING_HOURS,
  });
  if (error) throw new Error(`reap_stale_meetings RPC failed: ${error.message}`);
  return data ?? 0;
}
