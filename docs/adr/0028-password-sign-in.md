# 0028. Password sign-in, with the email link as the fallback

Date: 2026-12-11
Status: Accepted (amends the Stage 7 auth decision: "magic link only, no
passwords, no OAuth at v1")

## Context

Sign-in was email-link only. Andy found it clunky: every new browser or
device means a trip to the inbox, and the "Send magic link" button didn't
read as the way to log in. Editors use the tool daily, and they expect a
password.

Two constraints stay in place. Accounts are invite-only (closed sign-up,
ADR 0023 and SPEC "Closed signup posture"). And no new service or cost:
the Supabase plan is Free, so leaked-password protection (Pro) isn't
available.

## Considered options

- **Keep email links only.** No work, but the clunkiness Andy reported stays.
- **Passwords only.** Removes the inbox trip entirely, but needs a separate
  reset flow and still sends email for invites and resets.
- **Passwords first, with the email link as the fallback.** Sign in with a
  password. "Email me a sign-in link" covers a forgotten or never-set
  password and lands on a set-password page.
- **OAuth (Google).** Adds a provider and consent screens. Out of v1 scope.

## Decision

Passwords first, with the email link as the fallback. Supabase email and
password sign-in, no new dependency.

- **`/login`:** `signInWithPassword`. "Email me a sign-in link" is the
  existing `signInWithOtp` (PKCE, `shouldCreateUser: false`) flow,
  redirecting to `/account/password`.
- **`/account/password`:** a signed-in user sets or changes their password
  (`updateUser`). It's linked from the reader header ("Password"). It has a
  "Skip for now" link.
- **Invites:** the invite email (`inviteUserByEmail`, admin-initiated, so
  the implicit flow) lands on the Site URL with the session in the URL
  fragment. `AuthHashHandler` (root layout, client) sets the session and
  sends `type=invite`/`recovery` links to `/account/password`. Before this,
  the server-only pages ignored the fragment, so invite links likely never
  signed anyone in.
- **Minimum length 10:** set in Supabase Auth (cloud dashboard; local
  `config.toml`) and checked in the form (`MIN_PASSWORD_LENGTH`).
- **Unchanged:** sign-ups stay closed. A wrong password and an unknown email
  return the same "Invalid login credentials" message, so the password form
  doesn't reveal who has an account.

## Consequences

- **Supabase stores and rate-limits passwords.** We hold no password data.
- **Existing users have no password until they set one.** They use the
  email link once, then set a password on the page it lands on.
- **No leaked-password check** while on the Free plan. Revisit if the plan
  moves to Pro.
- **"Secure password change" stays off** (the Supabase default): a signed-in
  session can change its password without re-entering the old one. That
  matches the email-link fallback, which also signs in without a password.
- **The email-link path still reveals whether an account exists** ("not
  recognized"). This was already true before passwords, and it's acceptable
  for an invite-only newsroom tool.
