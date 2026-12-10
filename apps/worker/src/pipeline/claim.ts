import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { thsHlsUrlSchema } from '@duly-noted/shared';
import { z } from 'zod';

const common = {
  id: z.string().uuid(),
  board_id: z.string().uuid(),
  title: z.string().nullable(),
  duration_seconds: z.number().int().nullable(),
};

/**
 * One claimed row, split by source. The database CHECK `meetings_source_ids`
 * already guarantees each source carries its own identity columns; parsing
 * here turns that into a type the pipeline can branch on, and fails the
 * claim loudly if the RPC ever returns a row that breaks it.
 */
export const claimedMeetingSchema = z.discriminatedUnion('source', [
  z.object({
    ...common,
    source: z.literal('youtube'),
    youtube_id: z.string().min(1),
  }),
  z.object({
    ...common,
    source: z.literal('ths'),
    ths_hls_url: thsHlsUrlSchema,
    ths_page_url: z.string().url(),
  }),
]);

export type ClaimedMeeting = z.infer<typeof claimedMeetingSchema>;

export type ClaimResult =
  | { kind: 'claimed'; meeting: ClaimedMeeting }
  /** Claimed (now `extracting`) but unusable; the caller marks it failed. */
  | { kind: 'malformed'; meetingId: string; message: string };

/**
 * Atomically claim the oldest `pending` meeting of either source via
 * `claim_pending_meeting_v2`, which runs `SELECT ... FOR UPDATE SKIP LOCKED`
 * + `UPDATE status='extracting'` inside a single function. Returns null when
 * no rows are claimable. A claimed row that fails validation comes back as
 * `malformed` rather than throwing, so the caller can mark it failed instead
 * of leaving it orphaned in `extracting`.
 *
 * v2 replaces `claim_pending_meeting()`, which now claims YouTube rows only
 * and is dropped by the THS contract migration (ADR 0026) once this worker
 * is confirmed deployed.
 */
export async function claimPendingMeeting(
  supabase: SupabaseClient<Database>,
): Promise<ClaimResult | null> {
  const { data, error } = await supabase.rpc('claim_pending_meeting_v2');
  if (error) {
    throw new Error(`claim_pending_meeting_v2 RPC failed: ${error.message}`);
  }
  if (!data || data.length === 0) {
    return null;
  }
  const row = data[0];
  if (!row) {
    throw new Error('claim_pending_meeting_v2 RPC returned an empty row in non-empty data array');
  }
  const parsed = claimedMeetingSchema.safeParse(row);
  if (!parsed.success) {
    return {
      kind: 'malformed',
      meetingId: row.id,
      message: `claimed row failed validation: ${parsed.error.message}`,
    };
  }
  return { kind: 'claimed', meeting: parsed.data };
}
