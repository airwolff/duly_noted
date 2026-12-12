-- Fail meetings stranded in an in-flight status (audit 2026-12-11 F3;
-- fix-brief A4).
--
-- Each claim RPC moves a row from its entry status to an in-flight one
-- (pending → extracting, segmenting → chaptering, summarizing →
-- summarizing_inflight, embedding → embedding_inflight) and only selects
-- the entry status. A worker killed mid-tick (deploy, OOM, Render restart)
-- left the row in-flight forever with no last_error; meeting 74f94b16 sat
-- in `extracting` from 2026-10-31. `transcribing` waits on the AssemblyAI
-- webhook, which can also never arrive.
--
-- This marks such rows `failed` with a last_error naming the status, so
-- they show up like any other failure. Recovery stays a manual reset
-- (CLAUDE.md §7: no automatic retry).
--
-- The worker calls it between ticks. Its loop is sequential, so its own
-- work is never in flight then; the age windows protect a second instance
-- that is still finishing a tick during a deploy overlap. updated_at is
-- bumped by the meetings_set_updated_at trigger on every status change.
--
-- Service-role only (worker), SECURITY DEFINER like the other worker RPCs.
-- Additive: nothing calls it until the worker that does is deployed.

create or replace function public.reap_stale_meetings(
  p_inflight_minutes int default 60,
  p_transcribing_hours int default 12
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  reaped int;
begin
  update public.meetings
     set last_error = format(
           'stale: no progress in %s since %s (worker interrupted or callback lost); reset manually',
           status, updated_at
         ),
         status = 'failed',
         failed_at = now()
   where (
           status in ('extracting', 'chaptering', 'summarizing_inflight', 'embedding_inflight')
           and updated_at < now() - make_interval(mins => p_inflight_minutes)
         )
      or (
           status = 'transcribing'
           and updated_at < now() - make_interval(hours => p_transcribing_hours)
         );

  get diagnostics reaped = row_count;
  return reaped;
end;
$$;

revoke all on function public.reap_stale_meetings(int, int) from public, anon, authenticated;
grant execute on function public.reap_stale_meetings(int, int) to service_role;
