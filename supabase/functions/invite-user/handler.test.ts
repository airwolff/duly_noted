import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { createHandler } from './handler.ts';
import { fakeSupabase, type FakeHandlers, hasOp, jsonRequest } from '../_test/fake-supabase.ts';

const CALLER_ID = '00000000-0000-0000-0000-00000000000a';
const PUBLICATION_ID = '00000000-0000-0000-0000-0000000000b1';
const INVITATION_ID = '00000000-0000-0000-0000-0000000000c1';
const AUTH = { Authorization: 'Bearer caller-jwt' };

const body = { email: 'New.Reader@Example.com', role: 'reader', publication_id: PUBLICATION_ID };

function setup(opts: {
  isAdmin?: boolean;
  callerId?: string | null;
  conflict?: string;
  admin?: FakeHandlers;
}) {
  const userDb = fakeSupabase({
    getUser: () => ({
      data: { user: opts.callerId === null ? null : { id: opts.callerId ?? CALLER_ID } },
      error: null,
    }),
    query: () => ({ data: opts.isAdmin === false ? null : { role: 'admin' }, error: null }),
  });
  const adminDb = fakeSupabase({
    rpc: () => ({ data: opts.conflict ?? 'ok', error: null }),
    query: (call) =>
      hasOp(call, 'insert')
        ? { data: { id: INVITATION_ID }, error: null }
        : { data: null, error: null },
    ...opts.admin,
  });
  const forwarded: string[] = [];
  const handler = createHandler({
    userClient: (authHeader) => {
      forwarded.push(authHeader);
      return userDb.client;
    },
    adminClient: adminDb.client,
  });
  return { userDb, adminDb, forwarded, handler };
}

Deno.test('answers the CORS preflight', async () => {
  const { handler } = setup({});
  const res = await handler(new Request('http://localhost/fn', { method: 'OPTIONS' }));
  strictEqual(res.status, 200);
  strictEqual(res.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
});

Deno.test('401 without a bearer token', async () => {
  const { adminDb, handler } = setup({});
  const res = await handler(jsonRequest(body));
  strictEqual(res.status, 401);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('400 on an invalid role', async () => {
  const { adminDb, handler } = setup({});
  const res = await handler(jsonRequest({ ...body, role: 'owner' }, AUTH));
  strictEqual(res.status, 400);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('401 when the token resolves to no user', async () => {
  const { adminDb, handler } = setup({ callerId: null });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 401);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('403 for a caller who is not an admin of the publication', async () => {
  const { userDb, adminDb, forwarded, handler } = setup({ isAdmin: false });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 403);
  deepStrictEqual(await res.json(), { error: 'forbidden' });
  deepStrictEqual(forwarded, ['Bearer caller-jwt']);
  const check = userDb.queries[0]!;
  strictEqual(check.table, 'memberships');
  strictEqual(hasOp(check, 'eq', 'user_id', CALLER_ID), true);
  strictEqual(hasOp(check, 'eq', 'publication_id', PUBLICATION_ID), true);
  strictEqual(hasOp(check, 'eq', 'role', 'admin'), true);
  strictEqual(adminDb.rpcs.length, 0);
  strictEqual(adminDb.queries.length, 0);
  strictEqual(adminDb.invites.length, 0);
});

for (const conflict of ['already_member', 'invitation_pending']) {
  Deno.test(`409 ${conflict}: nothing written, no email`, async () => {
    const { adminDb, handler } = setup({ conflict });
    const res = await handler(jsonRequest(body, AUTH));
    strictEqual(res.status, 409);
    deepStrictEqual(await res.json(), { error: conflict });
    deepStrictEqual(adminDb.rpcs, [
      {
        name: 'check_invite_conflicts',
        args: { p_email: 'new.reader@example.com', p_publication_id: PUBLICATION_ID },
      },
    ]);
    strictEqual(adminDb.queries.length, 0);
    strictEqual(adminDb.invites.length, 0);
  });
}

Deno.test('existing_account: records the invitation but sends no email', async () => {
  const { adminDb, handler } = setup({ conflict: 'existing_account' });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), {
    ok: true,
    invitation_id: INVITATION_ID,
    existing_account: true,
  });
  strictEqual(adminDb.queries.filter((q) => hasOp(q, 'insert')).length, 1);
  strictEqual(adminDb.invites.length, 0);
});

Deno.test('ok: retires a stale invitation, inserts, then emails', async () => {
  const { adminDb, handler } = setup({});
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, invitation_id: INVITATION_ID });

  const [stale, insert] = adminDb.queries;
  strictEqual(stale!.table, 'invitations');
  strictEqual(hasOp(stale!, 'update'), true);
  strictEqual(hasOp(stale!, 'eq', 'email', 'new.reader@example.com'), true);
  strictEqual(hasOp(stale!, 'is', 'accepted_at', null), true);
  strictEqual(hasOp(stale!, 'is', 'revoked_at', null), true);
  strictEqual(hasOp(stale!, 'lte', 'expires_at'), true);

  strictEqual(
    hasOp(insert!, 'insert', {
      email: 'new.reader@example.com',
      role: 'reader',
      publication_id: PUBLICATION_ID,
      invited_by_user_id: CALLER_ID,
    }),
    true,
  );
  deepStrictEqual(adminDb.invites, ['new.reader@example.com']);
});

Deno.test('vendor failure revokes the new invitation and returns 502', async () => {
  const { adminDb, handler } = setup({
    admin: { inviteUserByEmail: () => ({ data: null, error: { message: 'smtp down' } }) },
  });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 502);
  deepStrictEqual(await res.json(), { error: 'invite_failed', detail: 'smtp down' });
  const revoke = adminDb.queries.at(-1)!;
  strictEqual(revoke.table, 'invitations');
  strictEqual(hasOp(revoke, 'update'), true);
  strictEqual(hasOp(revoke, 'eq', 'id', INVITATION_ID), true);
});
