import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612280001_stage2a2_service_role_table_grants.sql',
);
const STAGE2A3_MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612280002_stage2a3_research_papers_sync_and_backfill.sql',
);
const STAGE2A4_MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612310001_stage2a4_story_upsert_select_grants.sql',
);
const CORE_MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612220001_stage2a_durable_core.sql',
);
const AUTOMATION_MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612220002_stage2a_production_automation.sql',
);
const SECURITY_MIGRATION_PATH = path.resolve(
  'supabase/migrations/202612220003_stage2a1_atomic_locks_and_security.sql',
);

const EXPECTED_GRANTS: Record<string, string[]> = {
  content_queue: ['SELECT', 'INSERT', 'UPDATE'],
  research_sources: ['SELECT', 'INSERT'],
  research_papers: ['SELECT', 'UPDATE'],
  research_evaluations: ['SELECT', 'INSERT', 'UPDATE'],
  research_dossiers: ['SELECT', 'INSERT', 'UPDATE'],
  research_dossier_reviews: ['SELECT', 'INSERT'],
  story_projects: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  story_characters: ['INSERT', 'UPDATE'],
  story_episodes: ['INSERT', 'UPDATE'],
  production_packages: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  production_approvals: ['INSERT'],
  visual_assets: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  background_jobs: ['SELECT', 'INSERT', 'UPDATE'],
  job_locks: ['SELECT', 'DELETE'],
  workflow_schedules: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  workflow_runs: ['SELECT', 'INSERT', 'UPDATE'],
  publish_records: ['SELECT', 'INSERT', 'UPDATE'],
  publish_history: ['SELECT', 'INSERT'],
};

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('--');
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join('\n');
}

function parseExecutableGrants(sql: string): Array<{
  privileges: string[];
  table: string;
  grantee: string;
}> {
  const cleaned = stripSqlComments(sql);
  const pattern = /grant\s+([^;]+?)\s+on\s+table\s+public\.([a-z0-9_]+)\s+to\s+([a-z0-9_,\s]+);/gi;
  const results: Array<{ privileges: string[]; table: string; grantee: string }> = [];

  for (const match of cleaned.matchAll(pattern)) {
    const privileges = match[1]
      .split(',')
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean);
    const table = match[2].toLowerCase();
    const grantees = match[3]
      .split(',')
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean);

    for (const grantee of grantees) {
      results.push({ privileges, table, grantee });
    }
  }
  return results;
}

describe('Stage 2A.2 least-privilege service_role table grants migration', () => {
  it('grants exact required privileges to service_role and nothing to anon/authenticated/public', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const grants = parseExecutableGrants(sql);

    expect(grants.length).toBe(Object.keys(EXPECTED_GRANTS).length);

    const actualByTable: Record<string, string[]> = {};
    for (const g of grants) {
      expect(g.grantee).toBe('service_role');
      actualByTable[g.table] = g.privileges;
    }

    for (const [table, expectedPrivs] of Object.entries(EXPECTED_GRANTS)) {
      expect(actualByTable[table], `Missing grant for public.${table}`).toEqual(expectedPrivs);
    }

    // story_reviews is defined in 202612220001 but not directly accessed by server code
    expect(actualByTable['story_reviews']).toBeUndefined();
  });

  it('grants schema usage on public to service_role without GRANT ALL or ON ALL TABLES', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const cleaned = stripSqlComments(sql);

    expect(cleaned).toMatch(/grant\s+usage\s+on\s+schema\s+public\s+to\s+service_role\s*;/i);
    expect(cleaned).not.toMatch(/grant\s+all\b/i);
    expect(cleaned).not.toMatch(/on\s+all\s+tables\b/i);
    expect(cleaned).not.toMatch(/\bto\s+(?:anon|authenticated|public)\b/i);
  });

  it('is strictly additive and never weakens RLS or alters tables/data/RPCs', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const cleaned = stripSqlComments(sql);

    expect(cleaned).not.toMatch(/\b(drop|truncate|delete\s+from|create\s+table|alter\s+table|create\s+or\s+replace\s+function|disable\s+row\s+level\s+security)\b/i);

    // Every non-empty executable statement must be a GRANT statement
    const statements = cleaned
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements.length).toBeGreaterThan(0);
    for (const stmt of statements) {
      expect(stmt.toLowerCase().startsWith('grant '), `Unexpected non-GRANT statement: ${stmt}`).toBe(
        true,
      );
    }
  });

  it('covers every public table actually queried or mutated in store.ts and repository.ts', () => {
    const storeSrc = fs.readFileSync(path.resolve('src/server/store.ts'), 'utf8');
    const repoSrc = fs.readFileSync(path.resolve('src/server/repository.ts'), 'utf8');
    const schemaSql =
      fs.readFileSync(CORE_MIGRATION_PATH, 'utf8') +
      '\n' +
      fs.readFileSync(AUTOMATION_MIGRATION_PATH, 'utf8');

    const schemaTables = new Set(
      [...schemaSql.matchAll(/create\s+table\s+if\s+not\s+exists\s+public\.([a-z0-9_]+)/gi)].map(
        (m) => m[1].toLowerCase(),
      ),
    );
    expect(schemaTables.size).toBe(19);

    const requiredByTable = new Map<string, Set<string>>();
    const addReq = (table: string, priv: string) => {
      if (!requiredByTable.has(table)) requiredByTable.set(table, new Set());
      requiredByTable.get(table)!.add(priv);
    };

    // Match supabaseRequest('METHOD', 'table', ...) in store.ts and this.request('METHOD', 'table', ...) in repository.ts
    const requestCallPattern =
      /(?:supabaseRequest|this\.request)(?:<[\s\S]*?>)?\(\s*'(GET|POST|PATCH|DELETE)'\s*,\s*'([a-z0-9_/]+)'\s*(?:,([\s\S]{0,600}?))?\);/g;

    for (const src of [storeSrc, repoSrc]) {
      for (const match of src.matchAll(requestCallPattern)) {
        const method = match[1];
        const target = match[2];
        const rest = match[3] || '';

        if (target.startsWith('rpc/')) continue; // Handled by SECURITY DEFINER EXECUTE grants
        expect(schemaTables.has(target), `Unknown table referenced in code: ${target}`).toBe(true);

        if (method === 'GET') {
          addReq(target, 'SELECT');
        } else if (method === 'POST') {
          addReq(target, 'INSERT');
          if (rest.includes('resolution=merge-duplicates')) {
            // PostgreSQL INSERT ... ON CONFLICT DO UPDATE requires both UPDATE and SELECT
            addReq(target, 'UPDATE');
            addReq(target, 'SELECT');
          }
        } else if (method === 'PATCH') {
          addReq(target, 'UPDATE');
          addReq(target, 'SELECT'); // WHERE filter
        } else if (method === 'DELETE') {
          addReq(target, 'DELETE');
          addReq(target, 'SELECT'); // WHERE filter
        }
      }
    }

    const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const stage2a3Sql = fs.readFileSync(STAGE2A3_MIGRATION_PATH, 'utf8');
    const stage2a4Sql = fs.readFileSync(STAGE2A4_MIGRATION_PATH, 'utf8');
    const grants = [
      ...parseExecutableGrants(migrationSql),
      ...parseExecutableGrants(stage2a3Sql),
      ...parseExecutableGrants(stage2a4Sql),
    ];
    const grantedMap = new Map<string, Set<string>>();
    for (const g of grants) {
      expect(g.grantee).toBe('service_role');
      if (!grantedMap.has(g.table)) grantedMap.set(g.table, new Set());
      for (const priv of g.privileges) {
        grantedMap.get(g.table)!.add(priv);
      }
    }

    for (const [table, needed] of requiredByTable.entries()) {
      const granted = grantedMap.get(table);
      expect(granted, `No grant found for active table public.${table}`).toBeDefined();
      for (const priv of needed) {
        expect(
          granted?.has(priv),
          `public.${table} missing required privilege ${priv}`,
        ).toBe(true);
      }
    }

    // Ensure no table outside requiredByTable received unnecessary grants
    for (const table of grantedMap.keys()) {
      expect(
        requiredByTable.has(table),
        `Unused table public.${table} should not receive grants`,
      ).toBe(true);
    }
  });

  it('preserves RLS enabled across all 19 tables and SECURITY DEFINER RPC restrictions in prior migrations', () => {
    const core = fs.readFileSync(CORE_MIGRATION_PATH, 'utf8');
    const auto = fs.readFileSync(AUTOMATION_MIGRATION_PATH, 'utf8');
    const sec = fs.readFileSync(SECURITY_MIGRATION_PATH, 'utf8');

    const rlsEnabledTables = new Set(
      [...(core + '\n' + auto).matchAll(/alter\s+table\s+public\.([a-z0-9_]+)\s+enable\s+row\s+level\s+security/gi)].map(
        (m) => m[1].toLowerCase(),
      ),
    );
    expect(rlsEnabledTables.size).toBe(19);

    for (const rpc of [
      'release_expired_job_locks',
      'claim_background_job',
      'claim_due_schedules',
      'acquire_job_locks',
      'claim_and_lock_background_job',
    ]) {
      expect(sec).toMatch(new RegExp(`revoke\\s+execute\\s+on\\s+function\\s+public\\.${rpc}\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`, 'i'));
      expect(sec).toMatch(new RegExp(`grant\\s+execute\\s+on\\s+function\\s+public\\.${rpc}\\([^)]*\\)\\s+to\\s+service_role`, 'i'));
    }
  });
});

describe('Stage 2A.4 story upsert SELECT grants migration', () => {
  it('grants SELECT only to service_role on story_episodes and story_characters', () => {
    const sql = fs.readFileSync(STAGE2A4_MIGRATION_PATH, 'utf8');
    const grants = parseExecutableGrants(sql);

    expect(grants).toEqual([
      { privileges: ['SELECT'], table: 'story_episodes', grantee: 'service_role' },
      { privileges: ['SELECT'], table: 'story_characters', grantee: 'service_role' },
    ]);
  });

  it('is strictly additive and omits broad grants, other roles, and story_reviews', () => {
    const sql = fs.readFileSync(STAGE2A4_MIGRATION_PATH, 'utf8');
    const cleaned = stripSqlComments(sql);

    expect(cleaned).not.toMatch(/grant\s+all\b/i);
    expect(cleaned).not.toMatch(/on\s+all\s+tables\b/i);
    expect(cleaned).not.toMatch(/\bto\s+(?:anon|authenticated|public)\b/i);
    expect(cleaned).not.toMatch(/\bstory_reviews\b/i);
    expect(cleaned).not.toMatch(
      /\b(drop|truncate|delete\s+from|create\s+table|alter\s+table|create\s+or\s+replace\s+function|disable\s+row\s+level\s+security)\b/i,
    );

    const statements = cleaned
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(2);
    for (const stmt of statements) {
      expect(stmt.toLowerCase()).toMatch(
        /^grant\s+select\s+on\s+table\s+public\.story_(?:episodes|characters)\s+to\s+service_role$/,
      );
    }
  });
});
