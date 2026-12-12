import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';
import { getViewer } from './viewer.js';

type Client = SupabaseClient<Database>;

function fakeClient(user: { id: string } | null, adminRow: { role: string } | null) {
  const eq = vi.fn();
  const from = vi.fn(() => {
    const builder = {
      select: () => builder,
      eq: (column: string, value: string) => {
        eq(column, value);
        return builder;
      },
      maybeSingle: async () => ({ data: adminRow, error: null }),
    };
    return builder;
  });
  const client = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from,
  } as unknown as Client;
  return { client, from, eq };
}

describe('getViewer', () => {
  it('is signed out with no user, and makes no membership query', async () => {
    const { client, from } = fakeClient(null, { role: 'admin' });
    expect(await getViewer(client, 'P')).toEqual({ signedIn: false, isAdmin: false });
    expect(from).not.toHaveBeenCalled();
  });

  it('is a signed-in non-admin when there is no admin membership', async () => {
    const { client } = fakeClient({ id: 'u' }, null);
    expect(await getViewer(client, 'P')).toEqual({ signedIn: true, isAdmin: false });
  });

  it('is an admin when an admin membership exists for the publication', async () => {
    const { client, from, eq } = fakeClient({ id: 'u' }, { role: 'admin' });
    expect(await getViewer(client, 'P')).toEqual({ signedIn: true, isAdmin: true });
    expect(from).toHaveBeenCalledWith('memberships');
    // The caller filter is explicit, not left to RLS (audit 2026-12-11 Q3).
    expect(eq).toHaveBeenCalledWith('user_id', 'u');
    expect(eq).toHaveBeenCalledWith('publication_id', 'P');
  });

  it('is never an admin when the publication did not resolve', async () => {
    const { client, from } = fakeClient({ id: 'u' }, { role: 'admin' });
    expect(await getViewer(client, null)).toEqual({ signedIn: true, isAdmin: false });
    expect(from).not.toHaveBeenCalled();
  });
});
