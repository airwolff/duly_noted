-- Signed-in users read meetings and boards through the same column-scoped
-- grants as anon (audit 2026-12-11 F10; fix-brief A11), and the scaffold
-- health table loses its leftover API-role access (F17; A17).
--
-- ADR 0027 let signed-in non-members read public_read publications, but
-- authenticated still held table-wide SELECT on meetings and boards, so
-- those users could read pipeline internals anon cannot: storage paths,
-- vendor ids, error text and boards' ingestion settings.
--
-- Every column apps/web, search_segments and the RLS policies read is in
-- anon's set (20260808214500, 20261202120000). publications, towns and
-- segments already give anon every column, so they keep their table-wide
-- authenticated grants. service_role is untouched, so the worker, cron and
-- Edge Functions are unaffected; the deployed web app selects only granted
-- columns, so this is safe to apply ahead of any code change.

-- Revoking table-level SELECT also clears column-level SELECT, so revoke
-- first and grant the columns after.
revoke select on public.meetings from authenticated;
grant select (
  id, board_id, status, title, meeting_date, summary, summary_generated_at,
  duration_seconds, youtube_id, created_at, updated_at,
  source, ths_hls_url, ths_page_url
) on public.meetings to authenticated;

revoke select on public.boards from authenticated;
grant select (id, town_id, slug, name, created_at)
  on public.boards to authenticated;

-- _scaffold_health was the Slice 0 connectivity probe. Only the worker's
-- boot check reads it, as service_role (which bypasses RLS and keeps its
-- grant).
drop policy if exists "anon can read scaffold health" on public._scaffold_health;
revoke select on public._scaffold_health from anon, authenticated;
