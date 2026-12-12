// Request handler for the invite-user Edge Function. index.ts builds the
// dependencies from env and serves this; tests pass fakes (audit 2026-12-11
// F5).

import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface InviteUserDeps {
  /** A client that runs as the caller: anon key plus the caller's JWT. */
  userClient: (authHeader: string) => SupabaseClient;
  /** Service-role client for the privileged work. */
  adminClient: SupabaseClient;
}

const requestSchema = z.object({
  email: z.string().email().max(320),
  role: z.enum(['reader', 'editor', 'admin']),
  publication_id: z.string().uuid(),
});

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

export function createHandler(deps: InviteUserDeps): (request: Request) => Promise<Response> {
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
      console.error(`invite-user: bad request: ${message}`);
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    const email = payload.email.toLowerCase();
    const { role, publication_id } = payload;

    // 1. Re-verify caller is admin of the requested publication via a
    //    user-scoped client. The explicit user_id filter is the check;
    //    RLS (memberships readable only where user_id = auth.uid()) is
    //    defense in depth (apps/web/CLAUDE.md §3).
    const userClient = deps.userClient(authHeader);
    const { data: callerData } = await userClient.auth.getUser();
    const callerId = callerData.user?.id;
    if (!callerId) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const { data: membership, error: membershipError } = await userClient
      .from('memberships')
      .select('role')
      .eq('user_id', callerId)
      .eq('publication_id', publication_id)
      .eq('role', 'admin')
      .maybeSingle();
    if (membershipError) {
      console.error(`invite-user: admin re-check failed: ${membershipError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    if (!membership) {
      return jsonResponse({ error: 'forbidden' }, 403);
    }

    // 2. Conflict pre-check via SECURITY DEFINER helper RPC (service-role
    //    client). The RPC reads auth.users to detect "already a member"
    //    without exposing the auth schema to PostgREST.
    const { data: conflict, error: conflictError } = await adminClient.rpc(
      'check_invite_conflicts',
      {
        p_email: email,
        p_publication_id: publication_id,
      },
    );
    if (conflictError) {
      console.error(`invite-user: conflict check failed: ${conflictError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }
    if (conflict === 'already_member') {
      return jsonResponse({ error: 'already_member' }, 409);
    }
    if (conflict === 'invitation_pending') {
      return jsonResponse({ error: 'invitation_pending' }, 409);
    }
    // The email already has an account (but no membership here). Supabase
    // won't send an invite to an existing account, so record the invitation
    // and let resolve_pending_invitations apply it at their next sign-in.
    const existingAccount = conflict === 'existing_account';

    // 3. An expired invitation that was never accepted still holds the
    //    partial unique index (accepted_at and revoked_at null), so retire it
    //    before inserting the new one.
    const { error: staleError } = await adminClient
      .from('invitations')
      .update({ revoked_at: new Date().toISOString() })
      .eq('email', email)
      .eq('publication_id', publication_id)
      .is('accepted_at', null)
      .is('revoked_at', null)
      .lte('expires_at', new Date().toISOString());
    if (staleError) {
      console.error(`invite-user: stale invitation cleanup failed: ${staleError.message}`);
      return jsonResponse({ error: 'internal_error' }, 500);
    }

    // 4. Insert invitation row first so the trigger has something to
    //    resolve when inviteUserByEmail creates the auth.users row. The
    //    caller is recorded as the inviter.
    const { data: invitation, error: insertError } = await adminClient
      .from('invitations')
      .insert({ email, role, publication_id, invited_by_user_id: callerId })
      .select('id')
      .single();
    if (insertError) {
      console.error(`invite-user: invitation insert failed: ${insertError.message}`);
      return jsonResponse({ error: 'insert_failed' }, 500);
    }

    if (existingAccount) {
      return jsonResponse({ ok: true, invitation_id: invitation.id, existing_account: true }, 200);
    }

    // 5. Call inviteUserByEmail. On failure, mark invitation revoked so
    //    the partial unique index does not block a retry.
    const { error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email);
    if (inviteError) {
      console.error(
        `invite-user: vendor invite failed, revoking invitation: ${inviteError.message}`,
      );
      await adminClient
        .from('invitations')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', invitation.id);
      return jsonResponse({ error: 'invite_failed', detail: inviteError.message }, 502);
    }

    return jsonResponse({ ok: true, invitation_id: invitation.id }, 200);
  };
}
