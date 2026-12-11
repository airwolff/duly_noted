import { createBrowserClient } from '@duly-noted/db';

// NEXT_PUBLIC_* values are inlined at build time, so client components read
// process.env directly instead of loadEnv().
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';

export function getSupabaseBrowserClient() {
  return createBrowserClient({ supabaseUrl: SUPABASE_URL, supabaseAnonKey: SUPABASE_ANON_KEY });
}
