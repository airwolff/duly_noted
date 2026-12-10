-- Town Hall Streams (THS) as a second video source — expand step (ADR 0026).
--
-- Adds a per-meeting source discriminator and the THS identity columns,
-- relaxes meetings.youtube_id to nullable, and introduces
-- claim_pending_meeting_v2() for source-aware workers.
--
-- Backwards-compatible with the previously deployed worker, cron and web
-- (CLAUDE.md §6):
--   * every new column is nullable or has a constant default; existing rows
--     are all YouTube rows and satisfy the new CHECK constraints as-is;
--   * the running cron inserts YouTube rows without naming `source`, so the
--     'youtube' default keeps them valid;
--   * the legacy claim_pending_meeting() keeps its signature, security mode
--     and grants, and now claims only source = 'youtube' rows, so a worker
--     built before the THS code can never claim a THS row it cannot extract;
--   * claim_pending_meeting_v2() is new, so nothing running calls it yet.
-- The contract step (dropping claim_pending_meeting()) ships in a later
-- migration, once the deployed worker build calls v2.
--
-- No towns or boards rows here: THS boards are data, applied by hand.

-- ---------------------------------------------------------------------------
-- boards
-- ---------------------------------------------------------------------------

alter table public.boards
  add column ths_location_id int;

alter table public.boards
  add constraint boards_ths_location_id_positive
  check (ths_location_id is null or ths_location_id > 0);

-- A board is fed by one source. Both null is allowed (a board catalogued
-- before its source is known, as YouTube boards already permit).
alter table public.boards
  add constraint boards_single_source
  check (youtube_channel_id is null or ths_location_id is null);

comment on column public.boards.ths_location_id is
  'Town Hall Streams location id; the archive page is townhallstreams.com/town.php?id=<ths_location_id>. Null for non-THS boards.';

-- ---------------------------------------------------------------------------
-- meetings
-- ---------------------------------------------------------------------------

-- Text plus CHECK rather than a Postgres enum: the TS side is a string-literal
-- union either way, and adding a source later is a constraint swap instead of
-- ALTER TYPE. A constant default is metadata-only on Postgres 11+.
alter table public.meetings
  add column source text not null default 'youtube';

alter table public.meetings
  add constraint meetings_source_check
  check (source in ('youtube', 'ths'));

alter table public.meetings
  add column ths_location_id int,
  add column ths_stream_id int,
  add column ths_hls_url text;

-- The THS meeting page, derived like boards.uploads_playlist_id. The ::text
-- casts keep the expression immutable, which generated columns require.
alter table public.meetings
  add column ths_page_url text generated always as (
    case
      when ths_location_id is not null and ths_stream_id is not null
        then 'https://townhallstreams.com/stream.php?location_id='
          || ths_location_id::text || '&id=' || ths_stream_id::text
    end
  ) stored;

alter table public.meetings
  alter column youtube_id drop not null;

alter table public.meetings
  add constraint meetings_source_ids
  check (
    (
      source = 'youtube'
      and youtube_id is not null
      and ths_location_id is null
      and ths_stream_id is null
      and ths_hls_url is null
    )
    or (
      source = 'ths'
      and youtube_id is null
      and ths_location_id is not null
      and ths_stream_id is not null
      and ths_hls_url is not null
    )
  );

-- Per-source identity. meetings_youtube_id_unique stays for YouTube rows;
-- NULLs are distinct, so the two keys never collide.
alter table public.meetings
  add constraint meetings_ths_stream_unique
  unique (ths_location_id, ths_stream_id);

comment on column public.meetings.source is
  'Video source: youtube | ths. Decides which identity columns are set (meetings_source_ids).';
comment on column public.meetings.ths_hls_url is
  'Scraped THS master playlist URL (…/playlist.m3u8). Contains a random component, so it cannot be constructed; the worker re-scrapes ths_page_url once on 404.';

-- ---------------------------------------------------------------------------
-- Claim RPCs
-- ---------------------------------------------------------------------------

-- Legacy claim: same signature, now YouTube-only. CREATE OR REPLACE keeps the
-- existing REVOKE/GRANT.
create or replace function public.claim_pending_meeting()
returns table (
  id uuid,
  board_id uuid,
  youtube_id text,
  title text,
  duration_seconds int
)
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed_id uuid;
begin
  select m.id into claimed_id
    from public.meetings m
   where m.status = 'pending'
     and m.source = 'youtube'
   order by m.created_at asc
   for update skip locked
   limit 1;

  if claimed_id is null then
    return;
  end if;

  return query
  update public.meetings m
     set status = 'extracting'
   where m.id = claimed_id
   returning m.id, m.board_id, m.youtube_id, m.title, m.duration_seconds;
end;
$$;

-- Source-aware claim. A new function rather than a changed one: Postgres
-- cannot alter a RETURNS TABLE shape in place, and a drop-and-recreate would
-- remove the function the running worker calls.
create function public.claim_pending_meeting_v2()
returns table (
  id uuid,
  board_id uuid,
  source text,
  youtube_id text,
  ths_hls_url text,
  ths_page_url text,
  title text,
  duration_seconds int
)
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed_id uuid;
begin
  select m.id into claimed_id
    from public.meetings m
   where m.status = 'pending'
   order by m.created_at asc
   for update skip locked
   limit 1;

  if claimed_id is null then
    return;
  end if;

  return query
  update public.meetings m
     set status = 'extracting'
   where m.id = claimed_id
   returning m.id, m.board_id, m.source, m.youtube_id, m.ths_hls_url,
             m.ths_page_url, m.title, m.duration_seconds;
end;
$$;

-- Worker-only (SECURITY DEFINER). Revoked from anon and authenticated by name
-- as well as from PUBLIC: Supabase's default privileges can grant EXECUTE on
-- new public functions to those roles directly, and a PUBLIC revoke does not
-- remove a direct grant. Applied to the legacy claim too since this migration
-- reissues it; a no-op where no such grant exists.
revoke all on function public.claim_pending_meeting_v2() from public, anon, authenticated;
grant execute on function public.claim_pending_meeting_v2() to service_role;

revoke all on function public.claim_pending_meeting() from public, anon, authenticated;
grant execute on function public.claim_pending_meeting() to service_role;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

-- The reader needs the source and the THS playback/page URLs. anon reads
-- meetings through column-scoped grants (ADR 0024); ths_location_id and
-- ths_stream_id stay internal because ths_page_url already carries them.
-- authenticated holds table-level SELECT on meetings and service_role holds
-- ALL, and both cover new columns, so neither needs a change.
grant select (source, ths_hls_url, ths_page_url)
  on public.meetings to anon;
