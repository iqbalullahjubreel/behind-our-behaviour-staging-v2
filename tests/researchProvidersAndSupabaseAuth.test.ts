import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCollectResearch } from '../src/server/collectResearch.js';
import {
  assertSafeEnvironmentConfig,
  buildSupabaseAuthHeaders,
  classifySupabaseKey,
  getSupabaseConnectionDiagnostics,
} from '../src/server/config.js';
import { runEnrichResearch } from '../src/server/enrichResearch.js';
import { SupabaseMediaStorageProvider } from '../src/server/mediaStorage.js';
import { runRecoverAbstracts } from '../src/server/recoverAbstracts.js';
import {
  InMemoryStorageRepository,
  SupabaseStorageRepository,
  resetLastVerificationForTests,
  resetWriteHealthForTests,
  setStorageRepositoryForTests,
  verifyStorageConnectivity,
} from '../src/server/repository.js';
import { resetMockStoreForTests, store } from '../src/server/store.js';
import { buildOpenAlexHeaders, fetchJsonWithTimeout } from '../src/server/textUtils.js';

const FAKE_OPENALEX_KEY = 'oa_secret_test_key_never_log_987654321';
const FAKE_SB_SECRET = 'sb_secret_staging_test_only_key_abcdef123456';
const FAKE_SB_PUBLISHABLE = 'sb_publishable_staging_test_only_key_123456';
const STAGING_REF = 'stgtestref01';
const STAGING_HOST = `${STAGING_REF}.supabase.co`;
const STAGING_URL = `https://${STAGING_HOST}`;

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = 'fake_signature_segment_for_unit_tests_only';
  return `${header}.${body}.${sig}`;
}

function getHeaderValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  return new Headers(headers).get(name);
}

const ENV_SNAPSHOT_KEYS = [
  'APP_ENV',
  'OPENALEX_API_KEY',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
  'STAGING_SUPABASE_VERIFIED',
  'STAGING_SUPABASE_TARGET_ENV',
  'STAGING_SUPABASE_ALLOWED_HOST',
  'STAGING_ALLOW_REMOTE_SUPABASE',
  'STAGING_SUPABASE_PROJECT_REF',
] as const;

describe('OpenAlex API key integration & secret redaction', () => {
  const savedEnv: Partial<Record<(typeof ENV_SNAPSHOT_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    for (const key of ENV_SNAPSHOT_KEYS) {
      savedEnv[key] = process.env[key];
    }
    delete process.env.OPENALEX_API_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.STAGING_SUPABASE_VERIFIED;
    delete process.env.STAGING_SUPABASE_TARGET_ENV;
    delete process.env.STAGING_SUPABASE_ALLOWED_HOST;
    delete process.env.STAGING_ALLOW_REMOTE_SUPABASE;
    delete process.env.STAGING_SUPABASE_PROJECT_REF;
    process.env.APP_ENV = 'test';
    assertSafeEnvironmentConfig();
    resetMockStoreForTests();
    setStorageRepositoryForTests(new InMemoryStorageRepository());
  });

  afterEach(() => {
    for (const key of ENV_SNAPSHOT_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    assertSafeEnvironmentConfig();
    setStorageRepositoryForTests(null);
    vi.restoreAllMocks();
  });

  it('buildOpenAlexHeaders attaches Bearer token only when OPENALEX_API_KEY is configured', () => {
    expect(buildOpenAlexHeaders({} as NodeJS.ProcessEnv).Authorization).toBeUndefined();
    expect(buildOpenAlexHeaders({ OPENALEX_API_KEY: '   ' } as NodeJS.ProcessEnv).Authorization).toBeUndefined();

    const headers = buildOpenAlexHeaders({
      OPENALEX_API_KEY: `  ${FAKE_OPENALEX_KEY}  `,
    } as NodeJS.ProcessEnv);
    expect(headers.Authorization).toBe(`Bearer ${FAKE_OPENALEX_KEY}`);
    expect(headers.Accept).toBe('application/json');
  });

  it('runCollectResearch sends Authorization Bearer to OpenAlex only (never in URL, never to Crossref)', async () => {
    process.env.OPENALEX_API_KEY = FAKE_OPENALEX_KEY;
    const calls: Array<{ url: string; auth: string | null }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, auth: getHeaderValue(init?.headers, 'authorization') });
      if (url.includes('api.openalex.org')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W123',
                doi: 'https://doi.org/10.1037/test-oa',
                title: 'Procrastination and mood regulation',
                publication_year: 2024,
                abstract_inverted_index: { Procrastination: [0], involves: [1], mood: [2] },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 });
    });

    const result = await runCollectResearch({
      searchPhrases: ['procrastination emotion'],
      resultsPerSearch: 2,
    });
    expect(result).not.toBeNull();

    const oaCalls = calls.filter((c) => c.url.includes('api.openalex.org'));
    const crCalls = calls.filter((c) => c.url.includes('api.crossref.org'));
    expect(oaCalls.length).toBeGreaterThan(0);
    expect(crCalls.length).toBeGreaterThan(0);

    for (const c of oaCalls) {
      expect(c.url).not.toContain('api_key=');
      expect(c.url).not.toContain(FAKE_OPENALEX_KEY);
      expect(c.auth).toBe(`Bearer ${FAKE_OPENALEX_KEY}`);
    }
    for (const c of crCalls) {
      expect(c.auth).toBeNull();
    }
  });

  it('runCollectResearch works unauthenticated when OPENALEX_API_KEY is unset', async () => {
    const oaAuthHeaders: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api.openalex.org')) {
        oaAuthHeaders.push(getHeaderValue(init?.headers, 'authorization'));
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 });
    });

    const result = await runCollectResearch({
      searchPhrases: ['procrastination'],
      resultsPerSearch: 2,
    });
    expect(result).not.toBeNull();
    expect(oaAuthHeaders.length).toBeGreaterThan(0);
    expect(oaAuthHeaders.every((h) => h === null)).toBe(true);
  });

  it('runEnrichResearch sends OPENALEX_API_KEY to OpenAlex only and omits when unset', async () => {
    process.env.OPENALEX_API_KEY = FAKE_OPENALEX_KEY;
    const calls: Array<{ url: string; auth: string | null }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, auth: getHeaderValue(init?.headers, 'authorization') });
      if (url.includes('api.crossref.org')) {
        return new Response(JSON.stringify({ message: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await runEnrichResearch();
    const oaCalls = calls.filter((c) => c.url.includes('api.openalex.org'));
    const crCalls = calls.filter((c) => c.url.includes('api.crossref.org'));
    expect(oaCalls.length).toBeGreaterThan(0);
    expect(crCalls.length).toBeGreaterThan(0);
    for (const c of oaCalls) {
      expect(c.url).not.toContain('api_key=');
      expect(c.auth).toBe(`Bearer ${FAKE_OPENALEX_KEY}`);
    }
    for (const c of crCalls) {
      expect(c.auth).toBeNull();
    }
  });

  it('runRecoverAbstracts sends OPENALEX_API_KEY on both DOI and title-search OpenAlex lookups', async () => {
    process.env.OPENALEX_API_KEY = FAKE_OPENALEX_KEY;
    const topic = await store.getNextTopic();
    expect(topic).not.toBeNull();

    // Add a paper without DOI to exercise the OpenAlex title-search branch too
    await store.saveSource({
      content_id: topic!.id,
      source_provider: 'crossref',
      source_type: 'journal_article',
      title: 'Temporal discounting and procrastination without DOI',
      authors: ['Ada Lovelace'],
      publication_year: 2024,
      publication_name: 'Journal of Behavioral Science',
      doi: null,
      source_url: 'https://example.org/paper-no-doi',
      evidence_note: 'unit test',
      source_metadata: {},
    });

    const oaCalls: Array<{ url: string; auth: string | null }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api.openalex.org')) {
        oaCalls.push({ url, auth: getHeaderValue(init?.headers, 'authorization') });
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 });
    });

    await runRecoverAbstracts(topic!.id);

    const doiLookup = oaCalls.filter((c) => c.url.includes('/works/https://doi.org/'));
    const searchLookup = oaCalls.filter((c) => c.url.includes('/works?search='));
    expect(doiLookup.length).toBeGreaterThan(0);
    expect(searchLookup.length).toBeGreaterThan(0);
    for (const c of oaCalls) {
      expect(c.url).not.toContain('api_key=');
      expect(c.auth).toBe(`Bearer ${FAKE_OPENALEX_KEY}`);
    }
  });

  it('scrubs OPENALEX_API_KEY from HTTP error bodies in fetchJsonWithTimeout and pipeline logs', async () => {
    process.env.OPENALEX_API_KEY = FAKE_OPENALEX_KEY;
    const echoedError = `${'x'.repeat(285)} invalid key Bearer ${FAKE_OPENALEX_KEY}`;

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(echoedError, { status: 401 }),
    );

    await expect(
      fetchJsonWithTimeout('https://api.openalex.org/works?search=test', {
        headers: buildOpenAlexHeaders(),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return (
        msg.includes('HTTP 401') &&
        !msg.includes(FAKE_OPENALEX_KEY) &&
        !msg.includes(FAKE_OPENALEX_KEY.slice(0, 12))
      );
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('api.openalex.org')) {
        return new Response(`invalid key Bearer ${FAKE_OPENALEX_KEY}`, { status: 401 });
      }
      return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 });
    });

    const result = await runCollectResearch({
      searchPhrases: ['procrastination'],
      resultsPerSearch: 1,
    });
    expect(result).not.toBeNull();
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('[REDACTED]');
    expect(serialized).not.toContain(FAKE_OPENALEX_KEY);
  });
});

describe('Supabase authentication headers & credential-free diagnostics', () => {
  const savedEnv: Partial<Record<(typeof ENV_SNAPSHOT_KEYS)[number], string | undefined>> = {};

  function configureStagingSupabase(secretKey: string, url = STAGING_URL, declaredRef = STAGING_REF) {
    const parsed = new URL(url);
    process.env.APP_ENV = 'staging';
    process.env.SUPABASE_URL = url;
    process.env.SUPABASE_SECRET_KEY = secretKey;
    process.env.STAGING_SUPABASE_VERIFIED = 'true';
    process.env.STAGING_SUPABASE_TARGET_ENV = 'staging';
    process.env.STAGING_SUPABASE_ALLOWED_HOST = parsed.hostname;
    process.env.STAGING_ALLOW_REMOTE_SUPABASE = 'true';
    process.env.STAGING_SUPABASE_PROJECT_REF = declaredRef;
    assertSafeEnvironmentConfig();
  }

  beforeEach(() => {
    for (const key of ENV_SNAPSHOT_KEYS) {
      savedEnv[key] = process.env[key];
    }
    resetLastVerificationForTests();
    resetWriteHealthForTests();
    setStorageRepositoryForTests(null);
  });

  afterEach(() => {
    for (const key of ENV_SNAPSHOT_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    assertSafeEnvironmentConfig();
    resetLastVerificationForTests();
    resetWriteHealthForTests();
    setStorageRepositoryForTests(null);
    vi.restoreAllMocks();
  });

  it('classifies Supabase key kinds and omits Authorization Bearer for opaque sb_secret_ keys', () => {
    const serviceJwt = makeFakeJwt({ role: 'service_role', ref: STAGING_REF });
    const anonJwt = makeFakeJwt({ role: 'anon', ref: STAGING_REF });

    expect(classifySupabaseKey(FAKE_SB_SECRET)).toEqual({
      keyKind: 'sb_secret',
      effectiveRoleClaim: 'service_role',
      jwtProjectRef: null,
      authHeaderMode: 'apikey_only',
    });
    expect(classifySupabaseKey(FAKE_SB_PUBLISHABLE)).toEqual({
      keyKind: 'sb_publishable',
      effectiveRoleClaim: 'publishable',
      jwtProjectRef: null,
      authHeaderMode: 'apikey_only',
    });
    expect(classifySupabaseKey(serviceJwt)).toEqual({
      keyKind: 'jwt_service_role',
      effectiveRoleClaim: 'service_role',
      jwtProjectRef: STAGING_REF,
      authHeaderMode: 'apikey_and_bearer_jwt',
    });
    expect(classifySupabaseKey(anonJwt).keyKind).toBe('jwt_anon');

    const opaqueHeaders = buildSupabaseAuthHeaders(FAKE_SB_SECRET, { Accept: 'application/json' });
    expect(opaqueHeaders.apikey).toBe(FAKE_SB_SECRET);
    expect(opaqueHeaders.Authorization).toBeUndefined();

    const jwtHeaders = buildSupabaseAuthHeaders(serviceJwt, { Accept: 'application/json' });
    expect(jwtHeaders.apikey).toBe(serviceJwt);
    expect(jwtHeaders.Authorization).toBe(`Bearer ${serviceJwt}`);
  });

  it('store.saveSource sends apikey only for sb_secret_ keys and both headers for legacy JWT keys', async () => {
    const sampleSource = {
      content_id: 'cc8c1312-3167-4af1-a4d5-e833ccce701b',
      source_provider: 'crossref' as const,
      source_type: 'journal_article',
      title: 'Crossref persistence test',
      authors: ['Test Author'],
      publication_year: 2025,
      publication_name: 'Test Journal',
      doi: '10.1234/crossref-test',
      source_url: 'https://doi.org/10.1234/crossref-test',
      evidence_note: 'test',
      source_metadata: {},
    };

    const captured: Array<{ url: string; apikey: string | null; auth: string | null; prefer: string | null }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      captured.push({
        url: String(input),
        apikey: getHeaderValue(init?.headers, 'apikey'),
        auth: getHeaderValue(init?.headers, 'authorization'),
        prefer: getHeaderValue(init?.headers, 'prefer'),
      });
      return new Response('', { status: 201 });
    });

    // 1. Opaque sb_secret_ key (all requests: research_sources, research_papers, research_evaluations)
    configureStagingSupabase(FAKE_SB_SECRET);
    await store.saveSource(sampleSource);
    const opaqueSourceCall = captured.find((c) => c.url.includes('/research_sources'));
    expect(opaqueSourceCall?.url).toBe(
      `${STAGING_URL}/rest/v1/research_sources?on_conflict=content_id%2Csource_provider%2Csource_url`,
    );
    expect(opaqueSourceCall?.prefer).toBe('resolution=ignore-duplicates,return=minimal');
    expect(captured.length).toBeGreaterThanOrEqual(3);
    for (const call of captured) {
      expect(call.apikey).toBe(FAKE_SB_SECRET);
      expect(call.auth).toBeNull();
    }

    // 2. Legacy service_role JWT
    captured.length = 0;
    const serviceJwt = makeFakeJwt({ role: 'service_role', ref: STAGING_REF });
    configureStagingSupabase(serviceJwt);
    await store.saveSource(sampleSource);
    const jwtSourceCall = captured.find((c) => c.url.includes('/research_sources'));
    expect(jwtSourceCall?.url).toBe(
      `${STAGING_URL}/rest/v1/research_sources?on_conflict=content_id%2Csource_provider%2Csource_url`,
    );
    expect(captured.length).toBeGreaterThanOrEqual(3);
    for (const call of captured) {
      expect(call.apikey).toBe(serviceJwt);
      expect(call.auth).toBe(`Bearer ${serviceJwt}`);
    }
  });

  it('SupabaseStorageRepository and SupabaseMediaStorageProvider omit Authorization Bearer for sb_secret_ keys', async () => {
    configureStagingSupabase(FAKE_SB_SECRET);
    const repoHeaders: Array<{ apikey: string | null; auth: string | null }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      repoHeaders.push({
        apikey: getHeaderValue(init?.headers, 'apikey'),
        auth: getHeaderValue(init?.headers, 'authorization'),
      });
      return new Response('[]', { status: 200 });
    });

    const repo = new SupabaseStorageRepository();
    await repo.listDossiers();
    expect(repoHeaders[0].apikey).toBe(FAKE_SB_SECRET);
    expect(repoHeaders[0].auth).toBeNull();

    const mediaHeaders: Array<{ apikey: string | null; auth: string | null }> = [];
    const media = new SupabaseMediaStorageProvider({
      supabaseUrl: STAGING_URL,
      secretKey: FAKE_SB_SECRET,
      bucket: 'bohb-staging-media',
      fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
        mediaHeaders.push({
          apikey: getHeaderValue(init?.headers, 'apikey'),
          auth: getHeaderValue(init?.headers, 'authorization'),
        });
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });

    await media.putObject('healthchecks/auth-check.txt', Buffer.from('ok'), 'text/plain');
    expect(mediaHeaders[0].apikey).toBe(FAKE_SB_SECRET);
    expect(mediaHeaders[0].auth).toBeNull();
  });

  it('store.saveSource and SupabaseStorageRepository scrub secrets and attach safe diagnostic tags on HTTP 403', async () => {
    configureStagingSupabase(FAKE_SB_SECRET);
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(`permission denied for table research_sources token=${FAKE_SB_SECRET}`, {
          status: 403,
        }),
    );

    await expect(
      store.saveSource({
        content_id: 'cc8c1312-3167-4af1-a4d5-e833ccce701b',
        source_provider: 'crossref',
        source_type: 'journal_article',
        title: 'Blocked insert test',
        authors: [],
        publication_year: 2025,
        publication_name: null,
        doi: '10.1234/blocked',
        source_url: 'https://doi.org/10.1234/blocked',
        evidence_note: 'test',
        source_metadata: {},
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return (
        msg.includes('(403)') &&
        msg.includes(`project=${STAGING_REF}`) &&
        msg.includes(`host=${STAGING_HOST}`) &&
        msg.includes('keyKind=sb_secret') &&
        msg.includes('role=service_role') &&
        msg.includes('auth=apikey_only') &&
        !msg.includes(FAKE_SB_SECRET)
      );
    });

    const repo = new SupabaseStorageRepository();
    await expect(repo.listDossiers()).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return (
        msg.includes('HTTP 403') &&
        msg.includes(`project=${STAGING_REF}`) &&
        msg.includes('keyKind=sb_secret') &&
        msg.includes('auth=apikey_only') &&
        !msg.includes(FAKE_SB_SECRET)
      );
    });
  });

  it('getSupabaseConnectionDiagnostics flags publishable keys, anon JWTs, and project ref mismatches without leaking secrets', () => {
    const publishableDiag = getSupabaseConnectionDiagnostics({
      APP_ENV: 'staging',
      SUPABASE_URL: STAGING_URL,
      SUPABASE_SECRET_KEY: FAKE_SB_PUBLISHABLE,
      STAGING_SUPABASE_PROJECT_REF: STAGING_REF,
    } as NodeJS.ProcessEnv);
    expect(publishableDiag.keyKind).toBe('sb_publishable');
    expect(publishableDiag.warnings.some((w) => w.includes('sb_publishable_'))).toBe(true);
    expect(JSON.stringify(publishableDiag)).not.toContain(FAKE_SB_PUBLISHABLE);

    const wrongRefAnonJwt = makeFakeJwt({ role: 'anon', ref: 'otherprojectref' });
    const mismatchDiag = getSupabaseConnectionDiagnostics({
      APP_ENV: 'staging',
      SUPABASE_URL: STAGING_URL,
      SUPABASE_SECRET_KEY: wrongRefAnonJwt,
      STAGING_SUPABASE_PROJECT_REF: 'differentstagingref',
    } as NodeJS.ProcessEnv);
    expect(mismatchDiag.keyKind).toBe('jwt_anon');
    expect(mismatchDiag.effectiveRoleClaim).toBe('anon');
    expect(mismatchDiag.jwtProjectRef).toBe('otherprojectref');
    expect(mismatchDiag.jwtProjectRefMatchesUrl).toBe(false);
    expect(mismatchDiag.projectRefMatchesDeclared).toBe(false);
    expect(mismatchDiag.warnings.length).toBe(3);
    expect(JSON.stringify(mismatchDiag)).not.toContain(wrongRefAnonJwt);
  });

  it('verifyStorageConnectivity reports credential-free database diagnostics on HTTP 403', async () => {
    configureStagingSupabase(FAKE_SB_SECRET);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(`permission denied for table research_dossiers key=${FAKE_SB_SECRET}`, {
        status: 403,
      }),
    );

    const repo = new SupabaseStorageRepository();
    setStorageRepositoryForTests(repo);

    const report = await verifyStorageConnectivity();
    expect(report.database.connected).toBe(false);
    expect(report.database.diagnostics).toBeDefined();
    expect(report.database.diagnostics?.projectRef).toBe(STAGING_REF);
    expect(report.database.diagnostics?.hostname).toBe(STAGING_HOST);
    expect(report.database.diagnostics?.keyKind).toBe('sb_secret');
    expect(report.database.diagnostics?.effectiveRoleClaim).toBe('service_role');
    expect(report.database.diagnostics?.authHeaderMode).toBe('apikey_only');
    expect(report.database.error).toContain(`project=${STAGING_REF}`);
    expect(JSON.stringify(report)).not.toContain(FAKE_SB_SECRET);
  });
});
