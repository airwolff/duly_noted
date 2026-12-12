import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';

export interface Viewer {
  signedIn: boolean;
  isAdmin: boolean;
}

/**
 * Who is looking at a publication page, for the header's account links.
 * Signed out returns early: with no session cookie, getUser() answers
 * locally, so anonymous page views cost no extra request. The admin check
 * filters on the caller's user_id explicitly; RLS (memberships readable only
 * by their own user) is defense in depth.
 * It drives only which links show. The admin page re-checks the role before
 * rendering anything.
 */
export async function getViewer(
  supabase: SupabaseClient<Database>,
  publicationId: string | null,
): Promise<Viewer> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { signedIn: false, isAdmin: false };
  if (!publicationId) return { signedIn: true, isAdmin: false };
  const { data } = await supabase
    .from('memberships')
    .select('role')
    .eq('user_id', user.id)
    .eq('publication_id', publicationId)
    .eq('role', 'admin')
    .maybeSingle();
  return { signedIn: true, isAdmin: data !== null };
}
