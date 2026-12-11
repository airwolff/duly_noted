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
--   functions  EXECUTE for postgres only (not PUBLIC or the API roles)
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

alter default privileges for role postgres in schema public
  revoke execute on functions
  from public, anon, authenticated, service_role;
