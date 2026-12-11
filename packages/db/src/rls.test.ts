import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit } from './test-sql.js';

// Integration test: proves cross-publication RLS isolation under the
// Slice 5 membership-aware policies. Needs a local Supabase stack; the CI
// db-tests job provides one (see ./test-env.ts).

const env = localSupabaseEnv();
const skip = env === null;
const url = env?.url;
const serviceKey = env?.serviceKey;
const anonKey = env?.anonKey;

describe.skipIf(skip)('Slice 5 membership-aware RLS', () => {
  let admin: SupabaseClient<Database>;
  let pubA: string;
  let pubB: string;
  let userId: string;
  let authedClient: SupabaseClient<Database>;

  beforeAll(async () => {
    admin = createServiceClient({ supabaseUrl: url!, serviceRoleKey: serviceKey! });

    const stamp = Date.now();
    const slugA = `rls-a-${stamp}`;
    const slugB = `rls-b-${stamp}`;

    pubA = crypto.randomUUID();
    pubB = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.publications (id, slug, name)
       values (${lit(pubA)}, ${lit(slugA)}, 'A'), (${lit(pubB)}, ${lit(slugB)}, 'B')`,
    );

    const email = `rls-test-${stamp}@example.test`;
    const created = await admin.auth.admin.createUser({
      email,
      password: 'rls-test-password-1234',
      email_confirm: true,
    });
    if (created.error) throw created.error;
    userId = created.data.user!.id;

    await execSql(
      admin,
      `insert into public.memberships (user_id, publication_id, role)
       values (${lit(userId)}, ${lit(pubA)}, 'reader')`,
    );

    authedClient = createClient<Database>(url!, anonKey!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await authedClient.auth.signInWithPassword({
      email,
      password: 'rls-test-password-1234',
    });
    if (signedIn.error) throw signedIn.error;
  });

  afterAll(async () => {
    if (!admin) return;
    if (userId) await admin.auth.admin.deleteUser(userId);
    await deletePublications(
      admin,
      [pubA, pubB].filter((id) => id !== undefined),
    );
  });

  it('hides publications the user has no membership in', async () => {
    const { data, error } = await authedClient
      .from('publications')
      .select('id, slug')
      .in('id', [pubA, pubB]);
    expect(error).toBeNull();
    const ids = (data ?? []).map((r) => r.id);
    expect(ids).toContain(pubA);
    expect(ids).not.toContain(pubB);
  });

  it('hides memberships belonging to other users', async () => {
    // Seed a foreign membership on pubA (different user) — the authed
    // user must only see their own row.
    const otherEmail = `rls-other-${Date.now()}@example.test`;
    const other = await admin.auth.admin.createUser({
      email: otherEmail,
      password: 'other-password-1234',
      email_confirm: true,
    });
    if (other.error) throw other.error;
    const otherUserId = other.data.user!.id;
    await execSql(
      admin,
      `insert into public.memberships (user_id, publication_id, role)
       values (${lit(otherUserId)}, ${lit(pubA)}, 'reader')`,
    );

    try {
      const { data } = await authedClient.from('memberships').select('user_id');
      const userIds = (data ?? []).map((r) => r.user_id);
      expect(userIds).toEqual([userId]);
    } finally {
      await admin.auth.admin.deleteUser(otherUserId);
    }
  });
});
