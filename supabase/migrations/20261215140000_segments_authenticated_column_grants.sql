-- Signed-in users read segments through the same column-scoped grant as anon
-- (audit 2026-12-11 F10, extended to segments).
--
-- 20261212130000 left authenticated with table-wide SELECT on segments on
-- the premise that anon already read every reader column there. Then
-- 20261215120000 added segments.transcript_text, each agenda item's full
-- transcript text. It is outside anon's grant, but table-wide SELECT gave it
-- to every signed-in user, member or not, for every row RLS shows them. A
-- signed-in reader should see no more than a signed-out one (SPEC, ADR 0027).
--
-- The column list is anon's (20260808214500 plus search_tsv and embedding
-- from 20261031120000), so search_segments, which is SECURITY INVOKER, still
-- reads what it needs. apps/web selects only these columns, so this is safe
-- to apply ahead of any code change. service_role is untouched, so the worker,
-- cron and Edge Functions are unaffected.
--
-- Revoking table-level SELECT also clears column-level SELECT, so revoke
-- first and grant the columns after.
revoke select on public.segments from authenticated;
grant select (
  id, meeting_id, sequence_order, marker_type, title, description,
  start_time_seconds, end_time_seconds, transcript_excerpt, created_at,
  updated_at, search_tsv, embedding
) on public.segments to authenticated;
