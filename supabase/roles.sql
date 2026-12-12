-- Local stack only. The Supabase CLI applies this file before migrations on
-- `supabase start` and `supabase db reset`; it never reaches the cloud
-- project (migrations do that, through CI).
--
-- It makes the local default privileges for objects that `postgres` creates
-- in `public` match the cloud project's, as read from pg_default_acl on
-- 2026-12-11 (B7):
--   tables     anon, authenticated, service_role: Dxtm only (TRUNCATE,
--              REFERENCES, TRIGGER, MAINTAIN), no SELECT/INSERT/UPDATE/DELETE
--   sequences  anon, authenticated, service_role: UPDATE only
--   functions  no EXECUTE for the API roles in the public-schema entry
--
-- PUBLIC is different. Postgres grants EXECUTE on new functions to PUBLIC
-- by a built-in global default, and a per-schema entry like the one below
-- cannot revoke a global default, so its `from public` does nothing.
-- Assume cloud is the same (only its public-schema entry has been read), so
-- every function that must not be callable has to `revoke ... from public`
-- itself in its migration (they all do).
-- The CI db-tests job checks the outcome: no SECURITY DEFINER function in
-- public is executable by anon or authenticated unless allowlisted (audit
-- 2026-12-11 F13).
-- The CLI image's defaults grant those roles everything, so without this
-- file every table is readable and writable by anon locally. Tests then pass
-- where cloud would refuse (a missing GRANT goes unnoticed) and fail where
-- cloud's column-scoped grants (ADR 0024) hold. CI checks the result in the
-- db-tests job.

alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables
  from anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  revoke select, usage on sequences
  from anon, authenticated, service_role;

-- `public` is listed for clarity only; see the note above.
alter default privileges for role postgres in schema public
  revoke execute on functions
  from public, anon, authenticated, service_role;
