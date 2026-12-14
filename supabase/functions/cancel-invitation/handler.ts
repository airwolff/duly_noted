// Request handler for the cancel-invitation Edge Function. index.ts builds
// the dependencies from env and serves this; tests pass fakes.
//
// Cancelling undoes an invitation completely (audit 2026-12-14 Q3): the
// invitation is revoked and the invitee's membership in that publication is
// removed, then the account is deleted if it has never signed in and has
// nothing else attached, so a later invite sends a fresh email. If deleting
// the account fails, the cancel still stands: the account holds no
// membership, and a re-invite returns existing_account instead of emailing.

import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface CancelInvitationDeps {
  /** A client that runs as the caller: anon key plus the caller's JWT. */
  userClient: (authHeader: string) => SupabaseClient;
  /** Service-role client for the privileged work. */
  adminClient: SupabaseClient;
}

const requestSchema = z.object({
  invitation_id: z.string().uuid(),
});

// public.cancel_invitation's result (migration 20261214120000).
const cancelResultSchema = z.discriminatedUnion('result', [
  z.object({
    result: z.literal('cancelled'),
    user_id: z.string().uuid().nullable(),
    delete_account: z.boolean(),
  }),
  z.object({ result: z.literal('already_signed_in') }),
  z.object({ result: z.literal('not_found') }),
]);

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export function createHandler(deps: CancelInvitationDeps): (request: Request) => Promise<Response> {
  const { adminClient } = deps;

  return async (request) => {
    if (request.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'method_not_allowed' }, 405);
    }

    // Gateway already verified the JWT. We need the header to forward to
    // the user-scoped supabase client for the admin re-check.
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }

    let payload: z.infer<typeof requestSchema>;
    try {
      payload = requestSchema.parse(await request.json());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`cancel-invitation: bad request: ${message}`);
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    const invitationId = payload.invitation_id;

    const userClient = deps.userClient(authHeader);
    const { data: callerData } = await userClient.auth.getUser();
    const callerId = callerData.user?.id;
    if (!callerId) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }

    // 1. The invitation's publication, read as service role. The client
    //    never names the publication, so the admin check below runs against
    //    the one the invitation belongs to.
    const { data: invitation, error: invitationError } = await adminClient
      .from('invitations')
      .select('publication_id')
      .eq('id', invitationId)
      .maybeSingle();
    if (invitationError) {
      console.error(`cancel-invitation: invitation lookup failed: ${invitationError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    if (!invitation) {
      return jsonResponse({ error: 'not_found' }, 404);
    }

    // 2. Re-verify the caller administers that publication, as the caller.
    //    The explicit user_id filter is the check; RLS is defense in depth
    //    (apps/web/CLAUDE.md §3). A caller who isn't gets the same 404 as an
    //    unknown invitation, so the response says nothing about which ids
    //    exist.
    const { data: membership, error: membershipError } = await userClient
      .from('memberships')
      .select('role')
      .eq('user_id', callerId)
      .eq('publication_id', invitation.publication_id)
      .eq('role', 'admin')
      .maybeSingle();
    if (membershipError) {
      console.error(`cancel-invitation: admin re-check failed: ${membershipError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    if (!membership) {
      return jsonResponse({ error: 'not_found' }, 404);
    }

    // 3. Revoke and remove the membership in one transaction.
    const { data: rpcData, error: rpcError } = await adminClient.rpc('cancel_invitation', {
      p_invitation_id: invitationId,
    });
    if (rpcError) {
      console.error(`cancel-invitation: cancel_invitation failed: ${rpcError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    const parsed = cancelResultSchema.safeParse(rpcData);
    if (!parsed.success) {
      console.error(
        `cancel-invitation: unexpected cancel_invitation result: ${parsed.error.message}`,
      );
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    const outcome = parsed.data;
    if (outcome.result === 'not_found') {
      return jsonResponse({ error: 'not_found' }, 404);
    }
    if (outcome.result === 'already_signed_in') {
      return jsonResponse({ error: 'already_signed_in' }, 409);
    }

    // 4. Delete the account if it never signed in and has nothing else.
    if (!outcome.delete_account || !outcome.user_id) {
      return jsonResponse({ ok: true, account_deleted: false }, 200);
    }
    const { error: deleteError } = await adminClient.auth.admin.deleteUser(outcome.user_id);
    if (deleteError) {
      console.error(
        `cancel-invitation: account delete failed for ${outcome.user_id}: ${deleteError.message}`,
      );
      return jsonResponse({ ok: true, account_deleted: false }, 200);
    }
    return jsonResponse({ ok: true, account_deleted: true }, 200);
  };
}
