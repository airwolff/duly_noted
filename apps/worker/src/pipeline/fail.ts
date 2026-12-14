import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';

type MeetingStatus = Database['public']['Tables']['meetings']['Row']['status'];

const LAST_ERROR_MAX_LEN = 4000;

/**
 * How a claimed run ends when it can't finish: `failed` when this worker
 * recorded the failure, `lost` when the row had already left the status the
 * worker claimed it into (someone reset it, or another worker owns it now),
 * so the row was left as it is.
 */
export type FailOutcome =
  | { kind: 'failed'; meetingId: string; message: string }
  | { kind: 'lost'; meetingId: string; message: string };

/**
 * Mark a meeting as failed with the truncated error message and a
 * `failed_at` timestamp, but only while it is still in `fromStatus`, the
 * in-flight status this worker claimed it into. Returns false when the row
 * has moved on: the failure is not this worker's to record, and overwriting
 * the row would hide its real state. Per CLAUDE.md §7 there is no automatic
 * retry; an operator manually resets the row to revisit.
 */
export async function markFailed(
  supabase: SupabaseClient<Database>,
  meetingId: string,
  errorMessage: string,
  fromStatus: MeetingStatus,
): Promise<boolean> {
  const truncated =
    errorMessage.length > LAST_ERROR_MAX_LEN
      ? errorMessage.slice(0, LAST_ERROR_MAX_LEN)
      : errorMessage;
  const { data, error } = await supabase
    .from('meetings')
    .update({
      status: 'failed',
      last_error: truncated,
      failed_at: new Date().toISOString(),
    })
    .eq('id', meetingId)
    .eq('status', fromStatus)
    .select('id');
  if (error) {
    throw new Error(`markFailed update failed for ${meetingId}: ${error.message}`);
  }
  return (data ?? []).length > 0;
}

/** markFailed, reported as the run's outcome. */
export async function failRun(
  supabase: SupabaseClient<Database>,
  meetingId: string,
  message: string,
  fromStatus: MeetingStatus,
): Promise<FailOutcome> {
  const marked = await markFailed(supabase, meetingId, message, fromStatus);
  return { kind: marked ? 'failed' : 'lost', meetingId, message };
}
