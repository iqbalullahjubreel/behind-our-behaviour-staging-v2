import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { STAGING_ENV_KEYS, getStagingEnvPresence, loadServerConfig } from '../src/server/config.js';
import {
  SupabaseMediaStorageProvider,
  setMediaStorageProviderForTests,
} from '../src/server/mediaStorage.js';
import {
  InMemoryStorageRepository,
  SupabaseStorageRepository,
  resetLastVerificationForTests,
  resetWriteHealthForTests,
  setStorageRepositoryForTests,
  verifyStorageConnectivity,
} from '../src/server/repository.js';

const FAKE_SECRET = 'sb_secret_super_sensitive_staging_token_value_12345';
const FAKE_URL = 'https://staging-demo-ref.supabase.co';
const FAKE_BUCKET = 'bohb-staging-media';

describe('Stage 2B — Staging Storage Health & Verification', () => {
  beforeEach(() => {
    setStorageRepositoryForTests(new InMemoryStorageRepository());
    setMediaStorageProviderForTests(null);
    resetLastVerificationForTests();
    resetWriteHealthForTests();
  });

  afterEach(() => {
    setStorageRepositoryForTests(null);
    setMediaStorageProviderForTests(null);
    resetLastVerificationForTests();
    resetWriteHealthForTests();
    vi.restoreAllMocks();
  });

  it('getStagingEnvPresence returns booleans only and never leaks values', () => {
    const presence = getStagingEnvPresence({
      APP_ENV: 'staging',
      SUPABASE_URL: FAKE_URL,
      SUPABASE_SECRET_KEY: FAKE_SECRET,
    } as NodeJS.ProcessEnv);

    expect(presence.totalCount).toBe(STAGING_ENV_KEYS.length);
    expect(presence.configuredCount).toBe(3);
    expect(presence.keys.APP_ENV).toBe(true);
    expect(presence.keys.SUPABASE_URL).toBe(true);
    expect(presence.keys.SUPABASE_SECRET_KEY).toBe(true);
    expect(presence.keys.STAGING_MEDIA_BUCKET).toBe(false);
    expect(presence.missingKeys).toContain('STAGING_MEDIA_BUCKET');

    const serialized = JSON.stringify(presence);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain(FAKE_URL);
  });

  it('guards /api/storage/status (auth) and POST /api/storage/verify (ADMIN only)', async () => {
    const authProvider = new MockTestAuthProvider();
    const app = createApp({
      config: loadServerConfig({ APP_ENV: 'test' } as NodeJS.ProcessEnv),
      authProvider,
      registerFallbacks: false,
    });

    const viewerToken = (await authProvider.issueTestToken('test-viewer')).token;
    const researcherToken = (await authProvider.issueTestToken('test-researcher')).token;
    const adminToken = (await authProvider.issueTestToken('test-admin')).token;

    // Unauthenticated
    const statusUnauth = await request(app).get('/api/storage/status');
    expect(statusUnauth.status).toBe(401);

    const verifyUnauth = await request(app).post('/api/storage/verify');
    expect(verifyUnauth.status).toBe(401);

    // Status works for authenticated user and includes additive envPresence & lastVerification
    const statusAuth = await request(app)
      .get('/api/storage/status')
      .set('Authorization', `Bearer ${researcherToken}`);
    expect(statusAuth.status).toBe(200);
    expect(statusAuth.body.envPresence).toBeDefined();
    expect(statusAuth.body.lastVerification).toBeNull();
    expect(statusAuth.body.mediaStorage.roundTripVerified).toBe(false);

    // Verify denied for VIEWER and RESEARCHER
    const verifyViewer = await request(app)
      .post('/api/storage/verify')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(verifyViewer.status).toBe(403);

    const verifyResearcher = await request(app)
      .post('/api/storage/verify')
      .set('Authorization', `Bearer ${researcherToken}`);
    expect(verifyResearcher.status).toBe(403);

    // Verify allowed for ADMIN and honestly reports unconfigured local mode
    const verifyAdmin = await request(app)
      .post('/api/storage/verify')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(verifyAdmin.status).toBe(200);
    expect(verifyAdmin.body.ok).toBe(true);
    expect(verifyAdmin.body.verification.overallStatus).toBe('not_configured_local');
    expect(verifyAdmin.body.verification.database.connected).toBe(false);
    expect(verifyAdmin.body.verification.database.durable).toBe(false);
    expect(verifyAdmin.body.verification.database.liveVerified).toBe(false);
    expect(verifyAdmin.body.verification.media.connected).toBe(false);
    expect(verifyAdmin.body.verification.media.durable).toBe(false);
    expect(verifyAdmin.body.verification.media.roundTripVerified).toBe(false);
    expect(verifyAdmin.body.status.lastVerification).toBeTruthy();
  });

  it('does NOT mark SupabaseMediaStorageProvider liveVerified on 404 responses', async () => {
    const fetch404 = vi.fn(async () => new Response('Not found', { status: 404 }));
    const provider = new SupabaseMediaStorageProvider({
      supabaseUrl: FAKE_URL,
      secretKey: FAKE_SECRET,
      bucket: FAKE_BUCKET,
      fetchImpl: fetch404 as unknown as typeof fetch,
    });

    expect(await provider.getObject('healthchecks/missing.txt')).toBeNull();
    expect(provider.isLiveVerified()).toBe(false);
    expect(await provider.exists('healthchecks/missing.txt')).toBe(false);
    expect(provider.isLiveVerified()).toBe(false);
    expect(await provider.deleteObject('healthchecks/missing.txt')).toBe(false);
    expect(provider.isLiveVerified()).toBe(false);
    expect(provider.isRoundTripVerified()).toBe(false);
  });

  it('reports verified_durable only when authenticated DB read and bucket write/read-back match succeed', async () => {
    const objects = new Map<string, Buffer>();
    const mediaFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const key = url.split(`/storage/v1/object/${FAKE_BUCKET}/`)[1] || '';

      if (method === 'POST') {
        const body = init?.body as Uint8Array;
        objects.set(key, Buffer.from(body));
        return new Response(JSON.stringify({ Key: key }), { status: 200 });
      }
      if (method === 'GET') {
        const buf = objects.get(key);
        if (!buf) return new Response('not found', { status: 404 });
        return new Response(new Uint8Array(buf), { status: 200 });
      }
      if (method === 'DELETE') {
        const existed = objects.delete(key);
        return new Response(JSON.stringify({ deleted: existed }), { status: existed ? 200 : 404 });
      }
      return new Response('unexpected', { status: 405 });
    });

    const repo = new SupabaseStorageRepository();
    vi.spyOn(repo, 'listDossiers').mockResolvedValue([]);
    setStorageRepositoryForTests(repo);

    const media = new SupabaseMediaStorageProvider({
      supabaseUrl: FAKE_URL,
      secretKey: FAKE_SECRET,
      bucket: FAKE_BUCKET,
      fetchImpl: mediaFetch as unknown as typeof fetch,
    });
    setMediaStorageProviderForTests(media);

    const report = await verifyStorageConnectivity();
    expect(report.overallStatus).toBe('verified_durable');
    expect(report.database.connected).toBe(true);
    expect(report.database.durable).toBe(true);
    expect(report.media.connected).toBe(true);
    expect(report.media.roundTripVerified).toBe(true);
    expect(report.media.durable).toBe(true);
    expect(report.media.cleanupOk).toBe(true);
    expect(objects.size).toBe(0);
  });

  it('fails closed on read-back mismatch and scrubs secrets from DB and bucket errors', async () => {
    const mismatchFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method || 'GET';
      if (method === 'POST') return new Response('{}', { status: 200 });
      if (method === 'GET') return new Response(Buffer.from('corrupted-bytes'), { status: 200 });
      if (method === 'DELETE') return new Response('{}', { status: 200 });
      return new Response('nope', { status: 405 });
    });

    const repo = new SupabaseStorageRepository();
    vi.spyOn(repo, 'listDossiers').mockRejectedValue(
      new Error(`Connection rejected with token ${FAKE_SECRET}`),
    );
    setStorageRepositoryForTests(repo);

    const media = new SupabaseMediaStorageProvider({
      supabaseUrl: FAKE_URL,
      secretKey: FAKE_SECRET,
      bucket: FAKE_BUCKET,
      fetchImpl: mismatchFetch as unknown as typeof fetch,
    });
    setMediaStorageProviderForTests(media);

    const report = await verifyStorageConnectivity();
    expect(report.overallStatus).toBe('error');
    expect(report.database.connected).toBe(false);
    expect(report.database.durable).toBe(false);
    expect(report.media.connected).toBe(false);
    expect(report.media.roundTripVerified).toBe(false);
    expect(report.media.durable).toBe(false);
    expect(JSON.stringify(report)).not.toContain(FAKE_SECRET);

    // Also confirm bucket HTTP 500 error scrubs secret
    const failingMedia = new SupabaseMediaStorageProvider({
      supabaseUrl: FAKE_URL,
      secretKey: FAKE_SECRET,
      bucket: FAKE_BUCKET,
      fetchImpl: vi.fn(
        async () => new Response(`bad auth Bearer ${FAKE_SECRET}`, { status: 500 }),
      ) as unknown as typeof fetch,
    });
    const probe = await failingMedia.verifyRoundTrip();
    expect(probe.ok).toBe(false);
    expect(probe.roundTripVerified).toBe(false);
    expect(probe.durable).toBe(false);
    expect(probe.error).not.toContain(FAKE_SECRET);
  });
});
