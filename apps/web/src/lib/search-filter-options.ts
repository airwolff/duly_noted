import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';

export interface FilterTownRow {
  id: string;
  slug: string;
  name: string;
}
export interface FilterBoardRow {
  id: string;
  townId: string;
  slug: string;
  name: string;
}
export interface MeetingTypeOption {
  slug: string;
  label: string;
}
export interface SearchFilterOptions {
  towns: FilterTownRow[];
  boards: FilterBoardRow[];
  meetingTypes: MeetingTypeOption[];
}

/**
 * One option per distinct board slug. The label is the most common board name
 * under that slug; ties go to the alphabetically first name. Sorted by label.
 */
export function buildMeetingTypeOptions(
  boards: ReadonlyArray<{ slug: string; name: string }>,
): MeetingTypeOption[] {
  const bySlug = new Map<string, Map<string, number>>();
  for (const b of boards) {
    const names = bySlug.get(b.slug) ?? new Map<string, number>();
    names.set(b.name, (names.get(b.name) ?? 0) + 1);
    bySlug.set(b.slug, names);
  }
  const options: MeetingTypeOption[] = [];
  for (const [slug, names] of bySlug) {
    const [label] = [...names.entries()].sort(
      ([an, ac], [bn, bc]) => bc - ac || an.localeCompare(bn),
    )[0] ?? [slug];
    options.push({ slug, label: label ?? slug });
  }
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Towns and boards for a publication, read through RLS with named columns so
 * it works for anonymous visitors. Errors are logged and yield empty options.
 */
export async function loadSearchFilterOptions(
  supabase: SupabaseClient<Database>,
  publicationId: string,
): Promise<SearchFilterOptions> {
  const { data: townRows, error: townError } = await supabase
    .from('towns')
    .select('id, slug, name')
    .eq('publication_id', publicationId)
    .order('name');
  if (townError) console.error('search filter options: towns query failed', townError.message);
  const towns: FilterTownRow[] = townRows ?? [];

  const { data: boardRows, error: boardError } = await supabase
    .from('boards')
    .select('id, town_id, slug, name')
    .in(
      'town_id',
      towns.map((t) => t.id),
    )
    .order('name');
  if (boardError) console.error('search filter options: boards query failed', boardError.message);
  const boards: FilterBoardRow[] = (boardRows ?? []).map((b) => ({
    id: b.id,
    townId: b.town_id,
    slug: b.slug,
    name: b.name,
  }));

  return { towns, boards, meetingTypes: buildMeetingTypeOptions(boards) };
}
