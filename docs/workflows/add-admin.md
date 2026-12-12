# Adding a publication admin

How to make someone an admin of a publication when nobody who could invite
them through the app is an admin yet: the first admin, or a replacement if
every admin has left. Once a publication has an admin, use the app instead:
**Admin** in the reader header → invite form → role `admin`.

This is the bootstrap path from SPEC ("Bootstrap and edge cases") and ADR
0023, done entirely in the Supabase dashboard, so no service-role key leaves
the dashboard. It goes through `invitations` like every other invite: no
direct `memberships` insert.

**Already a member with another role?** The invitation path won't change an
existing membership (it inserts with `on conflict do nothing`). Change the
role directly in the SQL Editor instead, and skip the steps below:

```sql
update public.memberships m set role = 'admin'
from auth.users u, public.publications p
where m.user_id = u.id and m.publication_id = p.id
  and u.email = lower('person@example.com') and p.slug = 'demo'
returning m.user_id, m.role;
```

## 1. Create the invitation

Supabase dashboard → the project → **SQL Editor** → **New query**. Replace
the email and slug, then **Run**:

```sql
insert into public.invitations (email, publication_id, role, invited_by_user_id)
select lower('person@example.com'), id, 'admin', null
from public.publications
where slug = 'demo'
returning id, email, role, expires_at;
```

Expect one row back. Zero rows means the slug is wrong. A unique-violation
error means an open invitation for that email already exists: check it with
`select * from public.invitations where email = lower('person@example.com');`.

## 2. Give them an account

Check **Authentication** → **Users** for the email.

- **Not there:** click **Add user** → **Send invitation**, enter the same
  email, and send. Creating the user fires the `on_auth_user_created`
  trigger, which turns the invitation into an admin membership straight away.
  This works with "Allow new users to sign up" off.
- **Already there:** nothing to send. When they sign in,
  `resolve_pending_invitations()` runs and creates the membership.

The admin page's invite form does this choice for you: it emails new people
and, for an email that already has an account, records the invitation
without emailing.

## 3. They sign in

If they got an invite email, clicking it signs them in and opens "Set your
password". Otherwise (an existing user, or the invite link didn't work) they
go to `/login`, click **Email me a sign-in link**, and set a password on the
page the link opens. After that they sign in with email and password. The
reader header shows **Admin**.

## 4. Check

In the SQL Editor:

```sql
select u.email, m.role, p.slug
from public.memberships m
join auth.users u on u.id = m.user_id
join public.publications p on p.id = m.publication_id
where u.email = lower('person@example.com');
```

Expect one row with role `admin`. The invitation's `accepted_at` is set once
they have signed in. Until then it is empty, and the admin page lists them
under "Invited, not signed in yet".

## Removing an admin

No UI at v1 (Backlog B4). In the SQL Editor, `delete from public.memberships`
for that `user_id` and `publication_id`. Deleting the user under
**Authentication** → **Users** also removes their memberships.
