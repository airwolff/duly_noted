import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { createHandler } from './handler.ts';
import { fakeSupabase, type FakeHandlers, hasOp, jsonRequest } from '../_test/fake-supabase.ts';

const CALLER_ID = '00000000-0000-0000-0000-00000000000a';
const INVITEE_ID = '00000000-0000-0000-0000-00000000000e';
const PUBLICATION_ID = '00000000-0000-0000-0000-0000000000b1';
const INVITATION_ID = '00000000-0000-0000-0000-0000000000c1';
const AUTH = { Authorization: 'Bearer caller-jwt' };

const body = { invitation_id: INVITATION_ID };

const CANCELLED = { result: 'cancelled', user_id: INVITEE_ID, delete_account: true };

function setup(opts: {
  isAdmin?: boolean;
  callerId?: string | null;
  invitationExists?: boolean;
  rpcResult?: unknown;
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
    query: () => ({
      data: opts.invitationExists === false ? null : { publication_id: PUBLICATION_ID },
      error: null,
    }),
    rpc: () => ({ data: opts.rpcResult ?? CANCELLED, error: null }),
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
  strictEqual(adminDb.queries.length, 0);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('401 when the token resolves to no user', async () => {
  const { adminDb, handler } = setup({ callerId: null });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 401);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('400 on a malformed invitation id', async () => {
  const { adminDb, handler } = setup({});
  const res = await handler(jsonRequest({ invitation_id: 'not-a-uuid' }, AUTH));
  strictEqual(res.status, 400);
  strictEqual(adminDb.queries.length, 0);
});

Deno.test('404 for an unknown invitation, before any admin check or write', async () => {
  const { userDb, adminDb, handler } = setup({ invitationExists: false });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 404);
  deepStrictEqual(await res.json(), { error: 'not_found' });
  strictEqual(userDb.queries.length, 0);
  strictEqual(adminDb.rpcs.length, 0);
});

Deno.test('404 for a caller who does not administer the invitation’s publication', async () => {
  const { userDb, adminDb, forwarded, handler } = setup({ isAdmin: false });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 404);
  deepStrictEqual(await res.json(), { error: 'not_found' });
  deepStrictEqual(forwarded, ['Bearer caller-jwt']);
  // The publication comes from the invitation row, not the request.
  const lookup = adminDb.queries[0]!;
  strictEqual(lookup.table, 'invitations');
  strictEqual(hasOp(lookup, 'eq', 'id', INVITATION_ID), true);
  const check = userDb.queries[0]!;
  strictEqual(check.table, 'memberships');
  strictEqual(hasOp(check, 'eq', 'user_id', CALLER_ID), true);
  strictEqual(hasOp(check, 'eq', 'publication_id', PUBLICATION_ID), true);
  strictEqual(hasOp(check, 'eq', 'role', 'admin'), true);
  strictEqual(adminDb.rpcs.length, 0);
  strictEqual(adminDb.deletedUsers.length, 0);
});

Deno.test('409 when the invitee has already signed in', async () => {
  const { adminDb, handler } = setup({ rpcResult: { result: 'already_signed_in' } });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 409);
  deepStrictEqual(await res.json(), { error: 'already_signed_in' });
  strictEqual(adminDb.deletedUsers.length, 0);
});

Deno.test('404 when the invitation was revoked in the meantime', async () => {
  const { adminDb, handler } = setup({ rpcResult: { result: 'not_found' } });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 404);
  strictEqual(adminDb.deletedUsers.length, 0);
});

Deno.test('cancels and deletes a never-signed-in account', async () => {
  const { adminDb, handler } = setup({});
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, account_deleted: true });
  deepStrictEqual(adminDb.rpcs, [
    { name: 'cancel_invitation', args: { p_invitation_id: INVITATION_ID } },
  ]);
  deepStrictEqual(adminDb.deletedUsers, [INVITEE_ID]);
});

Deno.test('cancels without deleting when the account is kept', async () => {
  const { adminDb, handler } = setup({
    rpcResult: { result: 'cancelled', user_id: INVITEE_ID, delete_account: false },
  });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, account_deleted: false });
  strictEqual(adminDb.deletedUsers.length, 0);
});

Deno.test('a failed account delete still reports the cancel', async () => {
  const { adminDb, handler } = setup({
    admin: { deleteUser: () => ({ data: null, error: { message: 'boom' } }) },
  });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, account_deleted: false });
  deepStrictEqual(adminDb.deletedUsers, [INVITEE_ID]);
});

Deno.test('500 on an unexpected cancel_invitation result', async () => {
  const { adminDb, handler } = setup({ rpcResult: { result: 'something_else' } });
  const res = await handler(jsonRequest(body, AUTH));
  strictEqual(res.status, 500);
  strictEqual(adminDb.deletedUsers.length, 0);
});
