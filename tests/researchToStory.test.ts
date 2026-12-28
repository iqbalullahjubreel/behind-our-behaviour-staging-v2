import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { loadServerConfig } from '../src/server/config.js';
import type { ResearchDossier } from '../src/server/dossier.js';
import {
  InMemoryStorageRepository,
  setStorageRepositoryForTests,
} from '../src/server/repository.js';
import type { AiResearchBrief } from '../src/server/researchAgent.js';
import { createStoryFromAiAngle, linkResearchDossierToStory } from '../src/server/stories.js';
import { DEFAULT_CONTENT_ID, resetMockStoreForTests, store } from '../src/server/store.js';

const ANGLE_EMOTIONAL_AVOIDANCE_TITLE =
  'Why You Are Not Lazy: The Neuroscience of Emotional Avoidance.';
const ANGLE_BEDTIME_LOOP_TITLE =
  'The Midnight Loop: How Bedtime Procrastination Steals Our Sleep.';
const STALE_QUEUE_TITLE = 'Why Most Men Are Poor.';

function buildProcrastinationDossier(options?: {
  id?: string;
  withAiBrief?: boolean;
  reviewStatus?: 'draft' | 'reviewed';
}): ResearchDossier {
  const dossierId = options?.id ?? '4b8fe0c9-test-dossier-0001';
  const now = '2026-12-28T04:00:00.000Z';

  const references = [1, 2, 3].map((i) => ({
    reference_id: `R${i}`,
    paper_id: `paper-${i}`,
    title: `Procrastination Study ${i}`,
    authors: ['Sirois, F.'],
    publication_year: 2024,
    publication_name: 'Journal of Behavioural Psychology',
    doi: `10.1000/proc.${i}`,
    source_url: `https://example.org/proc-${i}`,
    screening_status: 'relevant' as const,
    relevance_score: 90,
    evaluator_version: 'deterministic-v1',
    has_abstract: true,
    abstract_length: 320,
    evidence_level: 'abstract_available' as const,
    provider: 'openalex',
    citation_label: `Sirois (2024)`,
  }));

  const brief: AiResearchBrief | null =
    options?.withAiBrief === false
      ? null
      : {
          id: 'ai-brief-procrastination-01',
          dossier_id: dossierId,
          content_id: DEFAULT_CONTENT_ID,
          topic: 'Procrastination',
          canonical_topic: 'Procrastination',
          topic_profile_id: 'procrastination',
          topic_profile_display_name: 'Procrastination',
          queue_topic_at_analysis: STALE_QUEUE_TITLE,
          topic_identity_source: 'research_profile',
          topic_identity_mismatch: true,
          topic_identity_warning:
            'Historical queue title does not match canonical research profile Procrastination.',
          agent_version: 'ai-research-agent-v1',
          provider: 'google-gemini-native-rest',
          model: 'gemini-3.5-flash-lite',
          model_version: null,
          is_ai_generated: true,
          evidence_scope: 'title_and_abstract_only',
          disclaimer:
            'AI synthesis based strictly on titles and abstracts. Requires human review.',
          generated_at: now,
          created_by: { userId: 'test-admin', role: 'ADMIN' },
          review_status: options?.reviewStatus ?? 'draft',
          review_notes: null,
          reviewed_by:
            options?.reviewStatus === 'reviewed'
              ? { userId: 'test-admin', role: 'ADMIN' }
              : null,
          reviewed_at: options?.reviewStatus === 'reviewed' ? now : null,
          validation_status: 'validated',
          validation_summary: {
            total_claims_checked: 5,
            valid_cited_claims: 5,
            rejected_or_flagged_claims: 0,
            invalid_reference_ids_removed: [],
            corpus_warnings: [],
          },
          usage: {
            prompt_tokens: 1000,
            output_tokens: 400,
            total_tokens: 1400,
            call_count: 2,
            batch_count: 1,
            total_latency_ms: 1200,
          },
          corpus_assessment: {
            status: 'aligned',
            total_papers: 3,
            relevant_count: 3,
            borderline_count: 0,
            off_topic_count: 0,
            title_only_count: 0,
            mismatch_ratio: 0,
            warnings: [],
          },
          executive_summary:
            'Across abstracts, procrastination links closely with short-term emotional regulation and bedtime delay.',
          supported_findings: [
            {
              id: 'sf-1',
              claim_category: 'supported_finding',
              statement:
                'Short-term mood repair goals predict task avoidance in abstract-reported samples.',
              reference_ids: ['R1', 'R2', 'R999'], // R999 intentionally invalid to test filtering
              confidence: 0.82,
              caveat: 'Abstract-only summary; full-text effect sizes unverified.',
              requires_full_text_check: true,
            },
            {
              id: 'sf-uncited',
              claim_category: 'supported_finding',
              statement: 'Unsupported uncited finding that must NOT be imported as documented_fact.',
              reference_ids: [],
              confidence: 0.4,
              caveat: 'No citation.',
              requires_full_text_check: true,
            },
          ],
          interpretations: [
            {
              id: 'int-1',
              claim_category: 'interpretation',
              statement:
                'Procrastination functions more like emotional avoidance than poor time management.',
              reference_ids: ['R1'],
              confidence: 0.74,
              caveat: 'Interpretive framing; requires human editorial check.',
              requires_full_text_check: true,
            },
          ],
          paper_appraisals: [],
          mechanisms_and_patterns: [],
          synthesis: {
            agreements: [],
            contradictions: [],
            research_gaps: [],
          },
          story_angles: [
            {
              id: 'angle-1',
              claim_category: 'hypothesis',
              title: ANGLE_EMOTIONAL_AVOIDANCE_TITLE,
              hook: 'What if your brain delays work to shield you from discomfort, not because you are lazy?',
              central_tension: 'Short-term emotional relief vs. long-term personal regret.',
              psychological_mechanisms: ['emotional regulation failure', 'temporal discounting'],
              evidence_caveats:
                'Derived from abstracts only; neuroscientific claims require full-text verification.',
              reference_ids: ['R1', 'R2', 'R888'], // R888 intentionally invalid
              evidence_strength: 'moderate_abstract',
              requires_human_review: true,
            },
            {
              id: 'angle-2',
              claim_category: 'hypothesis',
              title: ANGLE_BEDTIME_LOOP_TITLE,
              hook: 'Why do exhausted people stay awake scrolling even when they want to sleep?',
              central_tension: 'Reclaiming personal autonomy at night vs. next-day exhaustion.',
              psychological_mechanisms: ['bedtime procrastination', 'ego depletion'],
              evidence_caveats: 'Correlational abstract evidence; causality is not established.',
              reference_ids: ['R2', 'R3'],
              evidence_strength: 'limited_abstract',
              requires_human_review: true,
            },
            {
              id: 'angle-creative',
              claim_category: 'creative_addition',
              title: 'The 2 A.M. Conversation With Tomorrow',
              hook: 'A fictionalized dialogue between tonight-you and tomorrow-you.',
              central_tension: 'Present comfort negotiating with future consequences.',
              psychological_mechanisms: ['future-self disconnect'],
              evidence_caveats: 'Creative narrative device, not an empirical claim.',
              reference_ids: ['R1'],
              evidence_strength: 'limited_abstract',
              requires_human_review: true,
            },
          ],
          flagged_claims: [],
        };

  return {
    id: dossierId,
    content_id: DEFAULT_CONTENT_ID,
    topic: STALE_QUEUE_TITLE, // Historical stale queue title preserved
    canonical_topic: 'Procrastination',
    queue_topic: STALE_QUEUE_TITLE,
    topic_identity_source: 'research_profile',
    topic_mismatch_detected: true,
    topic_profile_id: 'procrastination',
    topic_profile_display_name: 'Procrastination',
    extractor_version: 'deterministic-abstract-extractor-v1',
    is_ai_generated: false,
    extraction_disclaimer: 'Deterministic extraction from titles and abstracts only.',
    evidence_scope: 'title_and_abstract_only',
    evidence_quality_rating: 'preliminary_abstract_only',
    review_status: 'draft',
    review_notes: null,
    created_by: { userId: 'test-admin', role: 'ADMIN' },
    reviewed_by: null,
    created_at: now,
    updated_at: now,
    reviewed_at: null,
    counts: {
      papers_considered: 3,
      screened_relevant: 3,
      screened_uncertain: 0,
      screened_irrelevant: 0,
      screened_pending: 0,
      papers_with_abstract: 3,
      papers_missing_abstract: 0,
      papers_short_abstract: 0,
      findings_count: 2,
      unclassified_excerpts_count: 0,
      title_only_records_count: 0,
      methods_documented_count: 1,
      limitations_documented_count: 1,
      agreements_count: 1,
      disagreements_count: 0,
      story_angles_count: 2,
      evidence_gaps_count: 0,
    },
    references,
    findings: [],
    interpretations: [],
    methods: [],
    limitations: [],
    agreements: [],
    disagreements: [],
    story_angles: [],
    evidence_gaps: [],
    unsupported_claims: [],
    claim_validation_results: [],
    traceability: {
      total_claims_checked: 0,
      verified_claims: 0,
      human_review_required_claims: 0,
      title_only_claims: 0,
      preliminary_lexical_matches: 0,
      flagged_unsupported_claims: 0,
      validation_method: 'preliminary_lexical_screening_not_semantic_verification',
      all_supported_claims_have_references: true,
    },
    ai_research_brief: brief,
  };
}

describe('Research Agent -> Story Intelligence Studio integration', () => {
  const testConfig = loadServerConfig({ APP_ENV: 'staging', NODE_ENV: 'test' });
  const authProvider = new MockTestAuthProvider();
  const app = createApp({ config: testConfig, registerFallbacks: true, authProvider });

  let adminToken = '';
  let viewerToken = '';

  beforeEach(async () => {
    setStorageRepositoryForTests(new InMemoryStorageRepository());
    resetMockStoreForTests();
    authProvider.reset();

    const [adminLogin, viewerLogin] = await Promise.all([
      request(app).post('/api/auth/login').send({ identityId: 'test-admin' }),
      request(app).post('/api/auth/login').send({ identityId: 'test-viewer' }),
    ]);

    adminToken = adminLogin.body.token;
    viewerToken = viewerLogin.body.token;
  });

  afterEach(() => {
    setStorageRepositoryForTests(null);
  });

  it('creates persistent stories from both verified procrastination angles with full context, caveats, and canonical topic', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'draft' });
    await store.saveDossier(dossier);

    const res1 = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dossierId: dossier.id,
        angleId: 'angle-1',
        acknowledgeDraftBrief: true,
      });

    expect(res1.status).toBe(201);
    expect(res1.body.title).toBe(ANGLE_EMOTIONAL_AVOIDANCE_TITLE);
    expect(res1.body.classification).toBe('inspired_by_real_events');
    expect(res1.body.workflow_status).toBe('draft');
    expect(res1.body.script_production_eligible).toBe(false);
    expect(res1.body.approved_by).toBeNull();
    expect(res1.body.persistence).toBe('in-memory');
    expect(res1.body.brief.opening_hook).toContain('shield you from discomfort');
    expect(res1.body.brief.central_conflict).toContain('Short-term emotional relief');
    expect(res1.body.brief.premise).toContain('Procrastination');
    expect(res1.body.brief.premise).toContain('title_and_abstract_only');
    expect(res1.body.brief.premise).toContain('UNREVIEWED AI BRIEF WARNING');
    // Invalid reference IDs R888 and R999 must be stripped
    expect(res1.body.brief.research_reference_ids).toEqual(['R1', 'R2']);

    // Canonical topic preserved while stale queue title is kept for auditability
    const handoff1 = res1.body.research_integration.source_research_handoff;
    expect(handoff1.canonical_topic).toBe('Procrastination');
    expect(handoff1.queue_topic).toBe(STALE_QUEUE_TITLE);
    expect(handoff1.topic_identity_mismatch).toBe(true);
    expect(handoff1.evidence_scope).toBe('title_and_abstract_only');
    expect(handoff1.ai_brief_id).toBe('ai-brief-procrastination-01');
    expect(handoff1.ai_brief_review_status).toBe('draft');
    expect(handoff1.unreviewed_ai_brief_acknowledged).toBe(true);
    expect(handoff1.source_angle_id).toBe('angle-1');
    expect(handoff1.psychological_mechanisms).toEqual([
      'emotional regulation failure',
      'temporal discounting',
    ]);
    expect(handoff1.supporting_reference_ids).toEqual(['R1', 'R2']);

    const linked1 = res1.body.research_integration.linked_dossiers[0];
    expect(linked1.topic).toBe('Procrastination');
    expect(linked1.canonical_topic).toBe('Procrastination');
    expect(linked1.queue_topic).toBe(STALE_QUEUE_TITLE);
    expect(linked1.topic_identity_mismatch).toBe(true);
    expect(linked1.evidence_scope).toBe('title_and_abstract_only');
    expect(linked1.ai_brief_unreviewed_warning).toContain('UNREVIEWED AI BRIEF WARNING');

    // Claim classification & evaluateStoryClaim integrity
    const claims1 = res1.body.research_integration.factual_claims;
    expect(claims1.some((c: any) => c.claim_category === 'hypothesis')).toBe(true);
    expect(claims1.some((c: any) => c.claim_category === 'documented_fact')).toBe(true);
    expect(claims1.some((c: any) => c.claim_category === 'interpretation')).toBe(true);
    // Uncited supported finding must NOT be imported as documented_fact
    expect(
      claims1.some((c: any) => c.claim_text.includes('Unsupported uncited finding')),
    ).toBe(false);
    // Invalid refs removed from imported documented_fact
    const docFact = claims1.find((c: any) => c.claim_category === 'documented_fact');
    expect(docFact.reference_ids).toEqual(['R1', 'R2']);
    expect(docFact.verification_status).toBe('source_linked_requires_human_review');
    expect(res1.body.research_integration.factual_integrity_summary.requires_human_verification).toBe(
      true,
    );
    expect(
      res1.body.research_integration.factual_integrity_summary.unsupported_factual_claims_count,
    ).toBe(0);

    // Persisted in repository
    const persisted1 = await store.getStory(res1.body.id);
    expect(persisted1).not.toBeNull();
    expect(persisted1?.title).toBe(ANGLE_EMOTIONAL_AVOIDANCE_TITLE);

    // Second procrastination angle
    const res2 = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dossierId: dossier.id,
        angleId: 'angle-2',
        acknowledgeDraftBrief: true,
      });

    expect(res2.status).toBe(201);
    expect(res2.body.title).toBe(ANGLE_BEDTIME_LOOP_TITLE);
    expect(res2.body.research_integration.source_research_handoff.supporting_reference_ids).toEqual([
      'R2',
      'R3',
    ]);
    const persisted2 = await store.getStory(res2.body.id);
    expect(persisted2).not.toBeNull();
    expect(persisted2?.title).toBe(ANGLE_BEDTIME_LOOP_TITLE);
  });

  it('keeps creative additions separated and rejects automatic documented_real classification', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'reviewed' });
    await store.saveDossier(dossier);

    // Explicit documented_real is blocked on automated import
    const blockedRes = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dossierId: dossier.id,
        angleId: 'angle-1',
        classification: 'documented_real',
      });
    expect(blockedRes.status).toBe(400);
    expect(blockedRes.body.error).toContain('documented_real');
    expect(await store.listStories()).toHaveLength(0);

    // Reviewed brief succeeds without draft acknowledgement and keeps creative addition separate
    const creativeRes = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dossierId: dossier.id,
        angleId: 'angle-creative',
        includeBriefClaims: false,
      });
    expect(creativeRes.status).toBe(201);
    expect(creativeRes.body.research_integration.source_research_handoff.ai_brief_unreviewed_warning).toBeNull();
    expect(creativeRes.body.research_integration.fictionalized_elements.length).toBeGreaterThan(0);
    const creativeClaim = creativeRes.body.research_integration.factual_claims[0];
    expect(creativeClaim.claim_category).toBe('creative_addition');
    expect(creativeClaim.verification_status).toBe('not_applicable_creative');
    expect(creativeClaim.reference_ids).toEqual([]);
  });

  it('requires explicit acknowledgement for draft AI briefs and leaves no orphan story on rejection', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'draft' });
    await store.saveDossier(dossier);

    const missingAck = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dossierId: dossier.id,
        angleId: 'angle-1',
      });

    expect(missingAck.status).toBe(400);
    expect(missingAck.body.error).toContain('acknowledgeDraftBrief');
    expect(await store.listStories()).toHaveLength(0);
  });

  it('returns 404/400 for invalid dossier, invalid angle, and missing AI brief with no orphan stories', async () => {
    const dossierNoBrief = buildProcrastinationDossier({
      id: 'dossier-without-brief',
      withAiBrief: false,
    });
    const dossierWithBrief = buildProcrastinationDossier({
      id: 'dossier-with-brief',
      reviewStatus: 'reviewed',
    });
    await store.saveDossier(dossierNoBrief);
    await store.saveDossier(dossierWithBrief);

    const badDossier = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dossierId: 'does-not-exist', angleId: 'angle-1' });
    expect(badDossier.status).toBe(404);

    const noBrief = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dossierId: dossierNoBrief.id, angleId: 'angle-1' });
    expect(noBrief.status).toBe(400);
    expect(noBrief.body.error).toContain('AI Research Brief');

    const badAngle = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dossierId: dossierWithBrief.id, angleId: 'angle-missing' });
    expect(badAngle.status).toBe(404);

    expect(await store.listStories()).toHaveLength(0);
  });

  it('enforces auth and stories:write RBAC on POST /api/stories/from-research', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'reviewed' });
    await store.saveDossier(dossier);

    const unauth = await request(app)
      .post('/api/stories/from-research')
      .send({ dossierId: dossier.id, angleId: 'angle-1' });
    expect(unauth.status).toBe(401);

    const viewerForbidden = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ dossierId: dossier.id, angleId: 'angle-1' });
    expect(viewerForbidden.status).toBe(403);

    expect(await store.listStories()).toHaveLength(0);
  });

  it('uses canonical topic in linkResearchDossierToStory while preserving stale queue title', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'reviewed' });
    await store.saveDossier(dossier);

    const story = await createStoryFromAiAngle({
      dossierId: dossier.id,
      angleId: 'angle-1',
      actor: { userId: 'test-admin', role: 'ADMIN' },
    });

    const relinked = await linkResearchDossierToStory(story.id, dossier.id);
    const linked = relinked.research_integration.linked_dossiers[0];
    expect(linked.topic).toBe('Procrastination');
    expect(linked.canonical_topic).toBe('Procrastination');
    expect(linked.queue_topic).toBe(STALE_QUEUE_TITLE);
    expect(linked.topic_identity_mismatch).toBe(true);
    expect(linked.evidence_scope).toBe('title_and_abstract_only');
  });

  it('reports accurate persistence mode on /api/stories and /api/stories/from-research', async () => {
    const dossier = buildProcrastinationDossier({ reviewStatus: 'reviewed' });
    await store.saveDossier(dossier);

    const listRes = await request(app)
      .get('/api/stories')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.persistence).toBe('in-memory');

    const createRes = await request(app)
      .post('/api/stories/from-research')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dossierId: dossier.id, angleId: 'angle-1' });
    expect(createRes.status).toBe(201);
    expect(createRes.body.persistence).toBe('in-memory');
  });
});
