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

  async function signInAs(email: string) {
    const userClient = createClient<Database>(url!, anonKey!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await userClient.auth.signInWithPassword({ email, password: TEST_PASSWORD });
    if (signedIn.error) throw signedIn.error;
    return userClient;
  }

  async function acceptedAt(email: string, pubId: string = publicationId) {
    const { data, error } = await admin
      .from('invitations')
      .select('accepted_at')
      .eq('email', email)
      .eq('publication_id', pubId)
      .is('revoked_at', null)
      .single();
    if (error) throw error;
    return data.accepted_at;
  }

  async function conflictFor(email: string) {
    const { data, error } = await admin.rpc('check_invite_conflicts', {
      p_email: email,
      p_publication_id: publicationId,
    });
    if (error) throw error;
    return data;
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

  it('happy path: membership at user creation; invitation accepted only at sign-in', async () => {
    const email = `slice7-${testStamp}-happy@example.test`;
    const ins = await admin
      .from('invitations')
      .insert({ email, publication_id: publicationId, role: 'reader' });
    if (ins.error) throw ins.error;

    const userId = await createTestUser(email);

    expect(await membershipsOf(userId)).toEqual([
      { role: 'reader', publication_id: publicationId },
    ]);
    // inviteUserByEmail creates the auth.users row at invite time, so the
    // trigger must not mark the invitation accepted (audit 2026-12-11 Q4).
    expect(await acceptedAt(email)).toBeNull();
    expect(await conflictFor(email)).toBe('invitation_pending');

    const userClient = await signInAs(email);
    const { data: count, error } = await userClient.rpc('resolve_pending_invitations');
    expect(error).toBeNull();
    expect(count).toBe(1);
    expect(await acceptedAt(email)).not.toBeNull();
    expect(await conflictFor(email)).toBe('already_member');
  });

  it('check_invite_conflicts: existing account without membership, and unknown email', async () => {
    const email = `slice7-${testStamp}-existing@example.test`;
    await createTestUser(email);
    expect(await conflictFor(email)).toBe('existing_account');
    expect(await conflictFor(email.toUpperCase())).toBe('existing_account');
    expect(await conflictFor(`slice7-${testStamp}-nobody@example.test`)).toBe('ok');
  });

  it('resolve_pending_invitations accepts an expired invitation the trigger already applied', async () => {
    const email = `slice7-${testStamp}-late@example.test`;
    const ins = await admin
      .from('invitations')
      .insert({ email, publication_id: publicationId, role: 'reader' });
    if (ins.error) throw ins.error;
    await createTestUser(email);
    // The invitation lapses before the person signs in.
    await execSql(
      admin,
      `update public.invitations set expires_at = now() - interval '1 minute' where email = ${lit(email)}`,
    );

    const userClient = await signInAs(email);
    const { data: count, error } = await userClient.rpc('resolve_pending_invitations');
    expect(error).toBeNull();
    expect(count).toBe(1);
    expect(await acceptedAt(email)).not.toBeNull();
  });

  it('resolve_pending_invitations applies an expired invitation to an existing account', async () => {
    const email = `slice7-${testStamp}-late-existing@example.test`;
    const userId = await createTestUser(email);
    // Invited after the account existed, so the trigger never saw it, and the
    // invitation lapses before the person signs in.
    const ins = await admin
      .from('invitations')
      .insert({ email, publication_id: publicationId, role: 'reader' });
    if (ins.error) throw ins.error;
    await execSql(
      admin,
      `update public.invitations set expires_at = now() - interval '1 minute' where email = ${lit(email)}`,
    );

    const userClient = await signInAs(email);
    const { data: count, error } = await userClient.rpc('resolve_pending_invitations');
    expect(error).toBeNull();
    expect(count).toBe(1);
    expect(await membershipsOf(userId)).toEqual([
      { publication_id: publicationId, role: 'reader' },
    ]);
    expect(await acceptedAt(email)).not.toBeNull();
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
    // Restore whatever definition the migrations installed, not a copy
    // that could drift from it.
    const liveDef = await querySql<{ def: string }>(
      admin,
      `select pg_get_functiondef('public.handle_new_auth_user()'::regprocedure) as def`,
    );
    const restoreSql = liveDef[0]?.def;
    if (!restoreSql) throw new Error('could not read handle_new_auth_user definition');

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

    const userClient = await signInAs(email);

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

  // Audit 2026-12-14 Q3: cancel_invitation (fix brief PR 2).
  describe('cancel_invitation', () => {
    async function invite(email: string): Promise<string> {
      const { data, error } = await admin
        .from('invitations')
        .insert({ email, publication_id: publicationId, role: 'reader' })
        .select('id')
        .single();
      if (error) throw error;
      return data.id;
    }

    async function cancel(invitationId: string) {
      const { data, error } = await admin.rpc('cancel_invitation', {
        p_invitation_id: invitationId,
      });
      if (error) throw error;
      return data;
    }

    async function revokedAt(invitationId: string) {
      const { data, error } = await admin
        .from('invitations')
        .select('revoked_at')
        .eq('id', invitationId)
        .single();
      if (error) throw error;
      return data.revoked_at;
    }

    it('revokes the invitation, removes the membership, and asks to delete a never-signed-in account', async () => {
      const email = `slice7-${testStamp}-cancel@example.test`;
      const invitationId = await invite(email);
      const userId = await createTestUser(email);
      expect(await membershipsOf(userId)).toHaveLength(1);

      expect(await cancel(invitationId)).toEqual({
        result: 'cancelled',
        user_id: userId,
        delete_account: true,
      });
      expect(await revokedAt(invitationId)).not.toBeNull();
      expect(await membershipsOf(userId)).toEqual([]);

      // Cancelling again finds nothing open.
      expect(await cancel(invitationId)).toEqual({ result: 'not_found' });
    });

    it('refuses once the invitee has signed in since the invitation', async () => {
      const email = `slice7-${testStamp}-cancel-signed-in@example.test`;
      const invitationId = await invite(email);
      const userId = await createTestUser(email);

      // Signed in, but resolve_pending_invitations hasn't run: the invitation
      // is still open, and last_sign_in_at is what refuses it.
      await signInAs(email);
      expect(await cancel(invitationId)).toEqual({ result: 'already_signed_in' });
      expect(await revokedAt(invitationId)).toBeNull();
      expect(await membershipsOf(userId)).toHaveLength(1);
    });

    it('refuses an accepted invitation', async () => {
      const email = `slice7-${testStamp}-cancel-accepted@example.test`;
      const invitationId = await invite(email);
      await createTestUser(email);
      const userClient = await signInAs(email);
      const { error } = await userClient.rpc('resolve_pending_invitations');
      expect(error).toBeNull();

      expect(await cancel(invitationId)).toEqual({ result: 'already_signed_in' });
    });

    it('cancels an existing_account invitation and keeps the account', async () => {
      const email = `slice7-${testStamp}-cancel-existing@example.test`;
      const userId = await createTestUser(email);
      await signInAs(email); // signed in before being invited
      const invitationId = await invite(email);

      expect(await cancel(invitationId)).toEqual({
        result: 'cancelled',
        user_id: userId,
        delete_account: false,
      });
      expect(await revokedAt(invitationId)).not.toBeNull();
      expect(await conflictFor(email)).toBe('existing_account');
    });

    it('cancels an invitation signed in after but not yet applied, and keeps the account', async () => {
      const email = `slice7-${testStamp}-cancel-unapplied@example.test`;
      const userId = await createTestUser(email);
      const invitationId = await invite(email);
      // Signed in after the invitation, but resolve_pending_invitations hasn't
      // run: no membership, so cancelling takes nothing away.
      await signInAs(email);
      expect(await membershipsOf(userId)).toEqual([]);

      expect(await cancel(invitationId)).toEqual({
        result: 'cancelled',
        user_id: userId,
        delete_account: false,
      });
      expect(await revokedAt(invitationId)).not.toBeNull();
    });

    it('returns not_found for an unknown invitation', async () => {
      expect(await cancel(crypto.randomUUID())).toEqual({ result: 'not_found' });
    });

    it('is not executable by anon or authenticated', async () => {
      const anon = createClient<Database>(url!, anonKey!, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const anonResult = await anon.rpc('cancel_invitation', {
        p_invitation_id: crypto.randomUUID(),
      });
      expect(anonResult.error).not.toBeNull();

      const email = `slice7-${testStamp}-cancel-caller@example.test`;
      await createTestUser(email);
      const userClient = await signInAs(email);
      const authResult = await userClient.rpc('cancel_invitation', {
        p_invitation_id: crypto.randomUUID(),
      });
      expect(authResult.error).not.toBeNull();
    });
  });
});
