---
date: 2026-12-14
scope: Re-audit of the 2026-12-14 fix-reaudit fixes (PRs #59–#61). Checks each item in docs/audits/2026-12-14-full-app-fix-reaudit-fix-brief.md, as corrected by Andy's two approved decisions, and looks for regressions
commit_range: 40b7b51..60a4e50
head_sha: 60a4e50
prior_audit: 2026-12-14-full-app-fix-reaudit.md
known_non_issues_consulted: true
audit_method: parallel-subagents-with-verification (small range, so the six passes ran as four subagents: P1 landing + SPEC, P2, P3+P5, P4+P6; one batched verifier)
passes_run: P1, P2, P3, P4, P5, P6
findings_count: 1
questions_count: 1
findings_dropped_by_verification: 3
findings_filtered_by_known_non_issues: 0
---

# Audit: re-audit of the 2026-12-14 fix-reaudit fixes

This audit covers 3 commits and 27 files (+1590 / −35):
- **#59:** the 2026-12-14 re-audit and its fix brief
- **#60:** PR 1 (F1, F-NIT-1, Q2)
- **#61:** PR 2, Cancel invitation, plus the docs pass

The four passes produced 7 raw items; merging duplicates left 5 candidates.

**Two approved corrections** to the brief (Andy, 2026-12-14) are treated as the spec here, not as
deviations:
- Cancel is refused only once the invitee has accepted or signed in *since* the invitation was
  created.
- A non-admin gets the same 404 as an unknown invitation.

**Already confirmed in production:**
- #61 deployed: CI, Migrate, and Deploy Edge Functions all green on 60a4e50, with cancel-invitation
  deployed.
- The A4 read-only query found one legacy row before the backfill. Andy then cancelled it on
  `/demo/admin/members`: the row disappeared, and the account was deleted.

**Overall:** every item in the brief landed. One NIT and one question remain.

**Model:** Opus 5.5 throughout.

## Mechanical pass results

| Check | Result |
| --- | --- |
| `pnpm -r typecheck` | pass |
| `pnpm -r lint` | pass |
| `pnpm format:check` | pass |
| `pnpm -r test` | pass: web 122, worker 74 (+2 skipped), worker-cron 71, shared 97, db 7 (+52 skipped locally) |
| CI `db-tests` (#61) | `invitations.test.ts` 15/15, including the 6 new `cancel_invitation` tests |
| `pnpm functions:check` | pass: asr-webhook 9, cancel-invitation 12, invite-user 10, search 11 |
| `pnpm -F web build` | pass. `ƒ Middleware` present |
| CI / Migrate / Deploy Edge Functions on 60a4e50 | green. The deploy log lists cancel-invitation |
| Diff | 27 files, +1590 / −35. 9 files added: 2 audit docs, 1 migration, 4 function files, button + test |
| TODO/FIXME/XXX | none |
| `console.*` outside `apps/worker*` | 7, all Edge Function structured logs (expected) |
| Hardcoded URLs (non-test) / secret-shaped strings | none |
| Files > 500 LOC | none in code. The audit docs grew by 361 and 261 |

## Fix-brief landing

| Item | Status |
| --- | --- |
| A5 (F1) dot-segment redirect | Landed. About 35 payloads fuzzed, including every listed variant, `/%2e%2e%2f%2fevil.com`, `/..///evil.com`, `/;/evil.com` and `/@evil.com`. All resolve same-origin against `https://app.example/auth/callback` |
| A6 (F-NIT-1) `prepare` | Landed. No `*.test.js` in `packages/*/dist` |
| A7 (Q2) main-only dispatch | Landed |
| A1 list shows expired | Landed. Edge case in Q1 |
| A2.1–A2.10 `cancel-invitation` | Landed with both approved corrections. Publication read from the invitation row; caller-scoped admin check with the `user_id` filter; SECURITY DEFINER with service_role EXECUTE only; `deleteUser` only on `delete_account`; CORS; `verify_jwt = true`; deploy step; handler/index split; 12 Deno and 6 DB tests |
| A3 Cancel button | Landed. The unused `detail` handling is F-NIT-1 |
| A4 legacy backfill | Landed, with two extra guards: latest row per email and publication, and no open row. These keep the open-invitation unique index from colliding |
| Work stream B (SPEC, root and apps/web CLAUDE.md incl. §7, ADR 0019, ADR 0023, THS comments) | Landed. Every doc reference resolves; no stale "three Edge Functions" or "invite + pending-list" wording remains |

## Findings

### F-NIT-1 · NIT · P4 · `apps/web/src/app/[publication]/admin/members/cancel-invitation-button.tsx:18, :89`

**Finding:** The button declares `detail?: string` and appends `body.detail` to error messages, but
the cancel-invitation function never returns a `detail` key.

**Evidence:**
- Every `jsonResponse` in `supabase/functions/cancel-invitation/handler.ts` returns only `error`,
  `ok` or `account_deleted`.
- The pattern was copied from `invite-form.tsx:22/:102`, where it is live: invite-user returns
  `detail: inviteError.message` at `handler.ts:157`.

**Verification:** Confirmed. Brief A3 asked to show "the function's error and `detail`", assuming a
`detail` the function never sends. That explains where the code came from but doesn't make it live.
The fix is to drop the field and the ternary. No runtime harm.

**Confidence:** 80

## Questions for human

### Q1 · An expired existing-account invitation, signed into late, stays listed and can't be cancelled

**Evidence (traced at HEAD):**
1. **The invite:** `check_invite_conflicts` returns `existing_account` for an email that has an
   account but no membership here. invite-user inserts the invitation and sends no email
   (`invite-user/handler.ts:111, :132-143`).
2. **The late sign-in:** if the person first signs in after `expires_at`,
   `resolve_pending_invitations` creates no membership (its insert requires `expires_at > now()`,
   `20261212120000:81-88`). It doesn't mark the invitation accepted either, because that needs a
   membership (`:92-102`). The row stays open, with no membership.
3. **The list:** `page.tsx:37-43` lists it under "Invited, not signed in yet" as "Link expired". The
   heading is now false, since they signed in, and no link was ever sent for this kind of invite.
4. **The refusal:** `cancel_invitation` sees `last_sign_in_at >= created_at`
   (`cancel_invitation.sql:91-93`) and refuses. The button says "They've already signed in, so the
   invitation can't be cancelled", and the row stays in the list. The refusal protects nothing
   here, because there is no membership to remove.
5. **Workaround:** re-invite. invite-user revokes the expired row (`:116-123`) and inserts a new
   one, which either applies at the next sign-in or can be cancelled.

**Not covered:** no DB test covers this path. SPEC.md:889 doesn't acknowledge that a signed-in
invitee can stay listed.

**Why human:** it follows the refusal rule you approved, applied literally. Any fix changes that rule
or the sign-in behavior. Options:
- **Allow cancel when the invitee holds no membership in that publication,** whatever their sign-in
  time. Cancelling then only revokes the row. This is probably the smallest correct change.
- **Have `resolve_pending_invitations` revoke** expired invitations it can't apply.
- **Accept it as rare:** it needs an existing-account invite plus a first sign-in more than 7 days
  later. Re-inviting clears it. Register it as a wont-fix.

There's no access impact either way: nobody gains or keeps access they shouldn't.

**Verification confidence:** 70 (the verifier routed it here as a decision)

## Reopen candidates

None.

## What NOT to fix (this audit)

### Intentional per CLAUDE.md, SPEC or the brief

**`cancel_invitation` is SECURITY DEFINER while called from a user-facing Edge Function** (V-2, P2).
- **The rule:** root CLAUDE.md §6's ban covers RPCs that "run as the caller so the membership-aware
  RLS policies … gate the result set". That means RPCs run with the user's JWT.
- **This RPC:** it runs only through the service-role client, after the caller-scoped admin
  re-check. That is the "Edge Function path" the same paragraph requires, and CLAUDE.md:179 now
  names cancel-invitation as following it.
- **Grants and documentation:** EXECUTE is service_role only (`20261214120000:125-126`, tested).
  SPEC.md:929 and brief A2 step 3 prescribe it. `check_invite_conflicts` has had the same shape
  since Slice 7.
- **Wording:** at most, the phrase "Worker-only RPCs … the only safe place" reads narrowly, and that
  predates this range.

### Dropped as moot or with no effect

**V-4: the backfill reopens a legacy invitation without checking that its membership still
exists** (P5).
- In theory, a hand-deleted membership plus an unexpired legacy row would be re-created at the next
  sign-in.
- The backfill has already applied, and it matched one row, which Andy has since cancelled.
- Migrations are append-only, and on a fresh reset it matches nothing.

**V-5: SPEC says `delete_account` needs "no membership or open invitation left", and SPEC.md:684
defines "open" as unexpired; the code counts unexpired and expired rows alike** (P1).
- SPEC uses "open" in both senses: the "partial unique index on open invitations" at :688 has no
  expiry predicate.
- The code takes the index's sense, which is the conservative reading: it keeps the account.
- At v1 the unique index means the check can only see other publications' rows, which don't exist.

### Seen and suppressed by the registry

None.

## Suggested fix order

1. **Q1 first,** since its decision may touch `cancel_invitation` or `resolve_pending_invitations`.
   If code changes, fold F-NIT-1 into the same PR, with a DB test for the late sign-in path and a
   SPEC.md:889 note.
2. **F-NIT-1** on its own, if Q1 is accepted as a wont-fix.

## Summary

| Category | Count |
| --- | --- |
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 0 |
| LOW | 0 |
| NIT | 1 (F-NIT-1) |
| Questions | 1 (Q1) |
| Reopen candidates | 0 |
| Dropped by verification | 3 (V-2 intentional; V-4 moot; V-5 no effect) |
| Suppressed by registry | 0 |
| Fix-brief items | all landed (A4 with two extra guards); both approved corrections in place |
