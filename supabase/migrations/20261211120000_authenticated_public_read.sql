-- Signed-in readers see public publications (ADR 0027, amends ADR 0024).
--
-- ADR 0024's public_read policies were granted to anon only, so a signed-in
-- user who isn't a member of a public publication saw none of it: less than
-- a signed-out visitor. The root route already expects otherwise (a signed-in
-- user with no membership falls through to the public publication) and got
-- the no-access empty state instead.
--
-- Extend the four public_read policies to authenticated, in place, and drop
-- "anon" from their names. RLS policies are permissive and OR'd, so a
-- signed-in user now reads (membership) OR (public_read); members are
-- unaffected. segments needs no change: "authenticated read segments via
-- meeting" already follows whichever meetings the caller can read.
--
-- Grants: authenticated already holds table-level SELECT on all four tables
-- and EXECUTE on search_segments. Additive (widens reads only), so it is safe
-- against the running worker, which reads as service_role.

alter policy "anon read public publications"
  on public.publications to anon, authenticated;
alter policy "anon read public publications"
  on public.publications rename to "read public publications";

alter policy "anon read towns of public publications"
  on public.towns to anon, authenticated;
alter policy "anon read towns of public publications"
  on public.towns rename to "read towns of public publications";

alter policy "anon read boards of public publications"
  on public.boards to anon, authenticated;
alter policy "anon read boards of public publications"
  on public.boards rename to "read boards of public publications";

alter policy "anon read published meetings of public publications"
  on public.meetings to anon, authenticated;
alter policy "anon read published meetings of public publications"
  on public.meetings rename to "read published meetings of public publications";
