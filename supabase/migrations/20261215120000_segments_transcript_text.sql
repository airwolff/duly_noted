-- ---------------------------------------------------------------------------
-- segments.transcript_text: the full transcript of an agenda item
--
-- Why: transcript_excerpt is a short lead-in, so a word spoken later in an
-- agenda item never reached the keyword index. transcript_text holds the
-- item's whole transcript and feeds the C-weight of search_tsv.
--
-- Backwards compatibility: the column is nullable and additive. A worker
-- deployed before this change sends no transcript_text key, so
-- complete_segmentation stores null and search_tsv falls back to
-- transcript_excerpt, exactly as before. claim_embedding_meeting only adds a
-- key to the segment objects it returns; an old worker ignores it.
--
-- search_tsv is a generated column, and a generated expression cannot be
-- altered, so it is dropped and re-added (its GIN index goes with it and is
-- recreated). Dropping the column also drops its column-level grant, so the
-- anon SELECT grant from 20261031120000_anon_search_column_grants.sql is
-- re-issued here. authenticated and service_role hold table-wide grants,
-- which cover the new columns.
-- ---------------------------------------------------------------------------

alter table public.segments add column transcript_text text;

drop index if exists public.segments_search_tsv_gin_idx;
alter table public.segments drop column if exists search_tsv;

-- Weights as in 20260511184530_slice_6_search_schema.sql: title=A,
-- description=B, text=C; the C input is now the full text, else the excerpt.
alter table public.segments
  add column search_tsv tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(transcript_text, transcript_excerpt, '')), 'C')
  ) stored;

create index segments_search_tsv_gin_idx
  on public.segments
  using gin (search_tsv);

grant select (search_tsv) on public.segments to anon;

-- ---------------------------------------------------------------------------
-- complete_segmentation(meeting_id, segments_json)
--
-- As defined in 20260509200337_slice_3_segmentation_schema.sql, plus
-- transcript_text in the insert list and select.
-- ---------------------------------------------------------------------------

create or replace function public.complete_segmentation(
  p_meeting_id uuid,
  p_segments jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  updated_count int;
begin
  if jsonb_typeof(p_segments) <> 'array' then
    raise exception 'complete_segmentation: p_segments must be a jsonb array';
  end if;

  insert into public.segments (
    meeting_id,
    sequence_order,
    marker_type,
    title,
    description,
    start_time_seconds,
    end_time_seconds,
    transcript_excerpt,
    transcript_text
  )
  select
    p_meeting_id,
    (s ->> 'sequence_order')::int,
    s ->> 'marker_type',
    s ->> 'title',
    s ->> 'description',
    (s ->> 'start_time_seconds')::int,
    (s ->> 'end_time_seconds')::int,
    s ->> 'transcript_excerpt',
    s ->> 'transcript_text'
  from jsonb_array_elements(p_segments) as s;

  update public.meetings
     set status = 'summarizing'
   where id = p_meeting_id
     and status = 'chaptering';

  get diagnostics updated_count = row_count;
  if updated_count = 0 then
    raise exception 'complete_segmentation: meeting % not in chaptering state', p_meeting_id;
  end if;
end;
$$;

revoke all on function public.complete_segmentation(uuid, jsonb) from public;
grant execute on function public.complete_segmentation(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- claim_embedding_meeting()
--
-- As defined in 20260511184530_slice_6_search_schema.sql, plus transcript_text
-- in each segment object (string or null).
-- ---------------------------------------------------------------------------

create or replace function public.claim_embedding_meeting()
returns table (
  id uuid,
  segments jsonb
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
   where m.status = 'embedding'
   order by m.created_at asc
   for update skip locked
   limit 1;

  if claimed_id is null then
    return;
  end if;

  update public.meetings m
     set status = 'embedding_inflight'
   where m.id = claimed_id;

  return query
  select
    claimed_id,
    coalesce(
      (
        select jsonb_agg(
                 jsonb_build_object(
                   'id', s.id,
                   'sequence_order', s.sequence_order,
                   'title', s.title,
                   'description', s.description,
                   'transcript_excerpt', s.transcript_excerpt,
                   'transcript_text', s.transcript_text
                 )
                 order by s.sequence_order
               )
          from public.segments s
         where s.meeting_id = claimed_id
      ),
      '[]'::jsonb
    );
end;
$$;

revoke all on function public.claim_embedding_meeting() from public;
grant execute on function public.claim_embedding_meeting() to service_role;
