-- search_segments: drop semantic matches too far from the query (audit
-- 2026-12-11 F2, fix brief A3).
--
-- The semantic arm returned the nearest segments whatever their distance, so
-- every query, nonsense included, came back with a full page and the search
-- page's "no results" state could not happen. It now keeps only segments
-- whose cosine distance from the query embedding is under 0.75. The
-- full-text arm is unchanged.
--
-- 0.75 comes from the production corpus on 2026-12-13 (212 segments,
-- text-embedding-3-small; query embeddings of bare search terms):
--   - Nearest segment for on-topic queries: 0.540 to 0.741 (budget, road,
--     school, snow plowing, zoning variance, fire department, sewer, property
--     tax). Under 0.75 each keeps 1 to 86 segments.
--   - Nearest segment for off-topic queries: 0.748 to 0.848 (zzqxvplm,
--     asdfghjkl, purple elephant ballet, quantum chromodynamics, pop concert
--     tickets, recipe for banana bread). Five of the six keep none.
-- The threshold belongs to the embedding model: a model change (a SPEC and
-- ADR change per ADR 0022) re-measures it.
--
-- Same signature, so create or replace keeps the existing EXECUTE grants
-- (authenticated, anon) and callers need no change. Backwards-compatible
-- with the deployed worker, which does not call it.

create or replace function public.search_segments(
  query_text         text,
  query_embedding    extensions.vector(1536),
  match_count        int,
  full_text_weight   float default 1.0,
  semantic_weight    float default 1.0,
  rrf_k              int   default 50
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
    where s.search_tsv @@ websearch_to_tsquery('english', query_text)
    order by ts_rank_cd(s.search_tsv, websearch_to_tsquery('english', query_text)) desc
    limit least(match_count, 50) * 2
  ),
  semantic as (
    select
      s.id,
      row_number() over (order by s.embedding <=> query_embedding) as rank_ix
    from public.segments s
    where s.embedding is not null
      and (s.embedding <=> query_embedding) < 0.75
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
