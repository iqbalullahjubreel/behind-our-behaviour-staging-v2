import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.js';
import { StoryAiStudioTab } from '../src/components/StoryAiStudioTab.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { loadServerConfig } from '../src/server/config.js';
import { generateGeminiJson } from '../src/server/geminiClient.js';
import {
  InMemoryStorageRepository,
  setStorageRepositoryForTests,
} from '../src/server/repository.js';
import {
  MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH,
  SCRIPT_DRAFT_SCHEMA,
  SCRIPT_SCENE_SCHEMA,
  generateScriptDraftWithAi,
  refineScriptSceneWithAi,
  setScriptGeminiCallerForTests,
  type AiScriptDraft,
} from '../src/server/scriptAgent.js';
import { resetMockStoreForTests, store } from '../src/server/store.js';
import {
  addOrUpdateCharacter,
  addOrUpdateEpisode,
  createStoryProject,
  transitionStoryWorkflow,
} from '../src/server/stories.js';
import {
  applyStoryDevelopmentDraft,
  type AiStoryDevelopmentDraft,
} from '../src/server/storyDevelopmentAgent.js';

const FAKE_KEY = 'AIzaTestStage2DefectFixes000000000';

function makeGeminiEnvelope(text: string, finishReason = 'STOP'): Response {
  return new Response(
    JSON.stringify({
      modelVersion: 'gemini-3.5-flash-lite',
      usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 90, totalTokenCount: 150 },
      candidates: [
        {
          finishReason,
          content: {
            parts: [{ text }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function makeExistingScriptDraft(storyId: string): AiScriptDraft {
  const ts = '2026-12-30T10:00:00.000Z';
  return {
    id: 'scrdraft-keep-001',
    story_id: storyId,
    episode_id: null,
    title: 'Original Script Draft',
    hook: 'Original hook stays safe.',
    opening_beat: 'Dark apartment.',
    twist_or_revelation: 'A delayed ping.',
    ending_payoff: 'Resolution.',
    cliffhanger_or_cta: 'Stay tuned.',
    follow_up_opportunity: '',
    emotional_progression: ['tension'],
    scenes: [
      {
        scene_number: 1,
        title: 'Original Scene 1',
        duration_seconds: 12,
        location: 'Desk',
        camera_direction: 'Slow push-in',
        mood: 'tense',
        emotional_beat: 'Curiosity',
        curiosity_loop: 'Who sent it?',
        narration_direction: 'Calm',
        narration: 'The phone lit up three years too late.',
        dialogue: [],
        caption_text: 'Three years too late.',
        visual_prompt: 'Dark desk glow.',
        sfx_cue: 'Low hum',
        character_ids: [],
        source_reference_ids: [],
        claim_category: 'creative_addition',
      },
    ],
    word_count: 8,
    estimated_duration_seconds: 12,
    tone: 'tense',
    pacing: 'balanced',
    style: 'faceless-thriller',
    creator_pattern_ids_used: [],
    flagged_citations: [],
    warnings: [],
    originality_check: {
      is_original: true,
      checked_studies_count: 0,
      flagged_overlaps: [],
      note: 'Original.',
    },
    review_status: 'reviewed',
    review_notes: 'Reviewed prior version.',
    reviewed_by: { userId: 'test-admin', role: 'ADMIN' },
    reviewed_at: ts,
    is_ai_generated: true,
    provider: 'google-gemini-native-rest',
    model: 'gemini-3.5-flash-lite',
    revision: 1,
    usage: { prompt_tokens: 40, output_tokens: 60, total_tokens: 100, latency_ms: 150 },
    generated_at: ts,
    updated_at: ts,
  };
}

function makeDevDraft(
  storyId: string,
  overrides?: Partial<AiStoryDevelopmentDraft>,
): AiStoryDevelopmentDraft {
  const ts = '2026-12-30T12:00:00.000Z';
  return {
    id: 'sdev-stage2-001',
    story_id: storyId,
    review_status: 'reviewed',
    review_notes: 'Reviewed for test.',
    reviewed_by: { userId: 'test-admin', role: 'ADMIN' },
    reviewed_at: ts,
    is_ai_generated: true,
    provider: 'google-gemini-native-rest',
    model: 'gemini-3.5-flash-lite',
    evidence_scope: 'general_creative',
    tone: 'tense',
    pacing: 'balanced',
    style: 'faceless-thriller',
    creator_direction: '',
    creator_pattern_ids_used: [],
    brief: {
      premise: 'Updated premise from AI.',
      audience_promise: 'Grounded mystery.',
      opening_hook: 'Three years later, her phone lit up.',
      central_conflict: 'Trust vs betrayal.',
      stakes: 'Truth and safety.',
      escalation: 'Evidence narrows.',
      major_revelations_or_twists: 'He is alive.',
      ending_and_payoff: 'Embezzlement exposed.',
      unresolved_questions_or_cliffhangers: 'Will she confront him alone?',
    },
    story_bible: {
      world_description: 'Grounded urban noir.',
      setting: 'Apex Analytics offices.',
      rules_and_constraints: ['No supernatural twists.'],
      themes: ['trust', 'betrayal'],
      continuity_notes: ['Maintain 3-year timeline.'],
    },
    characters: [],
    episodes: [],
    scene_outline: [
      {
        beat_number: 1,
        title: 'Opening Beat',
        duration_seconds: 12,
        location: 'Apartment',
        mood: 'tense',
        emotional_beat: 'Shock',
        curiosity_loop: 'How is this possible?',
        visual_direction: 'Phone glowing.',
        narration_direction: 'Measured.',
        summary: 'Voice note arrives.',
        claim_category: 'creative_addition',
        source_reference_ids: [],
      },
    ],
    proposed_claims: [],
    flagged_items: [],
    warnings: [],
    originality_check: {
      is_original: true,
      checked_studies_count: 0,
      flagged_overlaps: [],
      note: 'Original.',
    },
    applied_sections: [],
    refinement_history: [],
    usage: { prompt_tokens: 100, output_tokens: 150, total_tokens: 250, latency_ms: 200 },
    generated_at: ts,
    updated_at: ts,
    ...overrides,
  };
}

describe('Stage 2 defect fixes — script agent hardening & selective apply consistency', () => {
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
    setScriptGeminiCallerForTests(null);
    setStorageRepositoryForTests(null);
    vi.restoreAllMocks();
  });

  it('sends structured responseSchema, maxOutputTokens, and retryOnInvalidJson for script generation and retries malformed JSON once', async () => {
    const story = await createStoryProject({
      title: 'Structured Script Generation',
      genre: 'thriller',
      classification: 'fictional',
    });

    let attempts = 0;
    let capturedBody: Record<string, unknown> = {};
    setScriptGeminiCallerForTests(async (req) => {
      expect(req.retryOnInvalidJson).toBe(true);
      expect(req.maxOutputTokens).toBe(4096);
      expect(req.responseSchema).toEqual(SCRIPT_DRAFT_SCHEMA);
      return generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async (_url, init) => {
          attempts++;
          capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          if (attempts === 1) {
            return makeGeminiEnvelope('{"title":"Broken","scenes":[{"title":"oops "quote"}]}');
          }
          return makeGeminiEnvelope(
            JSON.stringify({
              title: 'The Delayed Note',
              hook: 'Her phone buzzed after three silent years.',
              scenes: [
                {
                  title: 'Midnight Ping',
                  duration_seconds: 10,
                  location: 'Apartment',
                  camera_direction: 'Macro zoom',
                  mood: 'tense',
                  emotional_beat: 'Shock',
                  curiosity_loop: 'Who sent it?',
                  narration_direction: 'Quiet',
                  narration: 'Three years of silence ended in one beep.',
                  dialogue: [],
                  caption_text: 'Three years ended.',
                  visual_prompt: 'Dark room with glowing smartphone.',
                  sfx_cue: 'Notification chime',
                  character_ids: [],
                  source_reference_ids: [],
                  claim_category: 'creative_addition',
                },
              ],
            }),
          );
        },
      });
    });

    const { scriptDraft } = await generateScriptDraftWithAi(story.id, {
      tone: 'tense',
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });

    expect(attempts).toBe(2);
    const genCfg = capturedBody.generationConfig as Record<string, unknown>;
    expect(genCfg.responseMimeType).toBe('application/json');
    expect(genCfg.maxOutputTokens).toBe(4096);
    expect((genCfg.responseSchema as { required?: string[] }).required).toEqual([
      'title',
      'hook',
      'scenes',
    ]);
    expect(scriptDraft.title).toBe('The Delayed Note');
    expect(scriptDraft.scenes).toHaveLength(1);
  });

  it('preserves existing script draft on persistent malformed JSON and MAX_TOKENS truncation', async () => {
    const story = await createStoryProject({
      title: 'Script Preservation Story',
      genre: 'mystery',
      classification: 'fictional',
    });
    const seeded = makeExistingScriptDraft(story.id);
    story.ai_script_draft = structuredClone(seeded);
    await store.saveStory(story);

    // 1. Truncated generation (MAX_TOKENS -> no retry, 502)
    let truncAttempts = 0;
    setScriptGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async () => {
          truncAttempts++;
          return makeGeminiEnvelope('{"title":"Cut off","scenes":[{"title":"Unfin', 'MAX_TOKENS');
        },
      }),
    );

    const truncRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tone: 'tense' });
    expect(truncRes.status).toBe(502);
    expect(truncRes.body.error).toMatch(/MAX_TOKENS/);
    expect(truncAttempts).toBe(1);
    expect((await store.getStory(story.id))?.ai_script_draft).toEqual(seeded);

    // 2. Persistent malformed JSON during scene refinement (1 retry, 502)
    let badAttempts = 0;
    setScriptGeminiCallerForTests(async (req) =>
      generateGeminiJson({
        ...req,
        env: { GEMINI_API_KEY: FAKE_KEY },
        sleepImpl: async () => {},
        fetchImpl: async () => {
          badAttempts++;
          return makeGeminiEnvelope('{"title": broken');
        },
      }),
    );

    const badRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft/scenes/1/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ instructions: 'Tighten pacing.' });
    expect(badRes.status).toBe(502);
    expect(badRes.body.error).toMatch(/invalid JSON/i);
    expect(badAttempts).toBe(2);
    expect((await store.getStory(story.id))?.ai_script_draft).toEqual(seeded);
  });

  it('accepts >700-char scene refinement instructions unchanged and rejects empty and 6,001-char instructions with HTTP 400', async () => {
    const story = await createStoryProject({
      title: 'Script Instruction Validation',
      genre: 'thriller',
      classification: 'fictional',
    });
    const seeded = makeExistingScriptDraft(story.id);
    story.ai_script_draft = structuredClone(seeded);
    await store.saveStory(story);

    const spy = vi.fn();
    setScriptGeminiCallerForTests(spy);

    const emptyRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft/scenes/1/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ instructions: '   ' });
    expect(emptyRes.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();

    const overRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft/scenes/1/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ instructions: 'X'.repeat(MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH + 1) });
    expect(overRes.status).toBe(400);
    expect(overRes.body.error).toContain('6,000');
    expect(overRes.body.error).toContain('6,001');
    expect(spy).not.toHaveBeenCalled();
    expect((await store.getStory(story.id))?.ai_script_draft).toEqual(seeded);

    const longInstructions = `${'Sharpen visual tension and audio cues. '.repeat(35)}LONG_END_MARKER`;
    expect(longInstructions.length).toBeGreaterThan(700);
    expect(longInstructions.length).toBeLessThanOrEqual(MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH);

    let capturedPrompt: Record<string, unknown> = {};
    setScriptGeminiCallerForTests(async <T,>(req: Parameters<typeof generateGeminiJson<T>>[0]) => {
      expect(req.responseSchema).toEqual(SCRIPT_SCENE_SCHEMA);
      expect(req.maxOutputTokens).toBe(2048);
      expect(req.retryOnInvalidJson).toBe(true);
      capturedPrompt = JSON.parse(req.prompt) as Record<string, unknown>;
      return {
        data: {
          title: 'Refined Opening',
          duration_seconds: 9,
          location: 'Desk',
          camera_direction: 'Handheld push',
          mood: 'urgent',
          emotional_beat: 'Dread',
          curiosity_loop: 'Why now?',
          narration_direction: 'Crisp',
          narration: 'Silence broke with a voice from three years ago.',
          dialogue: [],
          caption_text: 'A voice from three years ago.',
          visual_prompt: 'Smartphone screen glowing in the dark.',
          sfx_cue: 'Static click',
          character_ids: [],
          source_reference_ids: [],
          claim_category: 'creative_addition',
        } as T,
        model: 'gemini-3.5-flash-lite',
        modelVersion: 'gemini-3.5-flash-lite',
        finishReason: 'STOP',
        attempts: 1,
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 60, totalTokenCount: 110 },
        latencyMs: 90,
      };
    });

    const { scriptDraft } = await refineScriptSceneWithAi(story.id, 1, {
      instructions: longInstructions,
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });
    expect(capturedPrompt.instructions).toBe(longInstructions);
    expect(String(capturedPrompt.instructions)).toContain('LONG_END_MARKER');
    expect(scriptDraft.revision).toBe(2);
    expect(scriptDraft.review_status).toBe('draft');
  });

  it('maps character relationship_notes on selective apply, updates existing characters preserving IDs & manual data, and reports unmapped notes', async () => {
    const story = await createStoryProject({
      title: 'Character Selective Apply Story',
      genre: 'mystery',
      classification: 'fictional',
    });

    // Seed an existing manual character with manual event & development note
    const addedElena = await addOrUpdateCharacter(story.id, {
      name: 'Elena Vance',
      description: 'Old short description.',
      personality_traits: ['Manual Trait'],
      motivations: ['Manual motivation'],
      important_events: [{ summary: 'Received encrypted drive' }],
      development_over_time: [{ note: 'Begins skeptical' }],
    });
    const elenaId = addedElena.character.id;
    const elenaCreatedAt = addedElena.character.created_at;

    // Approve story before applying to verify approval invalidation
    await transitionStoryWorkflow(story.id, {
      status: 'under_review',
      actor: { userId: 'test-admin', role: 'ADMIN' },
      canApprove: true,
    });
    await transitionStoryWorkflow(story.id, {
      status: 'approved',
      actor: { userId: 'test-admin', role: 'ADMIN' },
      canApprove: true,
    });

    const refreshedStory = (await store.getStory(story.id))!;
    refreshedStory.ai_development_draft = makeDevDraft(story.id, {
      characters: [
        {
          temp_key: 'char-1',
          name: 'Elena Vance',
          description: 'Refined analytical investigator.',
          visual_appearance: 'Dark hair, screen glow.',
          personality_traits: ['Analytical', 'Resilient'],
          motivations: ['Find Julian'],
          goals: ['Decode the voice note'],
          history: 'Three years searching for her missing brother.',
          continuity_constraints: ['Unaware of betrayal at start.'],
          is_fictionalized: true,
          relationship_notes: [
            'Deeply bonded brother-sister relationship with Julian Vance.',
            'Trusts mentor Marcus Sterling until the twist.',
            'Carries lingering grief over her late father.',
          ],
        },
        {
          temp_key: 'char-2',
          name: 'Julian Vance',
          description: 'Missing younger brother.',
          visual_appearance: 'Tired eyes.',
          personality_traits: ['Resourceful'],
          motivations: ['Protect Elena'],
          goals: ['Expose Marcus'],
          history: 'In hiding for three years.',
          continuity_constraints: ['Audio only until finale.'],
          is_fictionalized: true,
          relationship_notes: ['Bitter enemy of Marcus Sterling after being framed.'],
        },
        {
          temp_key: 'char-3',
          name: 'Marcus Sterling',
          description: 'Executive antagonist.',
          visual_appearance: 'Tailored suit.',
          personality_traits: ['Calculating'],
          motivations: ['Hide embezzlement'],
          goals: ['Silence Elena'],
          history: 'Senior partner at Apex Analytics.',
          continuity_constraints: ['Respectable public image.'],
          is_fictionalized: true,
          relationship_notes: [],
        },
      ],
    });
    await store.saveStory(refreshedStory);

    const result = await applyStoryDevelopmentDraft(story.id, {
      sections: ['characters'],
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });

    expect(result.applied_sections).toEqual(['characters']);
    expect(result.story.characters).toHaveLength(3);

    const elena = result.story.characters.find((c) => c.name === 'Elena Vance')!;
    const julian = result.story.characters.find((c) => c.name === 'Julian Vance')!;
    const marcus = result.story.characters.find((c) => c.name === 'Marcus Sterling')!;

    // Existing ID & manual data preserved while refined fields merged
    expect(elena.id).toBe(elenaId);
    expect(elena.created_at).toBe(elenaCreatedAt);
    expect(elena.description).toBe('Refined analytical investigator.');
    expect(elena.personality_traits).toEqual(expect.arrayContaining(['Manual Trait', 'Analytical', 'Resilient']));
    expect(elena.motivations).toEqual(expect.arrayContaining(['Manual motivation', 'Find Julian']));
    expect(elena.important_events).toHaveLength(1);
    expect(elena.development_over_time).toHaveLength(1);

    // Mapped relationships preserved cleanly
    expect(elena.relationships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_character_id: julian.id, relation_type: 'family' }),
        expect.objectContaining({ target_character_id: marcus.id, relation_type: 'professional' }),
      ]),
    );
    expect(julian.relationships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_character_id: marcus.id, relation_type: 'adversary' }),
      ]),
    );
    expect(result.continuity_report.issues).toEqual([]);

    // Unmapped relationship note ("late father") explicitly reported, not silently discarded
    expect(result.apply_warnings.some((w) => w.includes('late father'))).toBe(true);

    // Approval invalidated & content revision incremented
    expect(result.story.workflow_status).toBe('under_review');
    expect(result.story.approved_revision).toBeNull();
    expect(result.story.script_production_eligible).toBe(false);
    expect(result.story.content_revision).toBeGreaterThan(1);
  });

  it('updates existing series episodes preserving IDs, manual links, and previous/next episode links', async () => {
    const story = await createStoryProject({
      title: 'Series Apply Story',
      genre: 'mystery',
      classification: 'fictional',
      structureType: 'series',
    });
    const addedChar = await addOrUpdateCharacter(story.id, {
      name: 'Elena Vance',
      description: 'Investigator.',
    });
    const ep1Added = await addOrUpdateEpisode(story.id, {
      episode_number: 1,
      title: 'Manual Ep 1 Title',
      summary: 'Old summary.',
      arc_id: 'arc-main',
      character_ids: [addedChar.character.id],
      unresolved_plot_points: ['Manual cliffhanger'],
    });
    const ep1Id = ep1Added.episode.id;

    const current = (await store.getStory(story.id))!;
    current.ai_development_draft = makeDevDraft(story.id, {
      episodes: [
        {
          episode_number: 1,
          title: 'The Voice Note',
          summary: 'Refined episode 1 summary.',
          unresolved_plot_points: ['Who delayed the recording?'],
        },
        {
          episode_number: 2,
          title: 'Shell Vendors',
          summary: 'Elena uncovers the ledger trail.',
          unresolved_plot_points: ['Where is Julian hiding?'],
        },
      ],
    });
    await store.saveStory(current);

    const result = await applyStoryDevelopmentDraft(story.id, {
      sections: ['episodes'],
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });

    expect(result.applied_sections).toEqual(['episodes']);
    expect(result.story.episodes).toHaveLength(2);
    const ep1 = result.story.episodes.find((e) => e.episode_number === 1)!;
    const ep2 = result.story.episodes.find((e) => e.episode_number === 2)!;

    expect(ep1.id).toBe(ep1Id);
    expect(ep1.title).toBe('The Voice Note');
    expect(ep1.summary).toBe('Refined episode 1 summary.');
    expect(ep1.arc_id).toBe('arc-main');
    expect(ep1.character_ids).toEqual([addedChar.character.id]);
    expect(ep1.unresolved_plot_points).toEqual(
      expect.arrayContaining(['Manual cliffhanger', 'Who delayed the recording?']),
    );
    expect(ep1.previous_episode_id).toBeNull();
    expect(ep1.next_episode_id).toBe(ep2.id);
    expect(ep2.previous_episode_id).toBe(ep1.id);
    expect(ep2.next_episode_id).toBeNull();
  });

  it('rejects scene_outline, standalone episodes, and documented_real characters without recording them in applied_sections', async () => {
    const standalone = await createStoryProject({
      title: 'Standalone Guard Story',
      genre: 'psychology',
      classification: 'fictional',
      structureType: 'standalone',
    });
    standalone.ai_development_draft = makeDevDraft(standalone.id, {
      episodes: [
        { episode_number: 1, title: 'Ep 1', summary: 'Should not apply.', unresolved_plot_points: [] },
      ],
    });
    await store.saveStory(standalone);

    const sceneRes = await request(app)
      .post(`/api/stories/${standalone.id}/develop/apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sections: ['brief', 'scene_outline'], acknowledgeDraftAi: true });
    expect(sceneRes.status).toBe(400);
    expect(sceneRes.body.error).toMatch(/scene_outline/i);
    expect((await store.getStory(standalone.id))?.ai_development_draft?.applied_sections).toEqual([]);

    const epRes = await request(app)
      .post(`/api/stories/${standalone.id}/develop/apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sections: ['brief', 'episodes'], acknowledgeDraftAi: true });
    expect(epRes.status).toBe(400);
    expect(epRes.body.error).toMatch(/standalone/i);
    expect((await store.getStory(standalone.id))?.ai_development_draft?.applied_sections).toEqual([]);

    const docReal = await createStoryProject({
      title: 'Documented Real Guard Story',
      genre: 'psychology',
      classification: 'documented_real',
      structureType: 'standalone',
    });
    docReal.ai_development_draft = makeDevDraft(docReal.id);
    await store.saveStory(docReal);

    const charRes = await request(app)
      .post(`/api/stories/${docReal.id}/develop/apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sections: ['characters'], acknowledgeDraftAi: true });
    expect(charRes.status).toBe(400);
    expect(charRes.body.error).toMatch(/documented_real/i);
    expect((await store.getStory(docReal.id))?.ai_development_draft?.applied_sections).toEqual([]);
  });

  it('disables and unchecks Episodes on standalone stories, enables on series, and disables Characters on documented_real in StoryAiStudioTab', () => {
    const draft = makeDevDraft('ui-eligibility-story');

    const render = (
      classification: 'fictional' | 'documented_real' | 'inspired_by_real_events',
      structureType: 'standalone' | 'series',
    ) =>
      renderToStaticMarkup(
        createElement(StoryAiStudioTab, {
          storyId: 'ui-eligibility-story',
          storyClassification: classification,
          storyStructureType: structureType,
          workflowStatus: 'draft',
          canWrite: true,
          aiDevelopmentDraft: draft,
          aiScriptDraft: null,
          apiFetch: async () => new Response('{}', { status: 200 }),
          onStoryUpdated: () => {},
          onNotice: () => {},
          onError: () => {},
        }),
      );

    const standaloneHtml = render('fictional', 'standalone');
    expect(standaloneHtml).toContain('Episodes (series only)');
    expect(standaloneHtml).toMatch(
      /<input[^>]*type="checkbox"[^>]*disabled=""[^>]*\/><span>Episodes \(series only\)<\/span>/,
    );

    const seriesHtml = render('fictional', 'series');
    expect(seriesHtml).not.toContain('Episodes (series only)');
    expect(seriesHtml).toMatch(
      /<input[^>]*type="checkbox"[^>]*checked=""[^>]*\/><span>Episodes<\/span>/,
    );

    const docRealHtml = render('documented_real', 'standalone');
    expect(docRealHtml).toContain('Characters (disallowed for documented_real)');
    expect(docRealHtml).toMatch(
      /<input[^>]*type="checkbox"[^>]*disabled=""[^>]*\/><span>Characters \(disallowed for documented_real\)<\/span>/,
    );
  });
});
