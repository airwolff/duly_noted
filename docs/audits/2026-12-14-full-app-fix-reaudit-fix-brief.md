# Fix Brief: full-app fix re-audit

- **Source audit:** `docs/audits/2026-12-14-full-app-fix-reaudit.md`
- **Triage date:** 2026-12-14
- **Triaged by:** Andy, in Claude Code. Explicit decisions on Q1 and Q3. Everything else follows
  Claude's recommended defaults, which Andy approved ("apply the defaults").

## Outcome summary

- **Triaged:** all 4 findings and 6 questions.
- **Fix now:**
  - **PR 1:** F1, F-NIT-1 and Q2 (code and config).
  - **PR 2:** Q3, as a scope expansion of Backlog B4b (see the next section), with Q4 folded into
    its docs.
  - **Docs:** F-NIT-2, F-NIT-3, Q5 and Q6, in PR 2's docs pass.
- **Ratified as built:** Q1. No code change.
- **Wont-fix:** none. No registry entries.

**Delivery:** PR 1 first, because F1 is a security regression on the live sign-in path. PR 2 holds a
migration, so merge it alone (B12 / F4).

---

## Scope expansion: Backlog B4b, "revoke pending invitation UI"

CLAUDE.md §7 (root CLAUDE.md:200) says not to extend the Slice 7 admin surface beyond invite plus
the pending list "without ratifying scope against the narrowed Backlog B4". This is that
ratification.

**What moves:**
- **Pulled forward:** one B4b residual, "revoke pending invitation UI" (SPEC.md:900, :1093), shipped
  here as **Cancel invitation**.
- **Trigger:** SPEC.md:1097 (b), "the residual admin surfaces become friction operationally …
  revoke-resend tooling". Since A10, an expired invitation is a member who never signed in. The
  admin can't see them, can't re-invite them (409 `already_member`), and can't remove them without
  SQL.
- **Still deferred in B4b:**
  - member list view
  - role change UI
  - member removal UI for people who have signed in
  - resend invitation UI
  - audit log view

**Decision (Andy, 2026-12-14):** "show expired with a way to delete", written in as a B4 expansion.

---

## Work stream A: code and config

### PR 1: redirect regression and build/CI hygiene (F1, F-NIT-1, Q2)

#### A5: Close the dot-segment redirect (F1)

**File:** `apps/web/src/lib/redirect-to.ts`

**Decision:** Fix.

**CC instructions:**
- After the origin check (redirect-to.ts:34), return `/` if the normalized `url.pathname` starts
  with `//`. Keep returning `pathname + search + hash`, so other dot segments still normalize
  same-origin.
- Add tests to `redirect-to.test.ts`, each expecting `/`:
  - `/..//evil.com`
  - `/.//evil.com`
  - `/a/..//evil.com`
  - `/%2e%2e//evil.com`
  - `/%2e//evil.com`
- Keep every existing case passing.
- Callers need no change:
  - `login/page.tsx:36`
  - `auth/callback/route.ts:31`
  - `account/password/page.tsx:15`

#### A6: `prepare` builds without tests (F-NIT-1)

**Files:** `packages/db/package.json:24`, `packages/shared/package.json:16`

**Decision:** Fix. Change both to `"prepare": "tsc -p tsconfig.build.json"`. To confirm, delete the
local `packages/*/dist`, run `pnpm install`, and check that `find packages/*/dist -name '*.test.js'`
prints nothing.

#### A7: Main-only manual deploy (Q2)

**File:** `.github/workflows/deploy-functions.yml:20`

**Decision:** Fix. Restrict the dispatch path to main:
`if: (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || github.event.workflow_run.conclusion == 'success'`.
Keep the `:6` comment, and keep the `functions-deploy-coverage` grep passing.

**Merge PR 1 first.** It has no migration.

### PR 2: Cancel invitation (Q3)

#### A1: The pending list shows every invitation not yet signed in, expired included

**File:** `apps/web/src/app/[publication]/admin/members/page.tsx`

**CC instructions:**
- Drop `.gt('expires_at', nowIso)` from the query (page.tsx:40). Keep `accepted_at is null` and
  `revoked_at is null`.
- Replace the "Expires" column with a status column:
  - "Link expires `<date>`" while `expires_at` is in the future
  - "Link expired `<date>`" once it has passed

  An expired row still means the person has access and can sign in with "Email me a sign-in link".
- Add a "Cancel" button per row (A2).
- Keep the empty-state copy ("Everyone invited has signed in."). It becomes true once expired rows
  are listed.

#### A2: `cancel-invitation` Edge Function

**Files:** new `supabase/functions/cancel-invitation/` (`index.ts`, `handler.ts`, `handler.test.ts`,
`deno.json`), `supabase/config.toml`, `.github/workflows/deploy-functions.yml`, and a new migration.

**What cancelling means:** undo the invitation completely, so that a later invite to the same email
starts clean and sends a working email.
- **The invitation:** marked revoked (`revoked_at = now()`).
- **The membership** in the invitation's publication: removed.
- **The auth account:** deleted only if it has never signed in (`last_sign_in_at is null`) and has
  no membership or open invitation left anywhere. Otherwise it stays: an account that existed before
  the invite (`existing_account`) is never deleted for having been invited.

**Refusals:**
- **Already signed in:** if the invitee has signed in (`accepted_at` set, or `last_sign_in_at` not
  null), return 409 `already_signed_in`. Removing a member who has signed in is still B4b.
- **Not cancellable:** if the invitation is revoked or doesn't exist, return 404 `not_found`.

**CC instructions:**
1. **Request:** `{ invitation_id: uuid }`, Zod-validated. Don't accept a `publication_id` from the
   client. Read it from the invitation row, so the admin check runs against the publication the
   invitation actually belongs to.
2. **Admin re-check:** the same pattern as invite-user (handler.ts:64-86).
   - A user-scoped client with the forwarded JWT, `getUser()` for the caller id, then
     `.eq('user_id', callerId).eq('publication_id', <invitation's>).eq('role', 'admin')`.
   - RLS is defense in depth (root CLAUDE.md §6, apps/web/CLAUDE.md §3).
   - Return 403 `forbidden` otherwise.
   - The function needs the invitation's publication before this check. Read it with the
     service-role client, and return the same 404 for "doesn't exist" and "not yours", so
     non-admins learn nothing.
3. **Database work in one transaction:** a new migration adds
   `cancel_invitation(p_invitation_id uuid) returns jsonb`. It is SECURITY DEFINER,
   `set search_path = public`, with EXECUTE revoked from public, anon and authenticated and granted
   to service_role only (the worker-RPC pattern).
   - Lock the invitation row (`for update`).
   - Re-check it is open (`accepted_at` and `revoked_at` null) and that the matching `auth.users`
     row (by lower-cased email) has `last_sign_in_at is null`.
   - Set `revoked_at`.
   - Delete the membership for `(user_id, publication_id)`.
   - Return
     `{ result: 'cancelled' | 'already_signed_in' | 'not_found', user_id, delete_account: bool }`.
     `delete_account` is true only when the account never signed in and has no remaining membership
     or open invitation.
4. **Account deletion:** if `delete_account`, call `adminClient.auth.admin.deleteUser(user_id)`.
   `memberships.user_id` cascades on delete (20260505191054_scaffold.sql:84).
   - If this call fails, log it and still return 200 `{ ok: true, account_deleted: false }`. The
     invitation and membership are already gone, and a stray account with no membership can't read
     anything beyond the public reader.
   - A re-invite then returns `existing_account` instead of sending a fresh email. Note that in the
     function header.
5. **Browser-called:** handle the CORS preflight and return CORS headers on every response, as
   invite-user does. Its header comment names the caller and explains CORS (apps/web/CLAUDE.md
   §3/§5).
6. **`supabase/config.toml`:** add `[functions.cancel-invitation]` with `verify_jwt = true`. It is
   user-facing (root CLAUDE.md §6).
7. **Deploy step:** add `supabase functions deploy cancel-invitation --use-api` to
   `.github/workflows/deploy-functions.yml` in this PR (root CLAUDE.md §6; the
   `functions-deploy-coverage` CI job enforces it).
8. **Structure:** `createHandler(deps)` in `handler.ts`, with a thin `index.ts` (root CLAUDE.md §1).
   Map `zod` to `npm:zod@3.25.76` in `deno.json`. Reuse `supabase/functions/_test/fake-supabase.ts`.
9. **Deno tests, at minimum:**
   - 401 without a JWT
   - 403 for a non-admin and for an admin of a different publication
   - 404 for an unknown or revoked invitation
   - 409 `already_signed_in`
   - the full path: RPC called, then `deleteUser` only when `delete_account`
   - `deleteUser` failure still returns 200 with `account_deleted: false`
10. **DB tests** (`packages/db/src/invitations.test.ts`), at minimum:
    - `cancel_invitation` revokes the invitation and removes the membership
    - it refuses once the invitee has signed in
    - an `existing_account` invitation leaves the account in place
    - anon and authenticated can't execute it

#### A3: Cancel button

**Files:** new `apps/web/src/app/[publication]/admin/members/cancel-invitation-button.tsx`, plus
`page.tsx`.

**CC instructions:**
- **Component:** a client component (`// client:` comment naming the interactivity). Use
  `getSupabaseBrowserClient()` and the exported URL from `lib/supabase-browser.ts` (the A19 pattern
  from the 2026-12-11 brief), then `fetch` `…/functions/v1/cancel-invitation` with the session JWT.
- **Confirm before sending:** use an inline two-step confirm ("Cancel" changes to "Confirm cancel",
  with an undo), not `window.confirm`. The message: "This removes their access. You can invite them
  again."
- **After success:** call `router.refresh()`.
- **On failure:** show the function's error and `detail`. For `already_signed_in`, show "They've
  already signed in, so the invitation can't be cancelled."

#### A4: Legacy rows (the second half of Q3)

**First:** Andy runs the read-only query from the re-audit's Q3 in the dashboard SQL editor.

**Then:**
- **Zero rows:** no backfill. Record the result in the PR description.
- **Any rows:** add a one-off migration in this PR that clears `accepted_at` on those rows. Use the
  same join, restricted to `revoked_at is null`, so they show in the list and can be cancelled.

### Delivery

- One PR, with a migration, so merge it alone (B12 / F4).
- Before merging: `pnpm -r typecheck && pnpm -r test && pnpm -r lint && pnpm format:check &&
  pnpm functions:check`.
- **Cost:** none. No new vendor or paid tier.

---

## Work stream B: docs, in PR 2

- **SPEC.md:**
  - :889 (Q4): the expired-invitation sentence. Expired rows stay listed and can be cancelled.
    Re-inviting an expired one that already produced a membership returns 409 `already_member`
    until it is cancelled. An expired one that never produced a membership is revoked when the admin
    invites again.
  - :898: drop the `expires_at > now()` filter from the described query.
  - :900 and :1093: move "revoke pending invitation UI" from deferred to shipped, as Cancel
    invitation.
  - Add `cancel-invitation` to the secrets and surfaces matrix (it holds
    `SUPABASE_SERVICE_ROLE_KEY`).
  - :1097: note that B4b trigger (b) fired for this one item.
  - :1054 (F-NIT-2): change the Failure-modes empty-state copy to "No agenda items matched. Try
    different words.", matching :1027 and `search/page.tsx:76`.
  - :197 (Q5): "Only yt-dlp and Deno are pinned (by build arg; Deno per ADR 0019)". Add Deno to the
    container list at :193-197.
  - :257 (Q6): "the master's VOD path" becomes "the THS VOD path shape". The check doesn't compare
    the chunklist URL with the master's own path.
- **Code comments (Q6):** make the same wording change in
  `packages/shared/src/ths/urls.ts:41-42` ("the same CDN host and VOD path shape") and
  `packages/shared/src/ths/playlist.ts:21-22` ("an .m3u8 with the THS VOD path shape"). Comments
  only; no behavior change.
- **ADR 0019:72 (F-NIT-3):** "retrying a blocked attempt up to 3 times" becomes "making up to 3
  attempts in all", matching `extract.ts:89` and SPEC.md:238.
- **Root CLAUDE.md:**
  - :200: "invite + pending list + cancel invitation".
  - §6: list `cancel-invitation` alongside invite-user as an admin Edge Function.
- **apps/web/CLAUDE.md §2/§3:** the members page now holds a cancel action; other admin surfaces stay
  in B4.
- **ADR 0023:** an amendment note for the invitation lifecycle's new terminal path (cancelled:
  revoked, membership removed, and the never-signed-in account deleted).

---

## Decided, no action

- **Q1 (A14 deviation):** ratified. Keep the per-migration `revoke … from public` and the CI
  `has_function_privilege` check on SECURITY DEFINER functions. No global default revoke and no
  `defaclobjtype = 'f'` check. The optional read-only `pg_default_acl` query from the re-audit can
  still settle the cloud assumption, but nothing waits on it.

## Wont-fix items

None. No registry entries come from this triage.
