import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertSafeEnvironmentConfig } from '../src/server/config.js';
import { runEnrichResearch } from '../src/server/enrichResearch.js';
import { runEvaluateResearch } from '../src/server/evaluateResearch.js';
import { runRecoverAbstracts } from '../src/server/recoverAbstracts.js';
import {
  ResearchEvaluation,
  ResearchPaper,
  ResearchSource,
  buildCanonicalPaperId,
  resetMockStoreForTests,
  store,
} from '../src/server/store.js';
import * as textUtils from '../src/server/textUtils.js';

const STAGING_REF = 'stgtestref01';
const STAGING_HOST = `${STAGING_REF}.supabase.co`;
const STAGING_URL = `https://${STAGING_HOST}`;
const FAKE_SECRET = 'sb_secret_staging_sync_test_only_123456';
const CONTENT_ID = 'cc8c1312-3167-4af1-a4d5-e833ccce701b';

const ENV_KEYS = [
  'APP_ENV',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
  'STAGING_SUPABASE_VERIFIED',
  'STAGING_SUPABASE_TARGET_ENV',
  'STAGING_SUPABASE_ALLOWED_HOST',
  'STAGING_ALLOW_REMOTE_SUPABASE',
  'STAGING_SUPABASE_PROJECT_REF',
] as const;

interface FakeSupabaseState {
  sources: ResearchSource[];
  papers: ResearchPaper[];
  evaluations: Map<string, ResearchEvaluation>;
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFakeSupabaseFetch(db: FakeSupabaseState) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method || 'GET').toUpperCase();
    const prefer = new Headers(init?.headers).get('prefer') || '';

    // Route OpenAlex / Crossref requests to controlled test responses
    if (url.hostname === 'api.crossref.org') {
      const doiMatch = url.pathname.match(/^\/works\/(.+)$/);
      if (doiMatch) {
        const doi = decodeURIComponent(doiMatch[1]);
        return createJsonResponse({
          message: {
            DOI: doi,
            title: ['Backfilled Procrastination Paper'],
            abstract:
              '<jats:p>Procrastination is linked to short-term mood regulation and executive function across longitudinal studies.</jats:p>',
            published: { 'date-parts': [[2023]] },
            URL: `https://doi.org/${doi}`,
          },
        });
      }
      return createJsonResponse({ message: { items: [] } });
    }
    if (url.hostname === 'api.openalex.org') {
      return createJsonResponse({}, 404);
    }

    if (!url.pathname.startsWith('/rest/v1/')) {
      throw new Error(`Unexpected external URL in fake Supabase test: ${url.toString()}`);
    }

    const table = url.pathname.replace('/rest/v1/', '');

    if (table === 'research_sources') {
      if (method === 'GET') {
        const contentFilter = url.searchParams.get('content_id');
        let rows = [...db.sources];
        if (contentFilter?.startsWith('eq.')) {
          const cid = contentFilter.slice(3);
          rows = rows.filter((s) => s.content_id === cid);
        }
        return createJsonResponse(rows);
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Omit<ResearchSource, 'id' | 'created_at'>;
        const dup = db.sources.find(
          (s) =>
            s.content_id === body.content_id &&
            s.source_provider === body.source_provider &&
            s.source_url === body.source_url,
        );
        if (dup) {
          if (prefer.includes('resolution=ignore-duplicates')) {
            return new Response('', { status: 200 });
          }
          return createJsonResponse({ message: 'duplicate key' }, 409);
        }
        db.sources.push({
          ...body,
          id: `src-${db.sources.length + 1}`,
          created_at: new Date().toISOString(),
        });
        return new Response('', { status: 201 });
      }
    }

    if (table === 'research_papers') {
      if (method === 'GET') {
        const contentFilter = url.searchParams.get('content_id');
        let rows = [...db.papers];
        if (contentFilter?.startsWith('eq.')) {
          const cid = contentFilter.slice(3);
          rows = rows.filter((p) => p.content_id === cid);
        }
        rows.sort((a, b) => a.title.localeCompare(b.title));
        return createJsonResponse(rows);
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as ResearchPaper;
        const dup = db.papers.find((p) => p.id === body.id);
        if (dup) {
          if (prefer.includes('resolution=ignore-duplicates')) {
            return new Response('', { status: 200 });
          }
          return createJsonResponse({ message: 'duplicate paper id' }, 409);
        }
        db.papers.push(structuredClone(body));
        return new Response('', { status: 201 });
      }
      if (method === 'PATCH') {
        const idFilter = url.searchParams.get('id') || '';
        const paperId = idFilter.startsWith('eq.') ? idFilter.slice(3) : '';
        const updates = JSON.parse(String(init?.body || '{}')) as Partial<ResearchPaper>;
        const target = db.papers.find((p) => p.id === paperId);
        if (target) {
          Object.assign(target, updates);
        }
        return new Response(null, { status: 204 });
      }
    }

    if (table === 'research_evaluations') {
      if (method === 'GET') {
        return createJsonResponse(Array.from(db.evaluations.values()));
      }
      if (method === 'POST') {
        const raw = JSON.parse(String(init?.body || '{}'));
        const rows: ResearchEvaluation[] = Array.isArray(raw) ? raw : [raw];
        for (const row of rows) {
          // Verify FK constraint: paper_id must exist in research_papers
          if (!db.papers.some((p) => p.id === row.paper_id)) {
            return createJsonResponse({ message: 'foreign key violation' }, 409);
          }
          if (db.evaluations.has(row.paper_id)) {
            if (prefer.includes('resolution=ignore-duplicates')) {
              continue;
            }
            if (prefer.includes('resolution=merge-duplicates')) {
              db.evaluations.set(row.paper_id, structuredClone(row));
              continue;
            }
            return createJsonResponse({ message: 'duplicate evaluation' }, 409);
          }
          db.evaluations.set(row.paper_id, structuredClone(row));
        }
        return new Response('', { status: 201 });
      }
    }

    throw new Error(`Unhandled PostgREST request: ${method} ${url.pathname}`);
  });
}

describe('source-to-paper synchronization (in-memory & Supabase)', () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  function configureStagingSupabase() {
    process.env.APP_ENV = 'staging';
    process.env.SUPABASE_URL = STAGING_URL;
    process.env.SUPABASE_SECRET_KEY = FAKE_SECRET;
    process.env.STAGING_SUPABASE_VERIFIED = 'true';
    process.env.STAGING_SUPABASE_TARGET_ENV = 'staging';
    process.env.STAGING_SUPABASE_ALLOWED_HOST = STAGING_HOST;
    process.env.STAGING_ALLOW_REMOTE_SUPABASE = 'true';
    process.env.STAGING_SUPABASE_PROJECT_REF = STAGING_REF;
    assertSafeEnvironmentConfig();
  }

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.APP_ENV = 'test';
    assertSafeEnvironmentConfig();
    resetMockStoreForTests();
    vi.spyOn(textUtils, 'sleep').mockResolvedValue(undefined);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    assertSafeEnvironmentConfig();
    vi.restoreAllMocks();
  });

  it('in-memory preserves provider-specific sources while deduplicating papers by DOI and title', async () => {
    const topic = await store.createQueueTopic('Sync Test Topic');

    // Same paper from OpenAlex and Crossref with different DOI formatting
    const savedOa = await store.saveSource({
      content_id: topic.id,
      source_provider: 'openalex',
      source_type: 'academic',
      title: 'Procrastination and Emotion Regulation',
      authors: [],
      publication_year: 2023,
      publication_name: null,
      doi: 'https://doi.org/10.1000/Sync-1.',
      source_url: 'https://openalex.org/W-sync-1',
      evidence_note: 'test',
      source_metadata: { abstract: null },
    });
    const savedCr = await store.saveSource({
      content_id: topic.id,
      source_provider: 'crossref',
      source_type: 'academic',
      title: 'Procrastination and Emotion Regulation',
      authors: ['Jane Doe'],
      publication_year: 2023,
      publication_name: 'Behavioral Science',
      doi: '10.1000/sync-1',
      source_url: 'https://doi.org/10.1000/sync-1',
      evidence_note: 'test',
      source_metadata: { abstract: 'Full abstract from Crossref provider.' },
    });
    // Exact duplicate source from same provider+URL returns false
    const savedDup = await store.saveSource({
      content_id: topic.id,
      source_provider: 'crossref',
      source_type: 'academic',
      title: 'Procrastination and Emotion Regulation',
      authors: ['Jane Doe'],
      publication_year: 2023,
      publication_name: 'Behavioral Science',
      doi: '10.1000/sync-1',
      source_url: 'https://doi.org/10.1000/sync-1',
      evidence_note: 'test',
      source_metadata: { abstract: 'Should not overwrite.' },
    });

    expect(savedOa).toBe(true);
    expect(savedCr).toBe(true);
    expect(savedDup).toBe(false);

    // Distinct paper with same title but DIFFERENT explicit DOI must NOT merge
    await store.saveSource({
      content_id: topic.id,
      source_provider: 'openalex',
      source_type: 'academic',
      title: 'Procrastination and Emotion Regulation',
      authors: ['Other Author'],
      publication_year: 2024,
      publication_name: 'Reply Journal',
      doi: '10.1000/sync-2-correction',
      source_url: 'https://doi.org/10.1000/sync-2-correction',
      evidence_note: 'test',
      source_metadata: { abstract: null },
    });

    // Paper without DOI deduplicates by normalized title
    await store.saveSource({
      content_id: topic.id,
      source_provider: 'openalex',
      source_type: 'academic',
      title: '  Habit <i>Loops</i> and Delay!  ',
      authors: [],
      publication_year: 2022,
      publication_name: null,
      doi: null,
      source_url: 'https://openalex.org/W-title-1',
      evidence_note: 'test',
      source_metadata: { abstract: null },
    });
    await store.saveSource({
      content_id: topic.id,
      source_provider: 'crossref',
      source_type: 'academic',
      title: 'Habit Loops and Delay',
      authors: ['Alex Rivera'],
      publication_year: 2022,
      publication_name: 'Journal of Habits',
      doi: '10.1000/habit-resolved',
      source_url: 'https://doi.org/10.1000/habit-resolved',
      evidence_note: 'test',
      source_metadata: { abstract: 'Merged onto title-matched paper.' },
    });

    const sources = await store.listSources(topic.id);
    const papers = await store.listPapers(topic.id);
    const evals = await store.listEvaluations();

    expect(sources).toHaveLength(5);
    expect(papers).toHaveLength(3);

    const synced1 = papers.find((p) => p.doi === '10.1000/sync-1');
    expect(synced1?.id).toBe(buildCanonicalPaperId(topic.id, 'Procrastination and Emotion Regulation', '10.1000/sync-1'));
    expect(synced1?.abstract).toBe('Full abstract from Crossref provider.');
    expect(synced1?.authors).toEqual(['Jane Doe']);
    expect(synced1?.publication_name).toBe('Behavioral Science');
    expect((synced1?.metadata.providers as string[]).sort()).toEqual(['crossref', 'openalex']);

    const habitPaper = papers.find((p) => p.title.includes('Habit'));
    expect(habitPaper?.doi).toBe('10.1000/habit-resolved');
    expect(habitPaper?.abstract).toBe('Merged onto title-matched paper.');
    expect((habitPaper?.metadata.providers as string[]).sort()).toEqual(['crossref', 'openalex']);

    for (const p of papers) {
      expect(evals.find((e) => e.paper_id === p.id)?.screening_status).toBe('pending');
    }
  });

  it('Supabase saveSource syncs research_papers and pending research_evaluations without duplicates or overwriting completed evaluations', async () => {
    configureStagingSupabase();
    const db: FakeSupabaseState = {
      sources: [],
      papers: [],
      evaluations: new Map(),
    };
    vi.stubGlobal('fetch', createFakeSupabaseFetch(db));

    // OpenAlex source first (no abstract)
    await store.saveSource({
      content_id: CONTENT_ID,
      source_provider: 'openalex',
      source_type: 'academic',
      title: 'Mood Repair and Procrastination',
      authors: ['Sirois'],
      publication_year: 2021,
      publication_name: 'Psych Compass',
      doi: 'https://doi.org/10.1111/Mood.1',
      source_url: 'https://openalex.org/W-mood-1',
      evidence_note: 'oa',
      source_metadata: { abstract: '   ' },
    });

    expect(db.sources).toHaveLength(1);
    expect(db.papers).toHaveLength(1);
    expect(db.papers[0].doi).toBe('10.1111/mood.1');
    expect(db.papers[0].abstract).toBeNull();
    expect(db.evaluations.get(db.papers[0].id)?.screening_status).toBe('pending');

    // Simulate completed evaluation — subsequent provider sync must NOT reset it to pending
    db.evaluations.set(db.papers[0].id, {
      paper_id: db.papers[0].id,
      screening_status: 'relevant',
      relevance_score: 92,
      screening_reason: 'Already evaluated',
      evaluator_version: 'rule-based-v1',
      evaluated_at: '2026-12-28T00:00:00.000Z',
    });

    // Crossref source for the SAME normalized DOI supplies an abstract
    await store.saveSource({
      content_id: CONTENT_ID,
      source_provider: 'crossref',
      source_type: 'academic',
      title: 'Mood Repair and Procrastination',
      authors: ['Fuschia Sirois'],
      publication_year: 2021,
      publication_name: 'Psych Compass',
      doi: '10.1111/mood.1',
      source_url: 'https://doi.org/10.1111/mood.1',
      evidence_note: 'cr',
      source_metadata: { abstract: 'Crossref supplied abstract text.' },
    });

    expect(db.sources).toHaveLength(2); // Both provider-specific source records preserved
    expect(db.papers).toHaveLength(1); // Single deduplicated paper
    expect(db.papers[0].abstract).toBe('Crossref supplied abstract text.');
    expect(db.papers[0].authors).toEqual(['Sirois']); // Existing non-empty field preserved
    expect((db.papers[0].metadata.providers as string[]).sort()).toEqual(['crossref', 'openalex']);
    expect(db.evaluations.get(db.papers[0].id)?.screening_status).toBe('relevant');
    expect(db.evaluations.get(db.papers[0].id)?.relevance_score).toBe(92);

    // Existing legacy paper row (non-deterministic ID) must be reused by normalized title fallback
    db.papers.push({
      id: 'legacy-paper-uuid-999',
      content_id: CONTENT_ID,
      title: 'Legacy Title Only Study',
      doi: null,
      abstract: 'Keep existing abstract.',
      authors: ['Legacy Author'],
      publication_year: 2020,
      publication_name: 'Old Journal',
      source_url: null,
      metadata: {},
    });

    await store.saveSource({
      content_id: CONTENT_ID,
      source_provider: 'crossref',
      source_type: 'academic',
      title: 'legacy title-only study!',
      authors: ['New Author'],
      publication_year: 2020,
      publication_name: 'New Journal',
      doi: null,
      source_url: 'https://example.org/legacy-study',
      evidence_note: 'test',
      source_metadata: { abstract: 'Should not overwrite existing abstract.' },
    });

    expect(db.papers.filter((p) => p.title.toLowerCase().includes('legacy'))).toHaveLength(1);
    const legacy = db.papers.find((p) => p.id === 'legacy-paper-uuid-999');
    expect(legacy?.abstract).toBe('Keep existing abstract.');
    expect(db.evaluations.get('legacy-paper-uuid-999')?.screening_status).toBe('pending');
  });

  it('backfills 38 existing Supabase research_sources idempotently so enrichment, recovery, and evaluation all work on the same contentId', async () => {
    configureStagingSupabase();
    const db: FakeSupabaseState = {
      sources: [],
      papers: [],
      evaluations: new Map(),
    };

    // Seed 38 pre-existing collected sources (zero papers, zero evaluations):
    // - 20 OpenAlex papers with DOIs (10 missing abstracts, 10 with abstracts)
    // - 10 Crossref overlapping sources matching OpenAlex DOIs 1..10 (should NOT duplicate papers)
    // - 5 Crossref-only papers with DOIs (missing abstracts)
    // - 3 sources without DOIs (2 refer to the same title => 2 distinct title-only papers)
    for (let i = 1; i <= 20; i++) {
      db.sources.push({
        id: `existing-oa-${i}`,
        content_id: CONTENT_ID,
        source_provider: 'openalex',
        source_type: 'academic',
        title: `Procrastination Study ${i}`,
        authors: [`Author ${i}`],
        publication_year: 2023,
        publication_name: 'Behavior Journal',
        doi: `10.1000/study-${i}`,
        source_url: `https://doi.org/10.1000/study-${i}`,
        evidence_note: 'collected',
        source_metadata: {
          abstract: i > 10 ? `Long abstract for procrastination study ${i} discussing emotion regulation.` : null,
        },
        created_at: new Date(1700000000000 + i * 1000).toISOString(),
      });
    }
    for (let i = 1; i <= 10; i++) {
      db.sources.push({
        id: `existing-cr-overlap-${i}`,
        content_id: CONTENT_ID,
        source_provider: 'crossref',
        source_type: 'academic',
        title: `Procrastination Study ${i}`,
        authors: [`Author ${i}`],
        publication_year: 2023,
        publication_name: 'Behavior Journal',
        doi: `https://doi.org/10.1000/STUDY-${i}.`,
        source_url: `https://api.crossref.org/works/10.1000/study-${i}`,
        evidence_note: 'collected',
        source_metadata: { abstract: null },
        created_at: new Date(1700000100000 + i * 1000).toISOString(),
      });
    }
    for (let i = 21; i <= 25; i++) {
      db.sources.push({
        id: `existing-cr-only-${i}`,
        content_id: CONTENT_ID,
        source_provider: 'crossref',
        source_type: 'academic',
        title: `Procrastination Study ${i}`,
        authors: [`Author ${i}`],
        publication_year: 2022,
        publication_name: 'Psych Science',
        doi: `10.1000/study-${i}`,
        source_url: `https://doi.org/10.1000/study-${i}`,
        evidence_note: 'collected',
        source_metadata: { abstract: null },
        created_at: new Date(1700000200000 + i * 1000).toISOString(),
      });
    }
    db.sources.push(
      {
        id: 'existing-nodoi-1',
        content_id: CONTENT_ID,
        source_provider: 'openalex',
        source_type: 'academic',
        title: 'Task Delay Without DOI Alpha',
        authors: ['No DOI Author'],
        publication_year: 2021,
        publication_name: null,
        doi: null,
        source_url: 'https://openalex.org/W-nodoi-1',
        evidence_note: 'collected',
        source_metadata: { abstract: null },
        created_at: new Date(1700000301000).toISOString(),
      },
      {
        id: 'existing-nodoi-2',
        content_id: CONTENT_ID,
        source_provider: 'crossref',
        source_type: 'academic',
        title: 'Task Delay Without DOI Alpha!',
        authors: ['No DOI Author'],
        publication_year: 2021,
        publication_name: 'Working Papers',
        doi: null,
        source_url: 'https://example.org/nodoi-alpha',
        evidence_note: 'collected',
        source_metadata: { abstract: null },
        created_at: new Date(1700000302000).toISOString(),
      },
      {
        id: 'existing-nodoi-3',
        content_id: CONTENT_ID,
        source_provider: 'openalex',
        source_type: 'academic',
        title: 'Task Delay Without DOI Beta',
        authors: ['Second Author'],
        publication_year: 2020,
        publication_name: null,
        doi: null,
        source_url: 'https://openalex.org/W-nodoi-3',
        evidence_note: 'collected',
        source_metadata: { abstract: null },
        created_at: new Date(1700000303000).toISOString(),
      },
    );

    expect(db.sources).toHaveLength(38);
    vi.stubGlobal('fetch', createFakeSupabaseFetch(db));

    // Before backfill: enrichment sees 0 papers
    const before = await runEnrichResearch(CONTENT_ID);
    expect(before.totalMissing).toBe(0);

    // Run backfill once -> 20 DOI + 5 Crossref-only DOI + 2 unique title-only = 27 unique papers
    const firstBackfill = await store.backfillPapersFromSources(CONTENT_ID);
    expect(firstBackfill.sourcesScanned).toBe(38);
    expect(firstBackfill.papersCreated).toBe(27);
    expect(db.sources).toHaveLength(38); // All 38 source rows preserved untouched
    expect(db.papers).toHaveLength(27);
    expect(db.evaluations.size).toBe(27);

    // Re-run backfill -> strictly idempotent (0 new papers created)
    const secondBackfill = await store.backfillPapersFromSources(CONTENT_ID);
    expect(secondBackfill.papersCreated).toBe(0);
    expect(secondBackfill.papersMatched).toBe(38);
    expect(db.papers).toHaveLength(27);
    expect(db.evaluations.size).toBe(27);

    // Enrichment sees all 17 papers missing abstracts (10 OA + 5 CR-only + 2 no-DOI)
    const enrichRes = await runEnrichResearch(CONTENT_ID);
    expect(enrichRes.totalMissing).toBe(17);
    expect(enrichRes.enriched).toBe(15);
    expect(enrichRes.noDoi).toBe(2);

    // Abstract recovery sees only the 2 remaining no-DOI papers missing abstracts
    const recoverRes = await runRecoverAbstracts(CONTENT_ID);
    expect(recoverRes.missingFound).toBe(2);

    // Evaluation scores all 27 papers on the same contentId
    const evalRes = await runEvaluateResearch({ contentId: CONTENT_ID });
    expect(evalRes.newEvaluations).toBe(27);
    expect(evalRes.relevant).toBe(25);
    expect(evalRes.irrelevant).toBe(2);
  });

  it('Stage 2A.3 migration grants INSERT on research_papers to service_role only and safely backfills without destructive SQL', () => {
    const sqlPath = path.resolve(
      'supabase/migrations/202612280002_stage2a3_research_papers_sync_and_backfill.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const codeOnly = sql
      .split('\n')
      .map((line) => {
        const idx = line.indexOf('--');
        return idx === -1 ? line : line.slice(0, idx);
      })
      .join('\n');

    expect(codeOnly).toMatch(/grant\s+insert\s+on\s+table\s+public\.research_papers\s+to\s+service_role\s*;/i);
    expect(codeOnly).not.toMatch(/\bto\s+(?:anon|authenticated|public)\b/i);
    expect(codeOnly).not.toMatch(/\b(drop|truncate|delete\s+from|disable\s+row\s+level\s+security)\b/i);
    expect(codeOnly).toMatch(/pg_catalog\.sha256/i);
    expect(codeOnly).toMatch(/on\s+conflict\s*\(id\)\s*do\s+nothing/i);
    expect(codeOnly).toMatch(/on\s+conflict\s*\(paper_id\)\s*do\s+nothing/i);
    expect(codeOnly).not.toMatch(/alter\s+table\s+public\.research_sources/i);
  });
});
