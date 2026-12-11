# 0027. Signed-in readers see public publications

Date: 2026-12-11
Status: Accepted (amends ADR 0024)

## Context

ADR 0024 added `public_read` with anon SELECT policies that "mirror the
authenticated ones with the membership predicate swapped for the flag". It
granted them to anon only. The result: a signed-in user who isn't a member
of a public publication sees none of it. That's less than a signed-out
visitor, who sees all of it. The root route was written expecting the
opposite: a signed-in user with no membership "get[s] the same public view
anyone else does". Instead they hit the no-access empty state.

The gap surfaced in B7's tenant-isolation tests (2026-12-11), which pinned
the behavior until it was decided.

## Decision

Extend the four `public_read` policies (publications, towns, boards,
meetings) to `authenticated` as well as `anon`, in place, and rename them
without "anon". A signed-in user reads what their memberships allow, plus
every public publication. Segments follow meetings through the existing
authenticated segments policy. Decided by Andy, 2026-12-11.

## Consequences

- **Hiding public content from signed-in users protected nothing**, because
  anyone can sign out to see it. Removing the restriction removes a dead end
  without exposing anything new.
- **Members of a private publication are unaffected.** Private publications
  stay invisible to non-members, signed in or not.
- **`search_segments` results include public publications for signed-in
  users too.** The search route doesn't filter by the URL's publication
  (true for anon already). With one configured tenant this has no effect.
  It becomes a UI question, not an access one, if a second tenant ever
  exists.
