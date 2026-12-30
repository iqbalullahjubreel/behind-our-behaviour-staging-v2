import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { loadServerConfig } from '../src/server/config.js';
import {
  GeminiClientError,
  generateGeminiJson,
  parseGeminiJsonText,
} from '../src/server/geminiClient.js';
import {
  InMemoryStorageRepository,
  setStorageRepositoryForTests,
} from '../src/server/repository.js';
import { resetMockStoreForTests, store } from '../src/server/store.js';
import { createStoryProject } from '../src/server/stories.js';
import {
  refineStoryDevelopmentDraft,
  setStoryDevGeminiCallerForTests,
  type AiStoryDevelopmentDraft,
} from '../src/server/storyDevelopmentAgent.js';

const FAKE_KEY = 'AIzaTestRefinementKey0000000000000';
const LONG_AUDITED_CLAIM =
  'In a cross-sectional student sample (R10, N = 250), emotion regulation difficulties—especially perceived access to strategies (DERS-Strategies, the only multivariate predictor)—showed a significant though limited positive association with academic procrastination after controlling for anxiety and depression. Across three studies in R18 (cross-sectional, cross-lagged panel, and a two-arm RCT), skills for tolerating and modifying aversive emotions were linked to—and training in them reduced—procrastination. These abstract-level findings do not establish emotion regulation as the sole cause or guarantee generalization to all populations without full-text review.';

function makeSeededDraft(storyId: string): AiStoryDevelopmentDraft {
  const ts = '2026-12-29T12:00:00.000Z';
  return {
    id: 'sdev-existing-001',
    story_id: storyId,
    review_status: 'reviewed',
    review_notes: 'Prior human review completed.',
    reviewed_by: { userId: 'test-admin', role: 'ADMIN' },
    reviewed_at: ts,
    is_ai_generated: true,
    provider: 'google-gemini-native-rest',
    model: 'gemini-3.5-flash-lite',
    evidence_scope: 'title_and_abstract_only',
    tone: 'grounded',
    pacing: 'balanced',
    style: 'faceless-explainer',
    creator_direction: '',
    creator_pattern_ids_used: [],
    brief: {
      premise: 'Procrastination involves task aversiveness and emotion regulation.',
      audience_promise: 'Measured research perspective without overclaiming.',
      opening_hook: 'Not every delay is poor time management.',
      central_conflict: 'Long-term goals vs short-term discomfort.',
      stakes: 'Ongoing stress and self-blame.',
      escalation: 'From labels to evidence-scoped findings.',
      major_revelations_or_twists: 'Friction matters more than scheduling hacks alone.',
      ending_and_payoff: 'Build skills to tolerate aversive states.',
      unresolved_questions_or_cliffhangers: 'Which strategies generalize best beyond students?',
    },
    story_bible: {
      world_description: 'Original world description.',
      setting: 'Minimalist workspace',
      rules_and_constraints: ['Distinguish fact from interpretation.'],
      themes: ['emotion regulation'],
      continuity_notes: ['Do not equate procrastination with physical threat.'],
    },
    characters: [
      {
        temp_key: 'char-1',
        name: 'Maya',
        description: 'Fictionalized student narrator.',
        visual_appearance: 'Desk lamp silhouette.',
        personality_traits: ['reflective'],
        motivations: ['clarity'],
        goals: ['finish draft'],
        history: 'Repeats late-night avoidance cycles.',
        continuity_constraints: ['Consistent lighting tone.'],
        is_fictionalized: true,
        relationship_notes: [],
      },
    ],
    episodes: [],
    scene_outline: [
      {
        beat_number: 1,
        title: 'Beyond Time Management',
        duration_seconds: 12,
        location: 'Study desk',
        mood: 'curious',
        emotional_beat: 'Recognition',
        curiosity_loop: 'What else drives task delay?',
        visual_direction: 'Cursor blinking on a clean page.',
        narration_direction: 'Calm, measured opening.',
        summary: 'Frames the core hypothesis cautiously.',
        claim_category: 'hypothesis',
        source_reference_ids: [],
      },
    ],
    proposed_claims: [
      {
        id: 'pclaim-audited-keep-id',
        claim_text: LONG_AUDITED_CLAIM,
        claim_category: 'documented_fact',
        reference_ids: [],
        rationale: 'Audited scope note that must remain intact when refining another section.',
      },
    ],
    flagged_items: [
      {
        section: 'claims:pclaim-old',
        text: 'Removed unsupported threat-equivalence claim.',
        reason: 'Audit trail must survive refining bible.',
      },
    ],
    warnings: [
      'Evidence scope is title_and_abstract_only.',
      'Epistemic audit warning must remain intact.',
    ],
    originality_check: {
      is_original: true,
      checked_studies_count: 0,
      flagged_overlaps: [],
      note: 'Original.',
    },
    applied_sections: ['brief'],
    refinement_history: [],
    usage: { prompt_tokens: 100, output_tokens: 200, total_tokens: 300, latency_ms: 400 },
    generated_at: ts,
    updated_at: ts,
  };
}

function makeGeminiEnvelope(
  text: string,
  finishReason = 'STOP',
  partsOverride?: Array<{ text?: string; thought?: boolean }>,
): Response {
  return new Response(
    JSON.stringify({
      modelVersion: 'gemini-3.5-flash-lite',
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 80, totalTokenCount: 130 },
      candidates: [
        {
          finishReason,
          content: {
            parts: partsOverride ?? [{ text }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Story Development Agent — section refinement JSON robustness', () => {
  let app: ReturnType<typeof createApp>;
  let adminToken: string;

  beforeEach(async () => {
    setStorageRepositoryForTests(new InMemoryStorageRepository());
    resetMockStoreForTests();
    const config = loadServerConfig({ APP_ENV: 'staging', NODE_ENV: 'test' });
    app = createApp({ config, registerFallbacks: true, authProvider: new MockTestAuthProvider() });
    const login = await request(app).post('/api/auth/login').send({ identityId: 'test-admin' });
    adminToken = login.body.token as string;
  });

  afterEach(() => {
    setStoryDevGeminiCallerForTests(null);
    setStorageRepositoryForTests(null);
    vi.restoreAllMocks();
  });

  it('extracts wrapped/fenced JSON safely and rejects unclosed or malformed JSON', () => {
    expect(
      parseGeminiJsonText('Here is the updated bible:\n```json\n{"story_bible":{"world_description":"Calm"}}\n```'),
    ).toEqual({ story_bible: { world_description: 'Calm' } });

    expect(
      parseGeminiJsonText('Sure! {"story_bible":{"world_description":"Wrapped {inner} note"}} Done.'),
    ).toEqual({ story_bible: { world_description: 'Wrapped {inner} note' } });

    expect(() => parseGeminiJsonText('{"story_bible":{"world_description":"cut off')).toThrow(
      GeminiClientError,
    );
    expect(() => parseGeminiJsonText('not json at all')).toThrow(GeminiClientError);
  });

  it('sends strict single-section responseSchema, ignores thought parts, and preserves untouched sections & audit metadata', async () => {
    const story = await createStoryProject({
      title: 'Refinement Integrity Test',
      genre: 'psychology',
      classification: 'inspired_by_real_events',
    });
    const seeded = makeSeededDraft(story.id);
    story.ai_development_draft = structuredClone(seeded);
    await store.saveStory(story);

    let capturedBody: Record<string, unknown> = {};
    setStoryDevGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async (_url, init) => {
          capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return makeGeminiEnvelope('', 'STOP', [
            { thought: true, text: 'Internal reasoning should be ignored {not json' },
            {
              text: JSON.stringify({
                story_bible: {
                  world_description: 'Updated calm, grounded workspace world.',
                  setting: 'Sunlit study table with notebook and muted screen.',
                  rules_and_constraints: ['Keep every neuroscience reference abstract-scoped.'],
                  themes: ['emotion regulation', 'measured self-inquiry'],
                  continuity_notes: ['Maintain neutral documentary color palette.'],
                },
              }),
            },
          ]);
        },
      }),
    );

    const { draft } = await refineStoryDevelopmentDraft(story.id, {
      section: 'bible',
      instructions: 'Make the world description calmer and emphasize abstract-scoped visuals.',
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });

    const genCfg = capturedBody.generationConfig as Record<string, unknown>;
    expect(genCfg.responseMimeType).toBe('application/json');
    expect(genCfg.maxOutputTokens).toBe(2048);
    expect((genCfg.responseSchema as { required?: string[] }).required).toEqual(['story_bible']);

    // Refined section updated
    expect(draft.story_bible.world_description).toBe('Updated calm, grounded workspace world.');
    expect(draft.story_bible.themes).toEqual(['emotion regulation', 'measured self-inquiry']);

    // Untouched sections, long audited claim text (>600 chars), claim IDs, flags & warnings preserved verbatim
    expect(draft.brief).toEqual(seeded.brief);
    expect(draft.characters).toEqual(seeded.characters);
    expect(draft.scene_outline).toEqual(seeded.scene_outline);
    expect(draft.proposed_claims).toEqual(seeded.proposed_claims);
    expect(draft.proposed_claims[0].claim_text.length).toBeGreaterThan(600);
    expect(draft.proposed_claims[0].id).toBe('pclaim-audited-keep-id');
    expect(draft.flagged_items).toEqual(seeded.flagged_items);
    expect(draft.warnings).toEqual(seeded.warnings);
    expect(draft.applied_sections).toEqual(['brief']);
    expect(draft.refinement_history).toHaveLength(1);
    expect(draft.refinement_history[0].section).toBe('bible');
    expect(draft.review_status).toBe('draft');
    expect(draft.reviewed_by).toBeNull();
  });

  it('retries once on malformed JSON and succeeds when the retry returns valid structured JSON', async () => {
    const story = await createStoryProject({
      title: 'Retry Success Story',
      genre: 'psychology',
      classification: 'fictional',
    });
    story.ai_development_draft = makeSeededDraft(story.id);
    await store.saveStory(story);

    let attempts = 0;
    setStoryDevGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async () => {
          attempts++;
          if (attempts === 1) {
            return makeGeminiEnvelope('{"story_bible":{"world_description":"oops unescaped "quote"}}');
          }
          return makeGeminiEnvelope(
            JSON.stringify({
              story_bible: {
                world_description: 'Clean second-attempt world description.',
                setting: 'Quiet desk',
                rules_and_constraints: ['Rule 1'],
                themes: ['focus'],
                continuity_notes: ['Note 1'],
              },
            }),
          );
        },
      }),
    );

    const { draft } = await refineStoryDevelopmentDraft(story.id, {
      section: 'bible',
      instructions: 'Clarify setting.',
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });
    expect(attempts).toBe(2);
    expect(draft.story_bible.world_description).toBe('Clean second-attempt world description.');
  });

  it('preserves existing proposal intact when Gemini keeps returning malformed JSON', async () => {
    const story = await createStoryProject({
      title: 'Malformed Preservation Story',
      genre: 'psychology',
      classification: 'fictional',
    });
    const seeded = makeSeededDraft(story.id);
    story.ai_development_draft = structuredClone(seeded);
    await store.saveStory(story);

    let attempts = 0;
    setStoryDevGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async () => {
          attempts++;
          return makeGeminiEnvelope('{"story_bible": invalid json');
        },
      }),
    );

    const res = await request(app)
      .post(`/api/stories/${story.id}/develop/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ section: 'bible', instructions: 'Refine world description.' });

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/invalid JSON/i);
    expect(attempts).toBe(2); // Initial attempt + 1 bounded retry

    const after = await store.getStory(story.id);
    expect(after?.ai_development_draft).toEqual(seeded);
  });

  it('surfaces explicit MAX_TOKENS truncation error without retrying and preserves existing proposal', async () => {
    const story = await createStoryProject({
      title: 'Truncated Preservation Story',
      genre: 'psychology',
      classification: 'fictional',
    });
    const seeded = makeSeededDraft(story.id);
    story.ai_development_draft = structuredClone(seeded);
    await store.saveStory(story);

    let attempts = 0;
    setStoryDevGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async () => {
          attempts++;
          return makeGeminiEnvelope('{"story_bible":{"world_description":"Truncated mid-sent', 'MAX_TOKENS');
        },
      }),
    );

    const res = await request(app)
      .post(`/api/stories/${story.id}/develop/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ section: 'bible', instructions: 'Expand world details.' });

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/truncated/i);
    expect(res.body.error).toMatch(/MAX_TOKENS/);
    expect(attempts).toBe(1);

    const after = await store.getStory(story.id);
    expect(after?.ai_development_draft).toEqual(seeded);
  });

  it('rejects schema-invalid JSON payloads without retrying and preserves existing proposal', async () => {
    const story = await createStoryProject({
      title: 'Schema Invalid Preservation Story',
      genre: 'psychology',
      classification: 'fictional',
    });
    const seeded = makeSeededDraft(story.id);
    story.ai_development_draft = structuredClone(seeded);
    await store.saveStory(story);

    const badPayloads = [
      '{}',
      JSON.stringify({ story_bible: 'not an object' }),
      JSON.stringify({ story_bible: { world_description: '   ', themes: ['ok'] } }),
      JSON.stringify({ story_bible: { world_description: 'Valid', themes: 'not-an-array' } }),
    ];

    for (const payload of badPayloads) {
      let attempts = 0;
      setStoryDevGeminiCallerForTests(async (req) =>
        generateGeminiJson({
          ...req,
          env: { GEMINI_API_KEY: FAKE_KEY },
          sleepImpl: async () => {},
          fetchImpl: async () => {
            attempts++;
            return makeGeminiEnvelope(payload);
          },
        }),
      );

      await expect(
        refineStoryDevelopmentDraft(story.id, {
          section: 'bible',
          instructions: 'Refine world description.',
          actor: { userId: 'test-admin', role: 'ADMIN' },
        }),
      ).rejects.toThrow(/schema validation/i);
      expect(attempts).toBe(1);

      const after = await store.getStory(story.id);
      expect(after?.ai_development_draft).toEqual(seeded);
    }
  });
});
