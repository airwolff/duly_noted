-- Slice 2 seed. Idempotent: every INSERT uses ON CONFLICT against an actual
-- unique constraint, foreign keys resolve via slug subqueries (never inline
-- UUIDs), and parent rows are inserted before child rows so reseeding cannot
-- produce duplicates or FK failures.

insert into public.publications (slug, name)
values ('demo', 'Duly Noted Demo')
on conflict (slug) do nothing;

insert into public.towns (publication_id, slug, name)
select p.id, 'lincolnville', 'Lincolnville'
  from public.publications p
 where p.slug = 'demo'
on conflict (publication_id, slug) do nothing;

insert into public.boards (
  town_id,
  slug,
  name,
  youtube_channel_id,
  title_pattern,
  min_duration_seconds
)
select
  t.id,
  'select-board',
  'Select Board',
  'UC1QHI-zQvIIkptXJsupfTZg',
  'select board',
  600
  from public.towns t
  join public.publications p on p.id = t.publication_id
 where t.slug = 'lincolnville'
   and p.slug = 'demo'
on conflict (town_id, slug) do nothing;

-- Smoke-test row that bypasses cron discovery: status='pending' so the worker
-- picks it up immediately on its next poll tick.
insert into public.meetings (board_id, youtube_id, status, title)
select b.id, 'vWsJcTssN9s', 'pending', 'Lincolnville Select Board Meeting'
  from public.boards b
  join public.towns t on t.id = b.town_id
  join public.publications p on p.id = t.publication_id
 where b.slug = 'select-board'
   and t.slug = 'lincolnville'
   and p.slug = 'demo'
on conflict (youtube_id) do nothing;

-- TEST-ONLY helper for packages/db/src/invitations.test.ts: lets the
-- trigger-wrapper test temporarily replace handle_new_auth_user with a
-- force-throwing version to verify the EXCEPTION WHEN OTHERS wrapper
-- keeps signup signup-safe. Lives in seed.sql (NOT migrations) so it
-- never reaches the cloud project. Granted only to service_role.
create or replace function public.exec_sql_unsafe(sql text) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  execute sql;
end;
$$;
revoke all on function public.exec_sql_unsafe(text) from public;
grant execute on function public.exec_sql_unsafe(text) to service_role;

-- TEST-ONLY companion to exec_sql_unsafe that returns rows, as a jsonb array
-- of objects. The database integration tests build fixtures and read
-- trigger results with these two helpers (packages/db/src/test-sql.ts),
-- because service_role holds only the grants it holds in cloud: no INSERT on
-- publications/towns/boards and no access to memberships. Local stacks only;
-- granted only to service_role.
create or replace function public.query_sql_unsafe(sql text) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  execute format('select coalesce(jsonb_agg(t), ''[]''::jsonb) from (%s) t', sql)
    into result;
  return result;
end;
$$;
revoke all on function public.query_sql_unsafe(text) from public;
grant execute on function public.query_sql_unsafe(text) to service_role;
