-- An invitation gives access until an admin cancels it (audit 2026-12-14
-- second re-audit, Q1; fix brief A1, A2).
--
-- A new account already kept its membership past expires_at, because the
-- trigger creates it at invite time. An existing account got its membership
-- only if it signed in within the 7 days. Signed in later, it got nothing,
-- and the invitation stayed in the pending list, where cancel refused it as
-- "already signed in". Both kinds now behave alike: the invitation applies
-- at the next sign-in however late, and cancel refuses only when it would
-- take away access the person is using.
--
-- Both functions are re-created with create or replace, so their grants
-- stand.

-- 1. Sign-in resolution. Self-scoped per root CLAUDE.md §6: no parameters,
--    every read and write bounded to auth.uid(), returns a count only.
--    Returns the number of invitations marked accepted. The only change from
--    20261212120000 is that the insert no longer checks expires_at.
create or replace function public.resolve_pending_invitations()
returns int
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller_uid uuid := auth.uid();
  caller_email text;
  resolved_count int;
begin
  if caller_uid is null then
    return 0;
  end if;

  -- Read email from auth.users (not from JWT claims) so a stale JWT cannot
  -- misidentify the caller's email.
  select lower(email) into caller_email from auth.users where id = caller_uid;
  if caller_email is null then
    return 0;
  end if;

  -- Every pending invitation applies, expired or not: an invitation gives
  -- access until an admin cancels it.
  insert into public.memberships (user_id, publication_id, role)
  select caller_uid, publication_id, role
    from public.invitations
   where email = caller_email
     and accepted_at is null
     and revoked_at is null
  on conflict (user_id, publication_id) do nothing;

  -- Any open invitation the caller now holds a membership for is accepted.
  update public.invitations i
     set accepted_at = now()
   where i.email = caller_email
     and i.accepted_at is null
     and i.revoked_at is null
     and exists (
       select 1
         from public.memberships m
        where m.user_id = caller_uid
          and m.publication_id = i.publication_id
     );

  get diagnostics resolved_count = row_count;
  return resolved_count;
end;
$$;

-- 2. cancel_invitation. Service-role only, called by the cancel-invitation
--    Edge Function after it has checked that the caller administers the
--    invitation's publication.
--
--    Refuses when cancelling would take away access in use: the invitation
--    is accepted, or the invitee has signed in since it was created and
--    holds a membership in its publication. Removing such a member is still
--    B4b. An invitee who signed in but holds no membership there (an
--    existing account whose sign-in hasn't resolved the invitation yet)
--    loses nothing, so the invitation is revoked.
--
--    Otherwise it revokes the invitation and removes the invitee's
--    membership in that publication, in one transaction. It reports
--    delete_account = true when the account has never signed in and has no
--    membership or pending invitation left; the Edge Function then deletes
--    it with auth.admin.deleteUser, so a later invite sends a fresh email.
create or replace function public.cancel_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  inv public.invitations%rowtype;
  invitee_id uuid;
  invitee_last_sign_in timestamptz;
  delete_account boolean := false;
begin
  select * into inv
    from public.invitations
   where id = p_invitation_id
     for update;

  if not found or inv.revoked_at is not null then
    return jsonb_build_object('result', 'not_found');
  end if;
  if inv.accepted_at is not null then
    return jsonb_build_object('result', 'already_signed_in');
  end if;

  select u.id, u.last_sign_in_at
    into invitee_id, invitee_last_sign_in
    from auth.users u
   where lower(u.email) = inv.email
   order by u.created_at
   limit 1;

  if invitee_last_sign_in is not null
     and invitee_last_sign_in >= inv.created_at
     and exists (
       select 1
         from public.memberships m
        where m.user_id = invitee_id
          and m.publication_id = inv.publication_id
     ) then
    return jsonb_build_object('result', 'already_signed_in');
  end if;

  update public.invitations
     set revoked_at = now()
   where id = inv.id;

  if invitee_id is not null then
    delete from public.memberships
     where user_id = invitee_id
       and publication_id = inv.publication_id;

    delete_account := invitee_last_sign_in is null
      and not exists (
        select 1 from public.memberships m where m.user_id = invitee_id
      )
      and not exists (
        select 1
          from public.invitations o
         where o.email = inv.email
           and o.accepted_at is null
           and o.revoked_at is null
      );
  end if;

  return jsonb_build_object(
    'result', 'cancelled',
    'user_id', invitee_id,
    'delete_account', delete_account
  );
end;
$$;
