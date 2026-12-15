-- search_segments: optional town, board, date-range and marker-type filters.
--
-- The new parameters default to null, and a null parameter means "no
-- filter", so every existing caller (named or positional, 3 to 6 arguments)
-- still resolves and behaves as before. The filters apply inside both the
-- full_text and semantic CTEs, so they narrow the candidate set before the
-- per-arm cut (limit least(match_count, 50) * 2) and before RRF fusion; a
-- filtered search is never starved by higher-ranked rows from other towns.
-- Date bounds are inclusive on meetings.meeting_date.
--
-- Adding parameters changes the function's identity, so create or replace
-- would leave the old 6-argument function behind as an overload. The old
-- one is dropped and the new one created in this one transaction, so there
-- is never an overload and no window with no function. The 0.75 semantic
-- cut-off and the RRF formula are unchanged. The function stays SECURITY
-- INVOKER so RLS still scopes results to the caller.
--
-- Grants do not carry over to a new function: they are re-issued below.
-- Backwards-compatible with the deployed worker, which does not call it.

drop function if exists public.search_segments(
  text, extensions.vector, int, float, float, int
);

create function public.search_segments(
  query_text         text,
  query_embedding    extensions.vector(1536),
  match_count        int,
  full_text_weight   float default 1.0,
  semantic_weight    float default 1.0,
  rrf_k              int   default 50,
  p_town_slug        text  default null,
  p_board_slug       text  default null,
  p_date_from        date  default null,
  p_date_to          date  default null,
  p_marker_types     text[] default null
)
returns table (
  segment_id          uuid,
  meeting_id          uuid,
  publication_slug    text,
  publication_name    text,
  town_slug           text,
  town_name           text,
  board_slug          text,
  board_name          text,
  meeting_title       text,
  meeting_date        date,
  segment_title       text,
  segment_description text,
  marker_type         text,
  transcript_excerpt  text,
  start_time_seconds  int,
  rrf_score           float
)
language sql
stable
set search_path = public, extensions
as $$
  with full_text as (
    select
      s.id,
      row_number() over (
        order by ts_rank_cd(s.search_tsv, websearch_to_tsquery('english', query_text)) desc
      ) as rank_ix
    from public.segments s
      join public.meetings fm on fm.id = s.meeting_id
      join public.boards   fb on fb.id = fm.board_id
      join public.towns    ft on ft.id = fb.town_id
    where s.search_tsv @@ websearch_to_tsquery('english', query_text)
      and (p_town_slug    is null or ft.slug = p_town_slug)
      and (p_board_slug   is null or fb.slug = p_board_slug)
      and (p_date_from    is null or fm.meeting_date >= p_date_from)
      and (p_date_to      is null or fm.meeting_date <= p_date_to)
      and (p_marker_types is null or s.marker_type = any(p_marker_types))
    order by ts_rank_cd(s.search_tsv, websearch_to_tsquery('english', query_text)) desc
    limit least(match_count, 50) * 2
  ),
  semantic as (
    select
      s.id,
      row_number() over (order by s.embedding <=> query_embedding) as rank_ix
    from public.segments s
      join public.meetings sm on sm.id = s.meeting_id
      join public.boards   sb on sb.id = sm.board_id
      join public.towns    st on st.id = sb.town_id
    where s.embedding is not null
      and (s.embedding <=> query_embedding) < 0.75
      and (p_town_slug    is null or st.slug = p_town_slug)
      and (p_board_slug   is null or sb.slug = p_board_slug)
      and (p_date_from    is null or sm.meeting_date >= p_date_from)
      and (p_date_to      is null or sm.meeting_date <= p_date_to)
      and (p_marker_types is null or s.marker_type = any(p_marker_types))
    order by s.embedding <=> query_embedding
    limit least(match_count, 50) * 2
  )
  select
    s.id                       as segment_id,
    m.id                       as meeting_id,
    p.slug                     as publication_slug,
    p.name                     as publication_name,
    t.slug                     as town_slug,
    t.name                     as town_name,
    b.slug                     as board_slug,
    b.name                     as board_name,
    m.title                    as meeting_title,
    m.meeting_date,
    s.title                    as segment_title,
    s.description              as segment_description,
    s.marker_type,
    s.transcript_excerpt,
    s.start_time_seconds,
    (
      coalesce(1.0 / (rrf_k + full_text.rank_ix), 0.0) * full_text_weight +
      coalesce(1.0 / (rrf_k + semantic.rank_ix),  0.0) * semantic_weight
    )                          as rrf_score
  from public.segments s
    join public.meetings    m on m.id = s.meeting_id
    join public.boards      b on b.id = m.board_id
    join public.towns       t on t.id = b.town_id
    join public.publications p on p.id = t.publication_id
    left join full_text on full_text.id = s.id
    left join semantic  on semantic.id  = s.id
  where full_text.id is not null or semantic.id is not null
  order by rrf_score desc
  limit least(match_count, 50);
$$;

revoke all on function public.search_segments(
  text, extensions.vector(1536), int, float, float, int,
  text, text, date, date, text[]
) from public;
grant execute on function public.search_segments(
  text, extensions.vector(1536), int, float, float, int,
  text, text, date, date, text[]
) to anon, authenticated;
