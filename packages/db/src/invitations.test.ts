import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit, querySql } from './test-sql.js';

// Slice 7 integration tests: invitations table + auth.users trigger +
// RPCs. Needs a local Supabase stack; the CI db-tests job
// provides one (see ./test-env.ts).

const env = localSupabaseEnv();
const skip = env === null;
const url = env?.url;
const serviceKey = env?.serviceKey;
const anonKey = env?.anonKey;

const TEST_PASSWORD = 'invitations-test-password-1234';

describe.skipIf(skip)('Slice 7 invitations', () => {
  let admin: SupabaseClient<Database>;
  let publicationId: string;
  const testStamp = Date.now();
  const createdUserIds: string[] = [];
  const createdPublicationIds: string[] = [];

  beforeAll(async () => {
    admin = createServiceClient({ supabaseUrl: url!, serviceRoleKey: serviceKey! });
    publicationId = await createPublication(`slice7-${testStamp}-pub`, 'Slice 7 test pub');
  });

  afterAll(async () => {
    if (!admin) return;
    for (const id of createdUserIds) {
      await admin.auth.admin.deleteUser(id);
    }
    await deletePublications(admin, createdPublicationIds);
  });

  async function createPublication(slug: string, name: string): Promise<string> {
    const id = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.publications (id, slug, name) values (${lit(id)}, ${lit(slug)}, ${lit(name)})`,
    );
    createdPublicationIds.push(id);
    return id;
  }

  // memberships is not readable by service_role (cloud grants), so trigger
  // results are read through query_sql_unsafe.
  function membershipsOf(userId: string) {
    return querySql<{ publication_id: string; role: string }>(
      admin,
      `select publication_id, role from public.memberships where user_id = ${lit(userId)}`,
    );
  }

  async function createTestUser(email: string) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: TEST_PASSWORD,
      email_confirm: true,
    });
    if (error) throw error;
    const userId = data.user!.id;
    createdUserIds.push(userId);
    return userId;
  }

  it('happy path: open invitation resolves into membership at user creation', async () => {
    const email = `slice7-${testStamp}-happy@example.test`;
    const ins = await admin
      .from('invitations')
      .insert({ email, publication_id: publicationId, role: 'reader' });
    if (ins.error) throw ins.error;

    const userId = await createTestUser(email);

    expect(await membershipsOf(userId)).toEqual([
      { role: 'reader', publication_id: publicationId },
    ]);

    const { data: invitation } = await admin
      .from('invitations')
      .select('accepted_at')
      .eq('email', email)
      .maybeSingle();
    expect(invitation?.accepted_at).not.toBeNull();
  });

  it('expired invitation: signup succeeds but creates no membership', async () => {
    const email = `slice7-${testStamp}-expired@example.test`;
    const inv1 = await admin.from('invitations').insert({
      email,
      publication_id: publicationId,
      role: 'reader',
      expires_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    });
    if (inv1.error) throw inv1.error;

    const userId = await createTestUser(email);

    expect(await membershipsOf(userId)).toEqual([]);
  });

  it('revoked invitation: signup succeeds but creates no membership', async () => {
    const email = `slice7-${testStamp}-revoked@example.test`;
    const inv2 = await admin.from('invitations').insert({
      email,
      publication_id: publicationId,
      role: 'reader',
      revoked_at: new Date().toISOString(),
    });
    if (inv2.error) throw inv2.error;

    const userId = await createTestUser(email);

    expect(await membershipsOf(userId)).toEqual([]);
  });

  it('no matching invitation: signup succeeds, no membership created', async () => {
    const email = `slice7-${testStamp}-orphan@example.test`;
    const userId = await createTestUser(email);

    expect(await membershipsOf(userId)).toEqual([]);
  });

  it('multiple matching invitations across publications: all resolve', async () => {
    const email = `slice7-${testStamp}-multi@example.test`;
    const pub2Id = await createPublication(`slice7-${testStamp}-pub2`, 'Second pub');

    const inv3 = await admin.from('invitations').insert([
      { email, publication_id: publicationId, role: 'reader' },
      { email, publication_id: pub2Id, role: 'editor' },
    ]);
    if (inv3.error) throw inv3.error;

    const userId = await createTestUser(email);

    const memberships = await membershipsOf(userId);
    expect(memberships).toHaveLength(2);
    expect(memberships).toEqual(
      expect.arrayContaining([
        { publication_id: publicationId, role: 'reader' },
        { publication_id: pub2Id, role: 'editor' },
      ]),
    );
  });

  it('trigger exception wrapper: forced failure does not block signup', async () => {
    // Replace handle_new_auth_user with a force-throwing version that
    // still wraps in EXCEPTION WHEN OTHERS — proves the wrapper makes
    // the trigger signup-safe even when the body raises. Restored at
    // the end.
    const forceThrowSql = `
      create or replace function public.handle_new_auth_user()
      returns trigger language plpgsql security definer
      set search_path = public, auth as $body$
      begin
        raise exception 'forced failure for test';
      exception when others then
        raise warning 'handle_new_auth_user: failed (test), error: %', SQLERRM;
        return NEW;
      end;
      $body$;
    `;
    const restoreSql = `
      create or replace function public.handle_new_auth_user()
      returns trigger language plpgsql security definer
      set search_path = public, auth as $body$
      declare
        matched_ids uuid[];
      begin
        select array_agg(id) into matched_ids
          from public.invitations
         where email = NEW.email
           and accepted_at is null and revoked_at is null
           and expires_at > now();
        if matched_ids is null or array_length(matched_ids, 1) is null then
          return NEW;
        end if;
        insert into public.memberships (user_id, publication_id, role)
        select NEW.id, publication_id, role from public.invitations
         where id = any(matched_ids)
        on conflict (user_id, publication_id) do nothing;
        update public.invitations set accepted_at = now()
         where id = any(matched_ids);
        return NEW;
      exception when others then
        raise warning 'handle_new_auth_user: failed for user_id=%, email=%, error=%',
          NEW.id, NEW.email, SQLERRM;
        return NEW;
      end;
      $body$;
    `;

    // exec_sql_unsafe is a test-only helper from supabase/seed.sql.
    await execSql(admin, forceThrowSql);

    try {
      const email = `slice7-${testStamp}-trigger-throws@example.test`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
      });
      expect(error).toBeNull();
      expect(data.user).not.toBeNull();
      if (data.user) createdUserIds.push(data.user.id);
    } finally {
      await execSql(admin, restoreSql);
    }
  });

  it('resolve_pending_invitations: idempotent for the calling user', async () => {
    const email = `slice7-${testStamp}-resolve@example.test`;
    // Create user first (no invitation yet → trigger fires but resolves
    // nothing). This is the "user already existed when invited" case.
    const userId = await createTestUser(email);

    const inv4 = await admin
      .from('invitations')
      .insert({ email, publication_id: publicationId, role: 'reader' });
    if (inv4.error) throw inv4.error;

    const userClient = createClient<Database>(url!, anonKey!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await userClient.auth.signInWithPassword({
      email,
      password: TEST_PASSWORD,
    });
    if (signedIn.error) throw signedIn.error;

    const { data: count1, error: e1 } = await userClient.rpc('resolve_pending_invitations');
    expect(e1).toBeNull();
    expect(count1).toBe(1);

    const { data: count2, error: e2 } = await userClient.rpc('resolve_pending_invitations');
    expect(e2).toBeNull();
    expect(count2).toBe(0);

    // Sanity: membership now exists.
    expect(await membershipsOf(userId)).toEqual([
      { publication_id: publicationId, role: 'reader' },
    ]);
  });
});
