import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertSafeEnvironmentConfig } from '../src/server/config.js';
import {
  ContentQueueItem,
  resetMockStoreForTests,
  store,
} from '../src/server/store.js';

const STAGING_REF = 'stgtestref02';
const STAGING_HOST = `${STAGING_REF}.supabase.co`;
const STAGING_URL = `https://${STAGING_HOST}`;
const FAKE_SECRET = 'test-queue-placeholder-not-a-secret';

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('content_queue topic_profile_id persistence (Supabase & in-memory)', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    resetMockStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    assertSafeEnvironmentConfig();
  });

  function enableFakeStagingSupabase() {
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

  it('persists supplied topic_profile_id on Supabase insert and preserves it in listQueue and getNextTopic', async () => {
    enableFakeStagingSupabase();

    const rows: ContentQueueItem[] = [];
    const postPayloads: Array<Record<string, unknown>> = [];
    const selectParams: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method || 'GET').toUpperCase();
      expect(url.pathname).toBe('/rest/v1/content_queue');

      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        postPayloads.push(body);
        const created: ContentQueueItem = {
          id: `queue-${rows.length + 1}`,
          topic: String(body.topic),
          topic_profile_id: (body.topic_profile_id as string | undefined) ?? 'procrastination',
          status: (body.status as ContentQueueItem['status']) ?? 'queued',
          research_notes: null,
          error_message: null,
          created_at: new Date().toISOString(),
        };
        rows.push(created);
        return jsonResponse([created], 201);
      }

      if (method === 'GET') {
        const select = url.searchParams.get('select') ?? '';
        selectParams.push(select);
        const cols = select.split(',').map((c) => c.trim()).filter(Boolean);
        let matched = [...rows];
        const idFilter = url.searchParams.get('id');
        if (idFilter?.startsWith('eq.')) {
          matched = matched.filter((r) => r.id === idFilter.slice(3));
        }
        const statusFilter = url.searchParams.get('status');
        if (statusFilter?.startsWith('eq.')) {
          matched = matched.filter((r) => r.status === statusFilter.slice(3));
        }
        const projected = matched.map((row) => {
          const out: Record<string, unknown> = {};
          for (const col of cols) {
            out[col] = (row as unknown as Record<string, unknown>)[col];
          }
          return out;
        });
        return jsonResponse(projected);
      }

      throw new Error(`Unexpected HTTP method: ${method}`);
    });

    const created = await store.createQueueTopic('Social Anxiety in Teams', 'social-anxiety');
    expect(postPayloads[0]).toEqual({
      topic: 'Social Anxiety in Teams',
      topic_profile_id: 'social-anxiety',
      status: 'queued',
    });
    expect(created.topic_profile_id).toBe('social-anxiety');

    const listed = await store.listQueue();
    expect(listed).toHaveLength(1);
    expect(listed[0].topic_profile_id).toBe('social-anxiety');

    const byId = await store.getNextTopic(created.id);
    expect(byId?.topic_profile_id).toBe('social-anxiety');

    const nextQueued = await store.getNextTopic();
    expect(nextQueued?.topic_profile_id).toBe('social-anxiety');

    for (const select of selectParams) {
      expect(select.split(',').map((c) => c.trim())).toContain('topic_profile_id');
    }
  });

  it('defaults topic_profile_id to procrastination when omitted, blank, or missing from a stored row', async () => {
    enableFakeStagingSupabase();

    const postPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        postPayloads.push(body);
        return jsonResponse(
          [
            {
              id: `queue-default-${postPayloads.length}`,
              topic: body.topic,
              topic_profile_id: body.topic_profile_id,
              status: 'queued',
              research_notes: null,
              error_message: null,
              created_at: new Date().toISOString(),
            },
          ],
          201,
        );
      }
      if (method === 'GET') {
        // Simulate legacy row returned without topic_profile_id
        return jsonResponse([
          {
            id: 'queue-legacy-1',
            topic: 'Legacy Queue Item',
            status: 'queued',
            research_notes: null,
            error_message: null,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      throw new Error(`Unexpected URL/method: ${method} ${url.toString()}`);
    });

    const omitted = await store.createQueueTopic('Default Profile Topic');
    const blank = await store.createQueueTopic('Blank Profile Topic', '   ');
    expect(postPayloads[0].topic_profile_id).toBe('procrastination');
    expect(postPayloads[1].topic_profile_id).toBe('procrastination');
    expect(omitted.topic_profile_id).toBe('procrastination');
    expect(blank.topic_profile_id).toBe('procrastination');

    const listed = await store.listQueue();
    expect(listed[0].topic_profile_id).toBe('procrastination');

    const next = await store.getNextTopic('queue-legacy-1');
    expect(next?.topic_profile_id).toBe('procrastination');
  });

  it('keeps in-memory queue profile creation and default fallback consistent', async () => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;

    const explicit = await store.createQueueTopic('Habit Loops', 'habit-formation');
    const defaulted = await store.createQueueTopic('Default In-Memory');

    expect(explicit.topic_profile_id).toBe('habit-formation');
    expect(defaulted.topic_profile_id).toBe('procrastination');
    expect((await store.getNextTopic(explicit.id))?.topic_profile_id).toBe('habit-formation');
    expect((await store.getNextTopic(defaulted.id))?.topic_profile_id).toBe('procrastination');
  });

  it('persists and retrieves historical-research in Supabase queue operations', async () => {
    enableFakeStagingSupabase();

    const rows: ContentQueueItem[] = [];
    const postPayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method || 'GET').toUpperCase();
      expect(url.pathname).toBe('/rest/v1/content_queue');

      if (method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        postPayloads.push(body);
        const created: ContentQueueItem = {
          id: 'queue-historical-1',
          topic: String(body.topic),
          topic_profile_id: String(body.topic_profile_id),
          status: 'queued',
          research_notes: null,
          error_message: null,
          created_at: new Date().toISOString(),
        };
        rows.push(created);
        return jsonResponse([created], 201);
      }

      if (method === 'GET') {
        const select = url.searchParams.get('select') ?? '';
        expect(select.split(',').map((c) => c.trim())).toContain('topic_profile_id');
        return jsonResponse(rows);
      }

      throw new Error(`Unexpected HTTP method: ${method}`);
    });

    const created = await store.createQueueTopic(
      'Institutional Archive Investigation',
      'historical-research',
    );
    expect(postPayloads[0]).toEqual({
      topic: 'Institutional Archive Investigation',
      topic_profile_id: 'historical-research',
      status: 'queued',
    });
    expect(created.topic_profile_id).toBe('historical-research');

    const listed = await store.listQueue();
    expect(listed[0].topic_profile_id).toBe('historical-research');

    const fetched = await store.getNextTopic(created.id);
    expect(fetched?.topic_profile_id).toBe('historical-research');
  });
});
