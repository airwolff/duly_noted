import { describe, it, expect, afterAll } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import { localSupabaseEnv } from './test-env.js';

// Sign-ups are off (supabase/config.toml [auth] enable_signup = false,
// mirroring cloud; sprint item 5a). Accounts come only from admin paths:
// the invite-user Edge Function's inviteUserByEmail and admin.createUser.
// This pins both directions: the public endpoints can't create a user, and
// the admin ones still can.

const env = localSupabaseEnv();

describe.skipIf(env === null)('sign-ups disabled', () => {
  const stamp = Date.now();
  const admin = env
    ? createServiceClient({ supabaseUrl: env.url, serviceRoleKey: env.serviceKey })
    : null;
  const anon = env ? createClient(env.url, env.anonKey, { auth: { persistSession: false } }) : null;
  const createdUserIds: string[] = [];

  afterAll(async () => {
    for (const id of createdUserIds) await admin?.auth.admin.deleteUser(id);
  });

  it('refuses a public password sign-up', async () => {
    const { data, error } = await anon!.auth.signUp({
      email: `signup-${stamp}@example.test`,
      password: 'signup-disabled-test-1234',
    });
    expect(error).not.toBeNull();
    expect(data.user).toBeNull();
  });

  it('refuses a magic link that would create a user, even when asked to', async () => {
    const { error } = await anon!.auth.signInWithOtp({
      email: `otp-${stamp}@example.test`,
      options: { shouldCreateUser: true },
    });
    expect(error).not.toBeNull();
  });

  it('still lets the admin invite a new user (the invite-user path)', async () => {
    const { data, error } = await admin!.auth.admin.inviteUserByEmail(
      `invite-${stamp}@example.test`,
    );
    expect(error).toBeNull();
    expect(data.user?.id).toBeTruthy();
    if (data.user) createdUserIds.push(data.user.id);
  });

  it('still lets the admin create a user directly', async () => {
    const { data, error } = await admin!.auth.admin.createUser({
      email: `create-${stamp}@example.test`,
      email_confirm: true,
    });
    expect(error).toBeNull();
    expect(data.user?.id).toBeTruthy();
    if (data.user) createdUserIds.push(data.user.id);
  });
});
