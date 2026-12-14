import { createBrowserClient } from '@duly-noted/db';

// NEXT_PUBLIC_* values are inlined at build time, so client components read
// process.env directly instead of loadEnv().
// Exported for the admin members page's components that fetch an Edge
// Function URL directly (invite-form, cancel-invitation-button); everything
// else goes through the client.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';

export function getSupabaseBrowserClient() {
  return createBrowserClient({ supabaseUrl: SUPABASE_URL, supabaseAnonKey: SUPABASE_ANON_KEY });
}
