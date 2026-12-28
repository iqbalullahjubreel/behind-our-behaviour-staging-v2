-- Behind Our Behaviour — Stage 2A.3 Research Papers Insert Grant & Source Backfill (STAGING ONLY)
-- Migration: 202612280002_stage2a3_research_papers_sync_and_backfill
--
-- IMPORTANT:
--   * Apply ONLY to an isolated staging Supabase/Postgres project after 202612280001.
--   * NEVER apply automatically from app startup or CI, and NEVER touch production.
--   * Strictly additive and idempotent:
--       - Grants INSERT on public.research_papers to service_role only (needed by
--         source-to-paper synchronization in src/server/store.ts).
--       - Backfills existing public.research_sources rows into public.research_papers
--         and pending public.research_evaluations rows without deleting or altering
--         any row in public.research_sources.
--       - Uses normalized DOI as the primary identity and normalized title as fallback
--         within the same content_id, matching buildCanonicalPaperId() in store.ts.
--       - Does NOT weaken RLS, add grants to anon/authenticated/public, or assume a
--         unique constraint exists on (content_id, doi) or (content_id, title).

-- 1. Least-privilege additive grant required by store.saveSource() -> research_papers sync
grant insert on table public.research_papers to service_role;

-- 2. Idempotent backfill: recover existing research_sources into research_papers + pending research_evaluations
do $$
declare
  src record;
  v_existing public.research_papers%rowtype;
  v_found boolean;
  v_norm_doi text;
  v_norm_title text;
  v_abstract text;
  v_paper_id text;
  v_authors jsonb;
  v_meta jsonb;
  v_providers jsonb;
begin
  for src in
    select
      rs.id,
      rs.content_id,
      rs.source_provider,
      rs.title,
      rs.authors,
      rs.publication_year,
      rs.publication_name,
      rs.doi,
      rs.source_url,
      rs.source_metadata,
      rs.created_at
    from public.research_sources rs
    order by rs.created_at asc, rs.id asc
  loop
    v_norm_doi := nullif(
      regexp_replace(
        regexp_replace(lower(btrim(coalesce(src.doi, ''))), '^https?://(dx\.)?doi\.org/', ''),
        '[.[:space:]]+$',
        ''
      ),
      ''
    );

    v_norm_title := nullif(
      btrim(
        regexp_replace(
          regexp_replace(lower(coalesce(src.title, '')), '<[^>]+>', ' ', 'g'),
          '[^a-z0-9]+',
          ' ',
          'g'
        )
      ),
      ''
    );

    v_abstract := nullif(btrim(coalesce(src.source_metadata->>'abstract', '')), '');
    v_authors := case
      when jsonb_typeof(src.authors) = 'array' then src.authors
      else '[]'::jsonb
    end;

    v_found := false;

    -- Primary match: normalized DOI within the same content_id
    if v_norm_doi is not null then
      select p.*
      into v_existing
      from public.research_papers p
      where p.content_id = src.content_id
        and nullif(
          regexp_replace(
            regexp_replace(lower(btrim(coalesce(p.doi, ''))), '^https?://(dx\.)?doi\.org/', ''),
            '[.[:space:]]+$',
            ''
          ),
          ''
        ) = v_norm_doi
      order by p.created_at asc, p.id asc
      limit 1;
      v_found := found;
    end if;

    -- Fallback match: normalized title within the same content_id, without merging distinct explicit DOIs
    if not v_found and v_norm_title is not null then
      select p.*
      into v_existing
      from public.research_papers p
      where p.content_id = src.content_id
        and (
          v_norm_doi is null
          or nullif(
            regexp_replace(
              regexp_replace(lower(btrim(coalesce(p.doi, ''))), '^https?://(dx\.)?doi\.org/', ''),
              '[.[:space:]]+$',
              ''
            ),
            ''
          ) is null
        )
        and nullif(
          btrim(
            regexp_replace(
              regexp_replace(lower(coalesce(p.title, '')), '<[^>]+>', ' ', 'g'),
              '[^a-z0-9]+',
              ' ',
              'g'
            )
          ),
          ''
        ) = v_norm_title
      order by p.created_at asc, p.id asc
      limit 1;
      v_found := found;
    end if;

    if v_found then
      v_paper_id := v_existing.id;
      v_meta := case
        when jsonb_typeof(v_existing.metadata) = 'object' then v_existing.metadata
        else '{}'::jsonb
      end;

      v_providers := case
        when jsonb_typeof(v_meta->'providers') = 'array' then v_meta->'providers'
        when nullif(btrim(coalesce(v_meta->>'provider', '')), '') is not null
          then jsonb_build_array(btrim(v_meta->>'provider'))
        else '[]'::jsonb
      end;

      if not (v_providers ? src.source_provider) then
        v_providers := v_providers || jsonb_build_array(src.source_provider);
        v_meta := jsonb_set(v_meta, '{providers}', v_providers, true);
      end if;

      if nullif(btrim(coalesce(v_meta->>'provider', '')), '') is null then
        v_meta := jsonb_set(v_meta, '{provider}', to_jsonb(src.source_provider), true);
      end if;

      -- Fill ONLY missing fields on the existing paper; preserve all existing non-empty values.
      update public.research_papers p
      set
        doi = case
          when nullif(btrim(coalesce(p.doi, '')), '') is null and v_norm_doi is not null then v_norm_doi
          else p.doi
        end,
        abstract = case
          when nullif(btrim(coalesce(p.abstract, '')), '') is null and v_abstract is not null then v_abstract
          else p.abstract
        end,
        authors = case
          when (jsonb_typeof(p.authors) <> 'array' or jsonb_array_length(p.authors) = 0)
               and jsonb_array_length(v_authors) > 0 then v_authors
          else p.authors
        end,
        publication_year = coalesce(p.publication_year, src.publication_year),
        publication_name = coalesce(nullif(btrim(coalesce(p.publication_name, '')), ''), src.publication_name),
        source_url = coalesce(nullif(btrim(coalesce(p.source_url, '')), ''), src.source_url),
        metadata = v_meta,
        updated_at = now()
      where p.id = v_paper_id
        and (
          (nullif(btrim(coalesce(p.doi, '')), '') is null and v_norm_doi is not null)
          or (nullif(btrim(coalesce(p.abstract, '')), '') is null and v_abstract is not null)
          or ((jsonb_typeof(p.authors) <> 'array' or jsonb_array_length(p.authors) = 0) and jsonb_array_length(v_authors) > 0)
          or (p.publication_year is null and src.publication_year is not null)
          or (nullif(btrim(coalesce(p.publication_name, '')), '') is null and src.publication_name is not null)
          or (nullif(btrim(coalesce(p.source_url, '')), '') is null and src.source_url is not null)
          or (p.metadata is distinct from v_meta)
        );
    else
      if v_norm_doi is not null then
        v_paper_id := 'paper-doi-' || substr(
          encode(pg_catalog.sha256(pg_catalog.convert_to('doi:' || src.content_id::text || ':' || v_norm_doi, 'UTF8')), 'hex'),
          1,
          24
        );
      else
        v_paper_id := 'paper-title-' || substr(
          encode(pg_catalog.sha256(pg_catalog.convert_to('title:' || src.content_id::text || ':' || coalesce(v_norm_title, lower(btrim(coalesce(src.title, '')))), 'UTF8')), 'hex'),
          1,
          24
        );
      end if;

      v_meta := case
        when jsonb_typeof(src.source_metadata) = 'object' then src.source_metadata
        else '{}'::jsonb
      end;
      v_meta := v_meta || jsonb_build_object(
        'provider', src.source_provider,
        'providers', jsonb_build_array(src.source_provider)
      );

      insert into public.research_papers (
        id,
        content_id,
        title,
        doi,
        abstract,
        authors,
        publication_year,
        publication_name,
        source_url,
        metadata
      ) values (
        v_paper_id,
        src.content_id,
        src.title,
        v_norm_doi,
        v_abstract,
        v_authors,
        src.publication_year,
        src.publication_name,
        src.source_url,
        v_meta
      )
      on conflict (id) do nothing;
    end if;

    -- Ensure a pending evaluation row exists without overwriting any completed evaluation.
    insert into public.research_evaluations (
      paper_id,
      screening_status,
      relevance_score,
      screening_reason,
      evaluator_version,
      evaluated_at
    ) values (
      v_paper_id,
      'pending',
      null,
      null,
      null,
      null
    )
    on conflict (paper_id) do nothing;
  end loop;
end
$$;

-- =============================================================================
-- Manual Read-Only Verification Queries (run separately in Staging SQL Editor)
-- =============================================================================
-- 1. Confirm source vs paper vs evaluation counts per content_id:
--    select
--      q.id as content_id,
--      q.topic,
--      (select count(*) from public.research_sources s where s.content_id = q.id) as source_count,
--      (select count(*) from public.research_papers p where p.content_id = q.id) as paper_count,
--      (select count(*) from public.research_papers p where p.content_id = q.id and nullif(btrim(coalesce(p.abstract, '')), '') is null) as missing_abstract_count,
--      (select count(*) from public.research_evaluations e join public.research_papers p on p.id = e.paper_id where p.content_id = q.id and e.screening_status = 'pending') as pending_eval_count
--    from public.content_queue q
--    order by q.created_at asc;
--
-- 2. Confirm zero duplicate normalized DOIs within any content_id:
--    select
--      content_id,
--      lower(btrim(doi)) as norm_doi,
--      count(*) as paper_rows
--    from public.research_papers
--    where doi is not null and btrim(doi) <> ''
--    group by content_id, lower(btrim(doi))
--    having count(*) > 1;
--
-- 3. Confirm service_role has SELECT, INSERT, UPDATE on research_papers and anon/authenticated have none:
--    select
--      has_table_privilege('service_role', 'public.research_papers', 'SELECT') as sr_select,
--      has_table_privilege('service_role', 'public.research_papers', 'INSERT') as sr_insert,
--      has_table_privilege('service_role', 'public.research_papers', 'UPDATE') as sr_update,
--      has_table_privilege('anon', 'public.research_papers', 'INSERT') as anon_insert,
--      has_table_privilege('authenticated', 'public.research_papers', 'INSERT') as auth_insert;
