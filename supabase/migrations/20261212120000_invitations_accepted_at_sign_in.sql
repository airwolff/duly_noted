-- Invitations record whether the person has signed in, and an email that
-- already has an account is not sent a second invite (audit 2026-12-11 Q2,
-- Q4; fix-brief A10).
--
-- Before: handle_new_auth_user set accepted_at when inviteUserByEmail
-- created the auth.users row, which happens at invite time. Every new
-- invitation was "accepted" before the email arrived, so the admin page's
-- pending list was always empty, and a re-invite reported "already a
-- member" for someone who had never signed in.
--
-- After:
--   handle_new_auth_user   still creates the membership (access is ready
--                          at first sign-in) but leaves the invitation open.
--   resolve_pending_invitations  (called at sign-in) creates memberships
--                          for open, unexpired invitations and marks every
--                          open invitation accepted once the caller has the
--                          membership. accepted_at now means "signed in".
--   check_invite_conflicts checks for an open invitation first, so
--                          re-inviting someone who hasn't signed in yet says
--                          so; and returns 'existing_account' for an email
--                          that has an account but no membership here, so
--                          invite-user records the invitation without
--                          emailing.
--
-- Backwards compatible: CREATE OR REPLACE keeps each function's grants.
-- The previously deployed invite-user treats 'existing_account' like 'ok'
-- and calls inviteUserByEmail, which refuses an existing account and
-- revokes the row: the same outcome as before this migration.

-- 1. Trigger: membership only; the invitation stays open until sign-in.
--    MANDATORY EXCEPTION WHEN OTHERS wrapper per root CLAUDE.md §6.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.memberships (user_id, publication_id, role)
  select NEW.id, publication_id, role
    from public.invitations
   where email = lower(NEW.email)
     and accepted_at is null
     and revoked_at is null
     and expires_at > now()
  on conflict (user_id, publication_id) do nothing;

  return NEW;
exception when others then
  raise warning 'handle_new_auth_user: failed for user_id=%, email=%, error=%',
    NEW.id, NEW.email, SQLERRM;
  return NEW;
end;
$$;

-- 2. Sign-in resolution. Self-scoped per root CLAUDE.md §6: no parameters,
--    every read and write bounded to auth.uid(), returns a count only.
--    Returns the number of invitations marked accepted.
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

  insert into public.memberships (user_id, publication_id, role)
  select caller_uid, publication_id, role
    from public.invitations
   where email = caller_email
     and accepted_at is null
     and revoked_at is null
     and expires_at > now()
  on conflict (user_id, publication_id) do nothing;

  -- Any open invitation the caller now holds a membership for is accepted,
  -- including one that expired after the trigger created the membership.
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

-- 3. Invite pre-flight. Service-role only (grant unchanged).
create or replace function public.check_invite_conflicts(
  p_email text,
  p_publication_id uuid
)
returns text
language sql
security definer
set search_path = public, auth
as $$
  select case
    when exists (
      select 1
        from public.invitations
       where email = lower(p_email)
         and publication_id = p_publication_id
         and accepted_at is null
         and revoked_at is null
         and expires_at > now()
    ) then 'invitation_pending'
    when exists (
      select 1
        from public.memberships m
        join auth.users u on u.id = m.user_id
       where lower(u.email) = lower(p_email)
         and m.publication_id = p_publication_id
    ) then 'already_member'
    when exists (
      select 1 from auth.users u where lower(u.email) = lower(p_email)
    ) then 'existing_account'
    else 'ok'
  end;
$$;
