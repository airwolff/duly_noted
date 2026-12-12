// Supabase Edge Function: user-facing hybrid search.
// Runs at: ${SUPABASE_URL}/functions/v1/search
//
// Called only server-side, by `supabase.functions.invoke('search')` in the
// search page's server component (apps/web/src/app/[publication]/search/
// page.tsx). No browser calls it, so it has no CORS handling (apps/web/
// CLAUDE.md); invite-user is the browser-called counterpart.
//
// JWT verification is performed at the gateway (default Edge Function
// behavior — distinct from asr-webhook which sets verify_jwt = false in
// supabase/config.toml). Signed-out readers call it with the anon key and
// signed-in readers with their session JWT. That header is forwarded to the
// supabase-js client so PostgREST runs search_segments as the caller's role
// (anon or authenticated); Slice 5's membership-aware RLS gates the result
// set without policy duplication. The logic is in ./handler.ts.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, OPENAI_API_KEY. Set via
// `supabase secrets set` per the Dashlane manual-sync workflow
// (CLAUDE.md §6).

import { createClient } from '@supabase/supabase-js';
import { createHandler } from './handler.ts';

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`search: required env var ${name} is missing`);
  }
  return value;
}

const env = {
  SUPABASE_URL: requireEnv('SUPABASE_URL'),
  SUPABASE_ANON_KEY: requireEnv('SUPABASE_ANON_KEY'),
  OPENAI_API_KEY: requireEnv('OPENAI_API_KEY'),
};

Deno.serve(
  createHandler({
    callerClient: (authHeader) =>
      createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: authHeader } },
        auth: { autoRefreshToken: false, persistSession: false },
      }),
    openaiApiKey: env.OPENAI_API_KEY,
    fetch,
  }),
);
