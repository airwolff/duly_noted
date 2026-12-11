import { afterEach, describe, expect, it, vi } from 'vitest';
import { localSupabaseEnv } from './test-env.js';

const KEYS = { SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' };

describe('localSupabaseEnv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function stub(vars: Record<string, string>) {
    for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY']) {
      vi.stubEnv(name, '');
    }
    vi.stubEnv('DB_TESTS_REQUIRED', '');
    for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  }

  it('returns the settings for a local stack', () => {
    stub({ SUPABASE_URL: 'http://127.0.0.1:54321', ...KEYS });
    expect(localSupabaseEnv()).toEqual({
      url: 'http://127.0.0.1:54321',
      serviceKey: 'service',
      anonKey: 'anon',
    });
  });

  it('accepts localhost', () => {
    stub({ SUPABASE_URL: 'http://localhost:54321', ...KEYS });
    expect(localSupabaseEnv()?.url).toBe('http://localhost:54321');
  });

  it('refuses a cloud project URL', () => {
    stub({ SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', ...KEYS });
    expect(() => localSupabaseEnv()).toThrow(/non-local SUPABASE_URL/);
  });

  it('skips (null) when settings are missing and not required', () => {
    stub({});
    expect(localSupabaseEnv()).toBeNull();
  });

  it('throws when settings are missing and DB_TESTS_REQUIRED=1', () => {
    stub({ DB_TESTS_REQUIRED: '1' });
    expect(() => localSupabaseEnv()).toThrow(/DB_TESTS_REQUIRED=1/);
  });
});
