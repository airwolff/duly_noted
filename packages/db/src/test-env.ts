// Connection settings for the database integration tests (rls, invitations).
//
// They need a local Supabase stack (`supabase start`). Without one they
// skip, so `pnpm -r test` still runs on a machine without Docker. The CI
// `db-tests` job sets DB_TESTS_REQUIRED=1, which turns a missing setting
// into a failure: those tests must never skip silently there (B7).
//
// The tests create and delete users, publications and memberships, so they
// refuse any SUPABASE_URL that isn't a local stack. apps/worker/.env.local
// points at the cloud project, and loading it before `pnpm test` must not
// write test rows into production.

export interface LocalSupabaseEnv {
  url: string;
  serviceKey: string;
  anonKey: string;
}

export function localSupabaseEnv(): LocalSupabaseEnv | null {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (url && serviceKey && anonKey) {
    if (!isLocalUrl(url)) {
      throw new Error(
        `database integration tests refuse non-local SUPABASE_URL (${new URL(url).host}); they write test rows`,
      );
    }
    return { url, serviceKey, anonKey };
  }
  if (process.env.DB_TESTS_REQUIRED === '1') {
    throw new Error(
      'DB_TESTS_REQUIRED=1 but SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY is unset',
    );
  }
  return null;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLocalUrl(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}
