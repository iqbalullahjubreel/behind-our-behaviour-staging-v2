import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.js';
import {
  addAudienceComment,
  recordAnalyticsSnapshot,
  resetAnalyticsForTests,
} from '../src/server/analytics.js';
import {
  resetAnalyticsAgentForTests,
  setAnalyticsGeminiCallerForTests,
} from '../src/server/analyticsAgent.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { loadServerConfig } from '../src/server/config.js';
import { redactSecretFromText } from '../src/server/creativeEngine.js';
import {
  resetCreatorIntelligenceForTests,
  setCreatorGeminiCallerForTests,
} from '../src/server/creatorIntelligence.js';
import { GeminiClientError } from '../src/server/geminiClient.js';
import { getPublishingReadinessSummary } from '../src/server/publishing.js';
import {
  InMemoryStorageRepository,
  setStorageRepositoryForTests,
} from '../src/server/repository.js';
import { resetSchedulerForTests } from '../src/server/scheduler.js';
import { setScriptGeminiCallerForTests } from '../src/server/scriptAgent.js';
import { setStoryDevGeminiCallerForTests } from '../src/server/storyDevelopmentAgent.js';
import { createStoryProject, transitionStoryWorkflow } from '../src/server/stories.js';
import { resetMockStoreForTests, store } from '../src/server/store.js';

function makeGeminiResponse<T = unknown>(data: unknown, model = 'gemini-3.5-flash-lite') {
  return {
    data: data as T,
    rawText: JSON.stringify(data),
    model,
    modelVersion: null,
    finishReason: 'STOP',
    usageMetadata: {
      promptTokenCount: 250,
      candidatesTokenCount: 180,
      totalTokenCount: 430,
    },
    latencyMs: 120,
    attempts: 1,
  };
}

describe('BOHB Autonomous Storytelling Platform Roadmap (Capabilities 1–10)', () => {
  const testConfig = loadServerConfig({ APP_ENV: 'staging', NODE_ENV: 'test' });
  const authProvider = new MockTestAuthProvider();
  const app = createApp({ config: testConfig, registerFallbacks: true, authProvider });

  let adminToken = '';
  let viewerToken = '';

  beforeEach(async () => {
    setStorageRepositoryForTests(new InMemoryStorageRepository());
    resetMockStoreForTests();
    resetAnalyticsForTests();
    resetAnalyticsAgentForTests();
    resetCreatorIntelligenceForTests();
    resetSchedulerForTests();
    authProvider.reset();

    setStoryDevGeminiCallerForTests(null);
    setScriptGeminiCallerForTests(null);
    setAnalyticsGeminiCallerForTests(null);
    setCreatorGeminiCallerForTests(null);

    const [adminLogin, viewerLogin] = await Promise.all([
      request(app).post('/api/auth/login').send({ identityId: 'test-admin' }),
      request(app).post('/api/auth/login').send({ identityId: 'test-viewer' }),
    ]);
    adminToken = adminLogin.body.token;
    viewerToken = viewerLogin.body.token;
  });

  afterEach(() => {
    setStoryDevGeminiCallerForTests(null);
    setScriptGeminiCallerForTests(null);
    setAnalyticsGeminiCallerForTests(null);
    setCreatorGeminiCallerForTests(null);
    setStorageRepositoryForTests(null);
    resetSchedulerForTests();
  });

  it('enforces authentication and RBAC on all new roadmap routes', async () => {
    const story = await createStoryProject({
      title: 'RBAC Guard Story',
      classification: 'fictional',
      genre: 'psychology',
    });

    // Unauthenticated -> 401
    expect((await request(app).post(`/api/stories/${story.id}/develop`).send({})).status).toBe(401);
    expect((await request(app).post(`/api/stories/${story.id}/script-draft`).send({})).status).toBe(401);
    expect((await request(app).get('/api/publishing/readiness')).status).toBe(401);
    expect((await request(app).post('/api/analytics/ai-insights').send({})).status).toBe(401);
    expect((await request(app).get('/api/creator-intelligence')).status).toBe(401);
    expect((await request(app).get('/api/orchestration/capabilities')).status).toBe(401);

    // VIEWER cannot write -> 403
    expect(
      (
        await request(app)
          .post(`/api/stories/${story.id}/develop`)
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({})
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/stories/${story.id}/script-draft`)
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({})
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/creator-intelligence/studies')
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({ creator_label: 'A', reference_title: 'B', hook_observation: 'C' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/analytics/ai-insights')
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({})
      ).status,
    ).toBe(403);
  });

  it('develops a story, blocks fabricated citations & documented_real invented characters, and refuses silent fallback on Gemini errors', async () => {
    const story = await createStoryProject({
      title: 'Sleep Avoidance Case Study',
      classification: 'documented_real',
      genre: 'psychology',
    });

    // 1. Gemini failure must return 502 with NO silent template fallback
    setStoryDevGeminiCallerForTests(async () => {
      throw new GeminiClientError('Upstream Gemini timeout', {
        code: 'GEMINI_TIMEOUT',
        statusCode: 502,
        retryable: true,
      });
    });
    const failedRes = await request(app)
      .post(`/api/stories/${story.id}/develop`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tone: 'calm' });
    expect(failedRes.status).toBe(502);
    expect(failedRes.body.error).toContain('Upstream Gemini timeout');

    // 2. Valid Gemini response with bad citation & invented character on documented_real
    setStoryDevGeminiCallerForTests(async <T>() =>
      makeGeminiResponse<T>({
        brief: {
          premise: 'Explores emotional avoidance driving late-night scrolling.',
          opening_hook: 'Why do you stay awake past midnight exhausted?',
          central_conflict: 'Short-term mood relief vs next-day regret.',
          stakes: 'Chronic sleep debt.',
          escalation: 'Each night feels slightly harder to stop.',
          major_revelations_or_twists: 'Revenge bedtime procrastination is often emotional regulation.',
          ending_and_payoff: 'Small friction changes help reclaim rest.',
          unresolved_questions_or_cliffhangers: 'What triggers your midnight loop?',
        },
        story_bible: {
          world_description: 'Grounded modern home at midnight.',
          setting: 'Quiet bedroom lit by phone screen',
          themes: ['avoidance', 'rest'],
          continuity_notes: ['Stay strictly abstract-scoped.'],
        },
        characters: [
          {
            name: 'Invented Detective',
            description: 'Should be blocked on documented_real.',
          },
        ],
        proposed_claims: [
          {
            claim_text: 'Everyone delays sleep for exactly 90 minutes.',
            claim_category: 'documented_fact',
            reference_ids: ['FAKE_REF_999'],
            rationale: 'Unsupported test claim',
          },
        ],
      }),
    );

    const devRes = await request(app)
      .post(`/api/stories/${story.id}/develop`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tone: 'reflective', pacing: 'slow-burn' });

    expect(devRes.status).toBe(200);
    expect(devRes.body.draft.review_status).toBe('draft');
    // Invented character blocked on documented_real
    expect(devRes.body.draft.characters).toHaveLength(0);
    expect(devRes.body.draft.flagged_items.length).toBeGreaterThanOrEqual(2);
    // Fabricated citation stripped / unsupported documented_fact rejected or flagged
    const persisted = await store.getStory(story.id);
    expect(persisted?.ai_development_draft?.id).toBe(devRes.body.draft.id);
  });

  it('requires review or explicit acknowledgement for selective apply and invalidates prior approval', async () => {
    const story = await createStoryProject({
      title: 'Evening Loop',
      classification: 'fictional',
      genre: 'psychological-drama',
    });

    // Move story to approved first so we can verify invalidation on apply
    await transitionStoryWorkflow(story.id, {
      status: 'under_review',
      actor: { userId: 'test-admin', role: 'ADMIN' },
      notes: 'Submit for review',
      canApprove: true,
    });
    await transitionStoryWorkflow(story.id, {
      status: 'approved',
      actor: { userId: 'test-admin', role: 'ADMIN' },
      notes: 'Initial human approval',
      canApprove: true,
    });

    setStoryDevGeminiCallerForTests(async <T>() =>
      makeGeminiResponse<T>({
        brief: {
          premise: 'A commuter realizes their alarm delay is a hidden pause button.',
          opening_hook: 'She silenced the alarm three times—not because she was tired.',
          central_conflict: 'Silence vs confronting the day.',
          stakes: 'Missed meeting and rising guilt.',
          escalation: 'Five minutes turns into forty.',
          major_revelations_or_twists: 'The delay buys control, not rest.',
          ending_and_payoff: 'She puts the phone in the hallway.',
          unresolved_questions_or_cliffhangers: 'Will it work tomorrow?',
        },
        story_bible: {
          world_description: 'Rainy apartment at dawn.',
          setting: 'Minimalist bedroom',
          themes: ['avoidance', 'control'],
          continuity_notes: ['Dawn blue lighting.'],
        },
        characters: [
          {
            name: 'Nadia',
            description: 'A burned-out product designer.',
            is_fictionalized: true,
          },
        ],
        episodes: [],
        scene_outline: [],
        proposed_claims: [],
      }),
    );

    const devRes = await request(app)
      .post(`/api/stories/${story.id}/develop`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tone: 'intimate' });
    expect(devRes.status).toBe(200);

    // Applying unreviewed draft WITHOUT acknowledgeDraftAi -> 400
    const blockedApply = await request(app)
      .post(`/api/stories/${story.id}/develop/apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sections: ['brief'] });
    expect(blockedApply.status).toBe(400);

    // Applying with explicit acknowledgement succeeds and invalidates prior approval
    const okApply = await request(app)
      .post(`/api/stories/${story.id}/develop/apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sections: ['brief', 'characters'], acknowledgeDraftAi: true });
    expect(okApply.status).toBe(200);
    expect(okApply.body.story.brief.opening_hook).toContain('silenced the alarm');
    expect(okApply.body.story.characters).toHaveLength(1);
    expect(okApply.body.story.workflow_status).toBe('under_review');
    expect(okApply.body.story.approved_revision).toBeNull();
    expect(okApply.body.story.script_production_eligible).toBe(false);
  });

  it('supports pre-approval script & scene planning and single-scene refine without bypassing ADMIN production approval', async () => {
    const story = await createStoryProject({
      title: 'Pre-Approval Script Test',
      classification: 'fictional',
      genre: 'thriller',
    });

    setScriptGeminiCallerForTests(async <T>({ systemInstruction }: { systemInstruction?: string }) => {
      if (systemInstruction?.includes('Refine ONLY the target scene')) {
        return makeGeminiResponse<T>({
          scene_number: 1,
          title: 'Tightened Opening',
          duration_seconds: 8,
          location: 'Hallway',
          mood: 'urgent',
          narration: 'The hallway went quiet the second her phone lit up.',
          dialogue: [],
          caption_text: 'The hallway went quiet.',
          visual_prompt: 'Faceless silhouette pausing beside a glowing screen.',
          source_reference_ids: [],
          claim_category: 'creative_addition',
        });
      }
      return makeGeminiResponse<T>({
        title: 'The Unsent Message',
        hook: 'She drafted the email three times—then closed the laptop.',
        opening_beat: 'Blue glow against a dark wall.',
        twist_or_revelation: 'Fear of imperfection masked as exhaustion.',
        ending_payoff: 'Sending an imperfect draft breaks the spell.',
        cliffhanger_or_cta: 'Which task are you avoiding tonight?',
        emotional_progression: ['tension', 'recognition', 'relief'],
        scenes: [
          {
            scene_number: 1,
            title: 'The Glow',
            duration_seconds: 12,
            location: 'Desk',
            mood: 'tense',
            narration: 'Midnight arrives and the cursor keeps blinking.',
            dialogue: [],
            caption_text: 'The cursor keeps blinking.',
            visual_prompt: 'Minimalist dark desk with glowing laptop.',
            source_reference_ids: ['INVALID_REF'],
            claim_category: 'documented_fact',
          },
        ],
      });
    });

    const draftRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tone: 'tense', targetDurationSeconds: 30 });
    expect(draftRes.status).toBe(200);
    expect(draftRes.body.scriptDraft.scenes).toHaveLength(1);
    // Invalid citation stripped and uncited documented_fact downgraded
    expect(draftRes.body.scriptDraft.scenes[0].source_reference_ids).toHaveLength(0);
    expect(draftRes.body.scriptDraft.scenes[0].claim_category).toBe('hypothesis');

    // Mark reviewed, then refine scene 1 -> revision increments and status resets to draft
    await request(app)
      .patch(`/api/stories/${story.id}/script-draft/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'reviewed' });
    const refineRes = await request(app)
      .post(`/api/stories/${story.id}/script-draft/scenes/1/refine`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ instructions: 'Make scene 1 punchier' });
    expect(refineRes.status).toBe(200);
    expect(refineRes.body.scriptDraft.revision).toBe(2);
    expect(refineRes.body.scriptDraft.review_status).toBe('draft');
    expect(refineRes.body.scriptDraft.scenes[0].title).toBe('Tightened Opening');

    // Production creation with useScriptDraft MUST still fail on unapproved draft story
    const prodBlocked = await request(app)
      .post('/api/productions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ storyId: story.id, useScriptDraft: true });
    expect(prodBlocked.status).toBe(400);
    expect(prodBlocked.body.error).toContain('not eligible');
  });

  it('redacts secrets safely and reports honest publishing readiness without auto-publish', async () => {
    const fakeSecret = 'sk-super-secret-value-123456';
    const cleaned = redactSecretFromText(`Error with key ${fakeSecret} in header`, fakeSecret);
    expect(cleaned).not.toContain(fakeSecret);

    const readiness = getPublishingReadinessSummary({});
    expect(readiness.human_approval_required).toBe(true);
    expect(readiness.auto_publish_enabled).toBe(false);
    expect(readiness.platforms).toHaveLength(5);
    expect(readiness.platforms.every((p) => p.manual_kit_ready && !p.live_api_activated)).toBe(true);

    const apiRes = await request(app)
      .get('/api/publishing/readiness')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.body.auto_publish_enabled).toBe(false);
  });

  it('rejects empty analytics AI analysis honestly and flags small samples when data exists', async () => {
    // Empty data -> 400
    const emptyRes = await request(app)
      .post('/api/analytics/ai-insights')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(emptyRes.status).toBe(400);

    recordAnalyticsSnapshot({
      platform: 'youtube',
      storyTitle: 'Sleep Avoidance Episode',
      storyGenre: 'psychology',
      views: 420,
      likes: 34,
      commentsCount: 6,
      shares: 9,
      completionRate: 58,
    });
    addAudienceComment({
      platform: 'youtube',
      authorLabel: 'viewer1',
      text: 'This explains why I scroll late every night.',
    });

    setAnalyticsGeminiCallerForTests(async <T>() =>
      makeGeminiResponse<T>({
        executive_summary: 'Moderate completion rate with strong viewer recognition.',
        retention_diagnoses: [
          {
            area: 'hook',
            finding: 'Opening question resonates quickly.',
            evidence_metric: '58% completion',
            recommended_change: 'Trim first beat by 2 seconds.',
          },
        ],
        comment_insights: ['Viewers recognize emotional avoidance in bedtime habits.'],
        narrative_adjustments: ['Show one practical friction step earlier.'],
        follow_up_story_angles: [
          {
            title: 'The Ten-Minute Buffer',
            rationale: 'Tests whether a concrete routine boosts saves.',
          },
        ],
        evidence_limitations: [],
      }),
    );

    const okRes = await request(app)
      .post('/api/analytics/ai-insights')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ focus: 'retention' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.report.follow_up_story_angles[0].claim_category).toBe('hypothesis');
    expect(okRes.body.report.follow_up_story_angles[0].requires_human_review).toBe(true);
    expect(
      okRes.body.report.evidence_limitations.some((l: string) =>
        l.toLowerCase().includes('small sample'),
      ),
    ).toBe(true);
  });

  it('enforces anti-copying originality checks and safe URLs in Creator Intelligence', async () => {
    // Reject unsafe javascript: URL
    const badUrl = await request(app)
      .post('/api/creator-intelligence/studies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        creator_label: 'Creator X',
        reference_title: 'Bad URL Study',
        reference_url: 'javascript:alert(1)',
        hook_observation: 'Opens with a sharp contrast question.',
      });
    expect(badUrl.status).toBe(400);

    const goodStudy = await request(app)
      .post('/api/creator-intelligence/studies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        creator_label: 'Behaviour Lab',
        platform: 'youtube',
        reference_title: 'Midnight Scroll Breakdown',
        reference_url: 'https://example.com/study',
        hook_observation: 'Opens with a concrete mirror moment about ignoring tomorrow morning guilt immediately',
      });
    expect(goodStudy.status).toBe(201);

    // 8+ consecutive word overlap flagged
    const overlapRes = await request(app)
      .post('/api/creator-intelligence/check-originality')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        text: 'This opens with a concrete mirror moment about ignoring tomorrow morning guilt immediately in scene one.',
      });
    expect(overlapRes.status).toBe(200);
    expect(overlapRes.body.is_original).toBe(false);
    expect(overlapRes.body.flagged_overlaps.length).toBeGreaterThan(0);

    // Pattern extraction via mocked Gemini
    setCreatorGeminiCallerForTests(async <T>() =>
      makeGeminiResponse<T>({
        summary: 'Abstract hook rhythm centered on recognition.',
        patterns: [
          {
            name: 'Mirror-Moment Opening',
            archetype: 'hook_structure',
            abstract_principle: 'Lead with an unmistakable everyday micro-behaviour.',
            how_to_apply: 'Open scene 1 with a quiet sensory decision before explaining the mechanism.',
            best_for_genres: ['psychology'],
            do_not_copy_guidance: 'Write completely original wording.',
            source_study_ids: [goodStudy.body.study.id],
            confidence: 0.82,
          },
        ],
      }),
    );

    const analyzeRes = await request(app)
      .post('/api/creator-intelligence/analyze')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(analyzeRes.status).toBe(200);
    expect(analyzeRes.body.report.patterns[0].originality_verified).toBe(true);
    expect(analyzeRes.body.report.patterns[0].copied_source_text).toBe(false);
  });

  it('runs checkpointed autonomous_story_briefing, resumes without repeating completed stages, and pauses strictly for human review', async () => {
    const story = await createStoryProject({
      title: 'Autonomous Briefing Story',
      classification: 'fictional',
      genre: 'psychology',
    });

    let devCalls = 0;
    let scriptCalls = 0;

    setStoryDevGeminiCallerForTests(async <T>() => {
      devCalls += 1;
      return makeGeminiResponse<T>({
        brief: {
          premise: 'A quiet habit loop becomes visible.',
          opening_hook: 'Notice what happens two seconds before you switch tabs.',
          central_conflict: 'Immediate relief vs long-term clarity.',
          stakes: 'Lost focus.',
          escalation: 'Tabs multiply.',
          major_revelations_or_twists: 'The switch is emotional, not logistical.',
          ending_and_payoff: 'A five-second pause breaks the loop.',
          unresolved_questions_or_cliffhangers: 'Which tab hides the discomfort?',
        },
        story_bible: {
          world_description: 'Modern study desk.',
          setting: 'Quiet room',
          themes: ['focus'],
          continuity_notes: [],
        },
        characters: [],
        episodes: [],
        scene_outline: [],
        proposed_claims: [],
      });
    });

    // Fail script_plan ONCE with a transient error so we verify checkpointed resume!
    setScriptGeminiCallerForTests(async <T>() => {
      scriptCalls += 1;
      if (scriptCalls === 1) {
        throw new Error('Temporary network hiccup');
      }
      return makeGeminiResponse<T>({
        title: 'Two Seconds Before',
        hook: 'Two seconds before you switch tabs, notice your shoulders.',
        opening_beat: 'Hands hover above the keyboard.',
        twist_or_revelation: 'Discomfort triggers escape.',
        ending_payoff: 'Exhale once before deciding.',
        cliffhanger_or_cta: 'Try it once today.',
        emotional_progression: ['restlessness', 'clarity'],
        scenes: [
          {
            scene_number: 1,
            title: 'The Hover',
            duration_seconds: 10,
            location: 'Desk',
            mood: 'calm',
            narration: 'Before you open a new tab, pause for two seconds.',
            dialogue: [],
            caption_text: 'Pause for two seconds.',
            visual_prompt: 'Soft desk lamp beside hands on keyboard.',
            source_reference_ids: [],
            claim_category: 'creative_addition',
          },
        ],
      });
    });

    const runRes = await request(app)
      .post('/api/workflows/runs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        action: 'autonomous_story_briefing',
        targetId: story.id,
        maxRetries: 1,
      });
    expect(runRes.status).toBe(202);
    const runId = runRes.body.id;

    // Wait for completion (auto-retry resumes after transient failure)
    let finalRun = runRes.body;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      const poll = await request(app)
        .get(`/api/workflows/runs/${runId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      finalRun = poll.body;
      if (finalRun.status === 'completed' || finalRun.status === 'failed') break;
    }

    expect(finalRun.status).toBe('completed');
    expect(finalRun.stage).toBe('awaiting_human_review');
    expect(finalRun.paused_for_human_review).toBe(true);
    expect(finalRun.completed_stages).toContain('verify_story');
    expect(finalRun.completed_stages).toContain('story_develop');
    expect(finalRun.completed_stages).toContain('script_plan');
    expect(finalRun.completed_stages).toContain('continuity_check');
    expect(finalRun.result_summary.autoApproved).toBe(false);
    expect(finalRun.result_summary.autoPublished).toBe(false);

    // Crucial: story_develop was checkpointed and NOT re-run during retry!
    expect(devCalls).toBe(1);
    expect(scriptCalls).toBe(2);

    // Story itself remains strictly 'draft' — never auto-approved!
    const refreshed = await store.getStory(story.id);
    expect(refreshed?.workflow_status).toBe('draft');
  });
});
