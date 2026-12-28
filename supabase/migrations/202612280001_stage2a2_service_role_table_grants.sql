-- Behind Our Behaviour — Stage 2A.2 Least-Privilege service_role Table Grants (STAGING ONLY)
-- Migration: 202612280001_stage2a2_service_role_table_grants
--
-- IMPORTANT:
--   * Apply ONLY to an isolated staging Supabase/Postgres project after 202612220003.
--   * NEVER apply automatically from app startup or CI, and NEVER touch production.
--   * Additive and idempotent: does not recreate tables, modify/delete data, weaken RLS,
--     or alter existing SECURITY DEFINER RPC definitions or EXECUTE restrictions.
--   * Grants ONLY the exact table-level privileges required by actual server
--     PostgREST calls to service_role. Grants NOTHING to anon, authenticated, or public.
--   * Does NOT use GRANT ALL or ON ALL TABLES.
--
-- Table-to-privilege audit (derived from src/server/store.ts and src/server/repository.ts):
--   content_queue             -> SELECT, INSERT, UPDATE
--   research_sources          -> SELECT, INSERT
--   research_papers           -> SELECT, UPDATE
--   research_evaluations      -> SELECT, INSERT, UPDATE
--   research_dossiers         -> SELECT, INSERT, UPDATE
--   research_dossier_reviews  -> SELECT, INSERT
--   story_projects            -> SELECT, INSERT, UPDATE, DELETE
--   story_characters          -> INSERT, UPDATE
--   story_episodes            -> INSERT, UPDATE
--   story_reviews             -> (no grants: not currently accessed directly by server code)
--   production_packages       -> SELECT, INSERT, UPDATE, DELETE
--   production_approvals      -> INSERT
--   visual_assets             -> SELECT, INSERT, UPDATE, DELETE
--   background_jobs           -> SELECT, INSERT, UPDATE
--   job_locks                 -> SELECT, DELETE (inserts/renewals go via acquire_job_locks RPC)
--   workflow_schedules        -> SELECT, INSERT, UPDATE, DELETE
--   workflow_runs             -> SELECT, INSERT, UPDATE
--   publish_records           -> SELECT, INSERT, UPDATE
--   publish_history           -> SELECT, INSERT
--
-- Note on foreign-key ON DELETE CASCADE:
--   PostgreSQL executes FK cascade actions as the referenced/referencing table owner,
--   so DELETE on child tables (story_characters, story_episodes, production_approvals, etc.)
--   is not required for deleting parent rows.
--
-- Note on SECURITY DEFINER RPCs (unchanged; EXECUTE already restricted to service_role in 202612220003):
--   release_expired_job_locks(timestamptz)
--   claim_background_job(text, timestamptz, timestamptz)
--   claim_due_schedules(timestamptz)
--   acquire_job_locks(text, text[], timestamptz, timestamptz)
--   claim_and_lock_background_job(text, text[], timestamptz, timestamptz)

-- Ensure service_role can resolve objects in public schema (idempotent).
grant usage on schema public to service_role;

-- 1. Research pipeline tables (src/server/store.ts)
grant select, insert, update on table public.content_queue to service_role;
grant select, insert on table public.research_sources to service_role;
grant select, update on table public.research_papers to service_role;
grant select, insert, update on table public.research_evaluations to service_role;

-- 2. Research dossiers & review history (src/server/repository.ts)
grant select, insert, update on table public.research_dossiers to service_role;
grant select, insert on table public.research_dossier_reviews to service_role;

-- 3. Normalized story tables (src/server/repository.ts)
grant select, insert, update, delete on table public.story_projects to service_role;
grant insert, update on table public.story_characters to service_role;
grant insert, update on table public.story_episodes to service_role;
-- public.story_reviews is intentionally omitted: no direct server queries/writes exist yet.

-- 4. Production packages, approvals & visual assets (src/server/repository.ts)
grant select, insert, update, delete on table public.production_packages to service_role;
grant insert on table public.production_approvals to service_role;
grant select, insert, update, delete on table public.visual_assets to service_role;

-- 5. Background jobs & concurrency locks (src/server/repository.ts)
grant select, insert, update on table public.background_jobs to service_role;
grant select, delete on table public.job_locks to service_role;

-- 6. Workflow schedules & run history (src/server/repository.ts)
grant select, insert, update, delete on table public.workflow_schedules to service_role;
grant select, insert, update on table public.workflow_runs to service_role;

-- 7. Publishing records & publication history (src/server/repository.ts)
grant select, insert, update on table public.publish_records to service_role;
grant select, insert on table public.publish_history to service_role;

-- =============================================================================
-- Manual Read-Only Verification Queries (run separately in Staging SQL Editor)
-- =============================================================================
-- 1. Verify exact service_role table privileges across all 19 public tables:
--    select
--      t.table_name,
--      has_table_privilege('service_role', format('public.%I', t.table_name), 'SELECT') as can_select,
--      has_table_privilege('service_role', format('public.%I', t.table_name), 'INSERT') as can_insert,
--      has_table_privilege('service_role', format('public.%I', t.table_name), 'UPDATE') as can_update,
--      has_table_privilege('service_role', format('public.%I', t.table_name), 'DELETE') as can_delete
--    from information_schema.tables t
--    where t.table_schema = 'public'
--      and t.table_name in (
--        'content_queue', 'research_sources', 'research_papers', 'research_evaluations',
--        'research_dossiers', 'research_dossier_reviews',
--        'story_projects', 'story_characters', 'story_episodes', 'story_reviews',
--        'production_packages', 'production_approvals', 'visual_assets',
--        'background_jobs', 'job_locks',
--        'workflow_schedules', 'workflow_runs',
--        'publish_records', 'publish_history'
--      )
--    order by t.table_name;
--
-- 2. Confirm RLS remains enabled on all 19 tables:
--    select schemaname, tablename, rowsecurity
--    from pg_tables
--    where schemaname = 'public'
--      and tablename in (
--        'content_queue', 'research_sources', 'research_papers', 'research_evaluations',
--        'research_dossiers', 'research_dossier_reviews',
--        'story_projects', 'story_characters', 'story_episodes', 'story_reviews',
--        'production_packages', 'production_approvals', 'visual_assets',
--        'background_jobs', 'job_locks',
--        'workflow_schedules', 'workflow_runs',
--        'publish_records', 'publish_history'
--      )
--    order by tablename;
--
-- 3. Confirm anon and authenticated hold NO table privileges on these tables:
--    select grantee, table_name, privilege_type
--    from information_schema.role_table_grants
--    where table_schema = 'public'
--      and grantee in ('anon', 'authenticated', 'PUBLIC')
--      and table_name in (
--        'content_queue', 'research_sources', 'research_papers', 'research_evaluations',
--        'research_dossiers', 'research_dossier_reviews',
--        'story_projects', 'story_characters', 'story_episodes', 'story_reviews',
--        'production_packages', 'production_approvals', 'visual_assets',
--        'background_jobs', 'job_locks',
--        'workflow_schedules', 'workflow_runs',
--        'publish_records', 'publish_history'
--      )
--    order by table_name, grantee, privilege_type;
--
-- 4. Confirm SECURITY DEFINER RPC EXECUTE grants remain restricted to service_role:
--    select
--      p.proname,
--      pg_get_function_identity_arguments(p.oid) as args,
--      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_exec,
--      has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
--      has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec
--    from pg_proc p
--    join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and p.proname in (
--        'release_expired_job_locks',
--        'claim_background_job',
--        'claim_due_schedules',
--        'acquire_job_locks',
--        'claim_and_lock_background_job'
--      )
--    order by p.proname;
