// Supabase Edge Function: admin-only cancel-invitation (audit 2026-12-14
// Q3; Backlog B4b "revoke pending invitation UI").
// Runs at: ${SUPABASE_URL}/functions/v1/cancel-invitation
//
// Called directly from the browser by the admin members page's Cancel
// button (apps/web/src/app/[publication]/admin/members/
// cancel-invitation-button.tsx), so this function handles the CORS
// preflight OPTIONS request and includes Access-Control-Allow-* headers on
// every response.
//
// JWT verification is performed at the gateway (verify_jwt = true in
// supabase/config.toml). The caller's JWT is forwarded to a user-scoped
// supabase-js client so the admin re-check runs under the caller's role.
// Privileged work (the invitation lookup, public.cancel_invitation and
// auth.admin.deleteUser) runs through a separate service-role client;
// SUPABASE_SERVICE_ROLE_KEY is held only by Edge Functions and the worker,
// never by apps/web (CLAUDE.md §6 cross-surface lock). The logic is in
// ./handler.ts.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

import { createClient } from '@supabase/supabase-js';
import { createHandler } from './handler.ts';

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`cancel-invitation: required env var ${name} is missing`);
  }
  return value;
}

const env = {
  SUPABASE_URL: requireEnv('SUPABASE_URL'),
  SUPABASE_ANON_KEY: requireEnv('SUPABASE_ANON_KEY'),
  SUPABASE_SERVICE_ROLE_KEY: requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
};

const noSession = { autoRefreshToken: false, persistSession: false };

Deno.serve(
  createHandler({
    userClient: (authHeader) =>
      createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: authHeader } },
        auth: noSession,
      }),
    adminClient: createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: noSession,
    }),
  }),
);
