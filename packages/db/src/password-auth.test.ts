import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import { localSupabaseEnv } from './test-env.js';

// Password sign-in (ADR 0028) against the local Auth server, configured like
// cloud: sign-ups off, minimum_password_length = 10 (supabase/config.toml).
// Covers the web app's calls: signInWithPassword on /login and updateUser on
// /account/password.

const env = localSupabaseEnv();

describe.skipIf(env === null)('password sign-in', () => {
  const email = `password-${Date.now()}@example.test`;
  const firstPassword = 'first-password-1234';
  const secondPassword = 'second-password-5678';
  const admin = env
    ? createServiceClient({ supabaseUrl: env.url, serviceRoleKey: env.serviceKey })
    : null;
  const newClient = () => createClient(env!.url, env!.anonKey, { auth: { persistSession: false } });
  let userId: string | undefined;

  beforeAll(async () => {
    const { data, error } = await admin!.auth.admin.createUser({
      email,
      password: firstPassword,
      email_confirm: true,
    });
    if (error) throw error;
    userId = data.user.id;
  });

  afterAll(async () => {
    if (userId) await admin?.auth.admin.deleteUser(userId);
  });

  it('signs in with the right password', async () => {
    const { data, error } = await newClient().auth.signInWithPassword({
      email,
      password: firstPassword,
    });
    expect(error).toBeNull();
    expect(data.session?.user.email).toBe(email);
  });

  it('refuses a wrong password with "Invalid login credentials"', async () => {
    const { data, error } = await newClient().auth.signInWithPassword({
      email,
      password: 'not-the-password-0000',
    });
    expect(error?.message).toMatch(/invalid login credentials/i);
    expect(data.session).toBeNull();
  });

  it('refuses a password for an email with no account, the same way', async () => {
    const { error } = await newClient().auth.signInWithPassword({
      email: `nobody-${Date.now()}@example.test`,
      password: firstPassword,
    });
    expect(error?.message).toMatch(/invalid login credentials/i);
  });

  it('lets a signed-in user change the password, enforcing the minimum length', async () => {
    const client = newClient();
    const { error: signInError } = await client.auth.signInWithPassword({
      email,
      password: firstPassword,
    });
    expect(signInError).toBeNull();

    const { error: shortError } = await client.auth.updateUser({ password: 'short-123' });
    expect(shortError).not.toBeNull();

    const { error: updateError } = await client.auth.updateUser({ password: secondPassword });
    expect(updateError).toBeNull();

    const { error: oldError } = await newClient().auth.signInWithPassword({
      email,
      password: firstPassword,
    });
    expect(oldError?.message).toMatch(/invalid login credentials/i);
    const { error: newError } = await newClient().auth.signInWithPassword({
      email,
      password: secondPassword,
    });
    expect(newError).toBeNull();
  });
});
