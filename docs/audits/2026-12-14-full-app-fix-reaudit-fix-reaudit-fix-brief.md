# Fix Brief: second re-audit of the full-app fixes

- **Source audit:** `docs/audits/2026-12-14-full-app-fix-reaudit-fix-reaudit.md`
- **Triage date:** 2026-12-14
- **Triaged by:** Andy, in Claude Code. He asked for F-NIT-1 to be fixed, and left Q1 to Claude
  ("Q1, your call, let's make it make more sense"). The Q1 decision below is Claude's, made on that
  delegation.

## Outcome summary

- **Triaged:** 1 finding, 1 question.
- **Fix now:** Q1 and F-NIT-1, in one PR. It holds a migration, so merge it alone (B12 / F4).
- **Wont-fix:** none. No registry entries.

---

## Q1 decision: an invitation gives access until it is cancelled

**The problem.** The two kinds of invitation treat expiry differently:
- **New account:** the trigger creates the membership at invite time, so expiry never limits
  access. SPEC.md:890 says so.
- **Existing account:** `resolve_pending_invitations()` creates the membership at the person's next
  sign-in, but only while `expires_at > now()`. If they sign in after 7 days they get nothing. The
  row stays open, sits under "Invited, not signed in yet" though they signed in, and Cancel refuses
  it as "already signed in". The audit has the full trace.

The page's "Link expires/expired <date>" column also shows the 7-day `expires_at`. That date isn't
the email link's lifetime: Supabase's email-link (OTP) expiry sets that, and it can't exceed a day.
For an existing account no link is sent at all.

**The decision.** Make the rule the same for both kinds, with the new-account behavior as the
model: **an invitation gives the person access until an admin cancels it.**
- A new account gets its membership when it is created at invite time (unchanged).
- An existing account gets it at its next sign-in, however long after (changed: the 7-day cut-off
  goes).

The invitation leaves the pending list at the person's first sign-in after it. Until then the admin
can cancel it, which takes the access back.

**What `expires_at` still does.** It only decides when a duplicate invite stops counting as
`invitation_pending` in the `invite-user` pre-flight. The account-creation trigger also still checks
it. It fires at invite time in practice, and `resolve_pending_invitations()` applies any invitation
it skipped at the next sign-in. The column stays: dropping it is a schema change with no payoff.

**Why this one:**
- **Fewer differences:** it removes the only difference between the two kinds.
- **Every visible statement becomes true:**
  - Everyone in "Invited, not signed in yet" really hasn't signed in.
  - Cancel works on every row.
  - "They've already signed in" appears only when cancelling would take away access in use.
- **The admin keeps control:** #61 made every outstanding invitation visible and cancellable, which
  was the control the 7-day cut-off stood in for.

**Rejected alternatives:**
- **Lapse expired invitations at sign-in** (revoke them in `resolve_pending_invitations()`).
  Expiry would then mean something for existing accounts only. The row would vanish from the list
  with no sign that it lapsed, and the person would get nothing.
- **Only let Cancel through when there's no membership.** That frees the stuck row, but the list
  would still claim a signed-in person hasn't signed in.

---

## Fix items

### A1 · Q1 · Migration: `resolve_pending_invitations()` applies expired invitations

**What:** add a new migration. It re-creates `public.resolve_pending_invitations()` from
`20261212120000` with `and expires_at > now()` removed from the membership insert. Nothing else in
the function changes. It is still `security definer`, with `search_path = public, auth`. It reads
the caller's email from `auth.users`, is bounded to `auth.uid()` and returns an int. The grants stay
as they are, and the function still meets CLAUDE.md §6's self-scoped exception.

**Backwards compatibility:** `create or replace`. No signature change and no caller changes.

### A2 · Q1 · Same migration: `cancel_invitation()` refuses only when access is in use

**What:** re-create `public.cancel_invitation()` from `20261214120000` so that it refuses
(`already_signed_in`) only when:
- the invitation is accepted, or
- the invitee has signed in since it was created **and** holds a membership in its publication.

A signed-in invitee with no membership there has nothing to lose, so the invitation is simply
revoked. That covers an existing account whose sign-in hasn't run `resolve_pending_invitations()`
yet. Everything else stays: the lock, the not_found path, the membership delete, `delete_account`,
the grants and the return shape.

### A3 · Q1 · DB tests

Add these tests to `packages/db/src/invitations.test.ts`:
- **Late sign-in:** an existing account invited, the invitation expired, then a sign-in. `resolve_pending_invitations()` creates the
  membership and marks the invitation accepted.
- **No membership:** `cancel_invitation` on an invitation whose invitee signed in after it but
  holds no membership. Expect `cancelled`, the invitation revoked, and `delete_account: false`.

Keep the existing "refuses once the invitee has signed in since the invitation" test; that invitee
holds the trigger's membership.

### A4 · Q1 · Members page: drop the "Link" column

**What:** remove the "Link" column and its `expires_at` read from
`apps/web/src/app/[publication]/admin/members/page.tsx`, and update the comment above the query.
Keep the heading, the invited date and the Cancel button.

### A5 · F-NIT-1 · Cancel button: drop the dead `detail`

**What:** remove `detail?: string` and the `body.detail` ternary from `cancel-invitation-button.tsx`.
The function never returns `detail`.

### B · Docs (same PR)

- **SPEC.md:684:** the "open" definition. Pending means `accepted_at` and `revoked_at` are both
  null. `expires_at` affects only the invite pre-flight and the trigger.
- **SPEC.md, the `resolve_pending_invitations()` section:** it applies every pending invitation for
  the caller, expired or not.
- **SPEC.md:890:** the lifecycle paragraph. An invitation gives access until cancelled; the list
  shows invitations not yet signed into.
- **SPEC.md:901:** the table columns, without the link status.
- **SPEC.md, the Cancelling paragraph and the `cancel-invitation` step 4:** the refined refusal.
- **ADR 0023:** a new amendment for this decision.
