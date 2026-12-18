import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import type { QualityMetadata } from '@duly-noted/shared';

interface BoardLookupRow {
  name: string;
  towns: { name: string } | { name: string }[] | null;
}

export async function loadBoardAndTownNames(
  supabase: SupabaseClient<Database>,
  boardId: string,
): Promise<{ boardName: string; townName: string }> {
  const { data, error } = await supabase
    .from('boards')
    .select('name, towns(name)')
    .eq('id', boardId)
    .single();
  if (error || !data) {
    throw new Error(`board lookup failed for ${boardId}: ${error?.message ?? 'no data'}`);
  }
  const row = data as unknown as BoardLookupRow;
  const town = Array.isArray(row.towns) ? row.towns[0] : row.towns;
  if (!town) {
    throw new Error(`board ${boardId} has no town`);
  }
  return { boardName: row.name, townName: town.name };
}

/** Town, board, title and date for the quality checks. The segmentation claim returns none of them. */
export async function loadQualityMetadata(
  supabase: SupabaseClient<Database>,
  meetingId: string,
): Promise<QualityMetadata> {
  const { data, error } = await supabase
    .from('meetings')
    .select('board_id, title, meeting_date')
    .eq('id', meetingId)
    .single();
  if (error || !data) {
    throw new Error(`meeting lookup failed for ${meetingId}: ${error?.message ?? 'no data'}`);
  }
  const { boardName, townName } = await loadBoardAndTownNames(supabase, data.board_id);
  return { townName, boardName, meetingTitle: data.title, meetingDate: data.meeting_date };
}
