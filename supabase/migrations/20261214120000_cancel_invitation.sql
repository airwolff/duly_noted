-- Cancel invitation (audit 2026-12-14 Q3; fix brief PR 2, a Backlog B4b
-- scope expansion: "revoke pending invitation UI").
--
-- Since 20261212120000 an invitation stays open until the invitee signs in,
-- while handle_new_auth_user gives a new account its membership at invite
-- time. An invitation whose link expired is therefore a member who never
-- signed in. The admin page now lists those rows and can cancel them
-- through the cancel-invitation Edge Function, which calls the function
-- below and then deletes the account when it says to.
--
-- Backwards compatible: a new function, plus a data fix the deployed code
-- reads the same way (the deployed admin page hides expired rows either way).

-- 1. Legacy rows (fix brief A4). Before 20261212120000 the trigger set
--    accepted_at when inviteUserByEmail created the account, before the
--    invitee had signed in. Reopen those invitations so they show as not
--    signed in yet and can be cancelled. Only the latest row per email and
--    publication, and only where no open invitation exists, so the partial
--    unique index on open invitations holds.
update public.invitations i
   set accepted_at = null
  from auth.users u
 where lower(u.email) = i.email
   and u.last_sign_in_at is null
   and i.accepted_at is not null
   and i.revoked_at is null
   and i.id = (
     select x.id
       from public.invitations x
      where x.email = i.email
        and x.publication_id = i.publication_id
        and x.accepted_at is not null
        and x.revoked_at is null
      order by x.created_at desc
      limit 1
   )
   and not exists (
     select 1
       from public.invitations o
      where o.email = i.email
        and o.publication_id = i.publication_id
        and o.accepted_at is null
        and o.revoked_at is null
   );

-- 2. cancel_invitation. Service-role only, called by the cancel-invitation
--    Edge Function after it has checked that the caller administers the
--    invitation's publication.
--
--    Refuses an invitation that is accepted, or whose invitee has signed in
--    since it was created: removing someone who has signed in is still B4b.
--    An account that signed in before the invitation (an existing_account
--    invite) can still be cancelled; it holds no membership from it.
--
--    Otherwise it revokes the invitation and removes the invitee's
--    membership in that publication, in one transaction. It reports
--    delete_account = true when the account has never signed in and has no
--    membership or open invitation left; the Edge Function then deletes it
--    with auth.admin.deleteUser, so a later invite sends a fresh email.
create function public.cancel_invitation(p_invitation_id uuid)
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

  if invitee_last_sign_in is not null and invitee_last_sign_in >= inv.created_at then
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

revoke all on function public.cancel_invitation(uuid) from public, anon, authenticated;
grant execute on function public.cancel_invitation(uuid) to service_role;
