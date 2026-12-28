import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InMemoryStorageRepository,
  setStorageRepositoryForTests,
} from '../src/server/repository.js';
import {
  detectTopicIdentityMismatch,
  generateResearchDossier,
  resolveCanonicalResearchTopic,
  type ResearchDossier,
} from '../src/server/dossier.js';
import {
  GEMINI_DEFAULT_TEMPERATURE,
  GEMINI_NATIVE_DEFAULT_MODEL,
  GeminiClientError,
  generateGeminiJson,
  parseGeminiJsonText,
  validateGeminiBaseUrl,
} from '../src/server/geminiClient.js';
import {
  analyzeDossierWithAi,
  chunkArray,
  generateAiResearchBrief,
  ResearchAgentError,
  reviewDossierAiBrief,
  validateAndSanitizeSynthesis,
} from '../src/server/researchAgent.js';
import { resetMockStoreForTests, store, type ResearchPaper } from '../src/server/store.js';

function makeReference(index: number, hasAbstract = true) {
  const refId = `R${index}`;
  const paperId = `paper-${index}`;
  return {
    reference_id: refId,
    paper_id: paperId,
    title: `Study ${index}: Emotional Regulation and Task Delay`,
    authors: ['Doe, J.'],
    publication_year: 2024,
    publication_name: 'Journal of Behavioural Science',
    doi: `10.1000/test.${index}`,
    source_url: `https://example.org/paper-${index}`,
    screening_status: 'relevant' as const,
    relevance_score: 85,
    evaluator_version: 'deterministic-v1',
    has_abstract: hasAbstract,
    abstract_length: hasAbstract ? 240 : 0,
    evidence_level: hasAbstract ? ('abstract_available' as const) : ('missing_abstract' as const),
    provider: 'openalex',
    citation_label: `Doe (2024)`,
  };
}

function makePaper(index: number, contentId: string, abstract: string | null): ResearchPaper {
  return {
    id: `paper-${index}`,
    content_id: contentId,
    title: `Study ${index}: Emotional Regulation and Task Delay`,
    doi: `10.1000/test.${index}`,
    abstract,
    authors: ['Doe, J.'],
    publication_year: 2024,
    publication_name: 'Journal of Behavioural Science',
    source_url: `https://example.org/paper-${index}`,
    metadata: {},
  };
}

function makeDossier(count = 20, missingAbstractIndices: number[] = [], topic = 'Procrastination mechanisms'): ResearchDossier {
  const references = Array.from({ length: count }, (_, i) =>
    makeReference(i + 1, !missingAbstractIndices.includes(i + 1)),
  );
  return {
    id: 'dossier-test-1',
    content_id: 'content-test-1',
    topic,
    topic_profile_id: 'procrastination',
    topic_profile_display_name: 'Procrastination',
    extractor_version: 'deterministic-abstract-extractor-v1',
    is_ai_generated: false,
    extraction_disclaimer: 'Deterministic extraction only.',
    evidence_scope: 'title_and_abstract_only',
    evidence_quality_rating: missingAbstractIndices.length > 0 ? 'limited_mixed' : 'preliminary_abstract_only',
    review_status: 'draft',
    review_notes: null,
    created_by: { userId: 'editor-1', role: 'EDITOR' },
    reviewed_by: null,
    created_at: '2026-12-28T00:00:00.000Z',
    updated_at: '2026-12-28T00:00:00.000Z',
    reviewed_at: null,
    counts: {
      papers_considered: count,
      screened_relevant: count,
      screened_uncertain: 0,
      screened_irrelevant: 0,
      screened_pending: 0,
      papers_with_abstract: count - missingAbstractIndices.length,
      papers_missing_abstract: missingAbstractIndices.length,
      papers_short_abstract: 0,
      findings_count: 2,
      unclassified_excerpts_count: 0,
      title_only_records_count: missingAbstractIndices.length,
      methods_documented_count: 1,
      limitations_documented_count: 1,
      agreements_count: 1,
      disagreements_count: 0,
      story_angles_count: 1,
      evidence_gaps_count: 0,
    },
    references,
    findings: [
      {
        id: 'F-1',
        claim_type: 'reported_finding',
        excerpt_category: 'result_candidate',
        classification_reason: 'Contains result marker',
        verification_status: 'verified_source_excerpt',
        source_scope: 'abstract_excerpt',
        statement: 'Deterministic excerpt kept unchanged.',
        excerpt: 'Deterministic excerpt kept unchanged.',
        matched_concepts: ['self_regulation'],
        supporting_paper_ids: ['paper-1'],
        reference_ids: ['R1'],
        note: 'Original deterministic finding.',
      },
    ],
    interpretations: [],
    methods: [],
    limitations: [],
    agreements: [],
    disagreements: [],
    story_angles: [
      {
        id: 'S-det-1',
        claim_type: 'story_hypothesis',
        title: 'Deterministic Angle',
        hook_question: 'Original deterministic hook?',
        rationale: 'Kept untouched.',
        evidence_strength: 'limited_abstract',
        established_fact: false,
        requires_investigation: true,
        supporting_paper_ids: ['paper-1'],
        reference_ids: ['R1'],
        caveat: 'Deterministic caveat.',
      },
    ],
    evidence_gaps: [],
    unsupported_claims: [],
    claim_validation_results: [],
    traceability: {
      total_claims_checked: 1,
      verified_claims: 1,
      human_review_required_claims: 0,
      title_only_claims: 0,
      preliminary_lexical_matches: 0,
      flagged_unsupported_claims: 0,
      validation_method: 'preliminary_lexical_screening_not_semantic_verification',
      all_supported_claims_have_references: true,
    },
  };
}

describe('Native Gemini REST client', () => {
  it('parses plain and markdown-fenced JSON output', () => {
    expect(parseGeminiJsonText('{"ok":true}')).toEqual({ ok: true });
    expect(parseGeminiJsonText('```json\n{"mechanism":"temporal discounting"}\n```')).toEqual({
      mechanism: 'temporal discounting',
    });
    expect(() => parseGeminiJsonText('not json')).toThrow(GeminiClientError);
  });

  it('rejects insecure HTTP and loopback base URLs', () => {
    expect(() => validateGeminiBaseUrl('http://generativelanguage.googleapis.com/v1beta')).toThrow(
      GeminiClientError,
    );
    expect(() => validateGeminiBaseUrl('https://127.0.0.1/v1beta')).toThrow(GeminiClientError);
    expect(() => validateGeminiBaseUrl('https://localhost:8080/v1beta')).toThrow(GeminiClientError);
  });

  it('sends server-side x-goog-api-key header, JSON mode, low temperature, and default model', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-3.5-flash-lite',
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 30, totalTokenCount: 50 },
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: '{"mechanism":"mood repair","confidence":0.88}' }] },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await generateGeminiJson<{ mechanism: string; confidence: number }>({
      prompt: 'Test prompt',
      env: { GEMINI_API_KEY: 'AIzaTestSecretKey1234567890' },
      fetchImpl: mockFetch,
      validate: (raw) => {
        const rec = raw as Record<string, unknown>;
        if (typeof rec.mechanism !== 'string') throw new Error('missing mechanism');
        return { mechanism: rec.mechanism, confidence: Number(rec.confidence) };
      },
    });

    expect(capturedUrl).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_NATIVE_DEFAULT_MODEL}:generateContent`,
    );
    expect(capturedUrl).not.toContain('AIzaTestSecretKey');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('AIzaTestSecretKey1234567890');
    const parsedBody = JSON.parse(String(capturedInit?.body));
    expect(parsedBody.generationConfig.responseMimeType).toBe('application/json');
    expect(parsedBody.generationConfig.temperature).toBe(GEMINI_DEFAULT_TEMPERATURE);
    expect(res.data).toEqual({ mechanism: 'mood repair', confidence: 0.88 });
    expect(res.usageMetadata.totalTokenCount).toBe(50);
    expect(res.attempts).toBe(1);
  });

  it('retries transient HTTP 503 with bounded exponential backoff and succeeds', async () => {
    const delays: number[] = [];
    let callCount = 0;

    const mockFetch: typeof fetch = async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ error: { code: 503, message: 'Temporary overload', status: 'UNAVAILABLE' } }),
          { status: 503 },
        );
      }
      return new Response(
        JSON.stringify({
          modelVersion: 'gemini-3.5-flash-lite',
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
        { status: 200 },
      );
    };

    const res = await generateGeminiJson<{ ok: boolean }>({
      prompt: 'Retry test',
      env: { GEMINI_API_KEY: 'AIzaTestSecretKey1234567890' },
      fetchImpl: mockFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
      baseBackoffMs: 100,
      maxRetries: 2,
    });

    expect(callCount).toBe(2);
    expect(delays.length).toBe(1);
    expect(delays[0]).toBeGreaterThanOrEqual(100);
    expect(res.attempts).toBe(2);
    expect(res.data).toEqual({ ok: true });
  });

  it('redacts secrets from HTTP errors and does not retry schema validation failures', async () => {
    const secret = 'AIzaSuperSecretValue1234567890';
    await expect(
      generateGeminiJson({
        prompt: 'Error test',
        env: { GEMINI_API_KEY: secret },
        maxRetries: 2,
        sleepImpl: async () => {},
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: `Invalid key ${secret}` } }), {
            status: 400,
          }),
      }),
    ).rejects.toThrowError(/\[REDACTED\]/);

    let schemaAttempts = 0;
    await expect(
      generateGeminiJson({
        prompt: 'Schema test',
        env: { GEMINI_API_KEY: secret },
        maxRetries: 2,
        sleepImpl: async () => {},
        fetchImpl: async () => {
          schemaAttempts++;
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"wrong":1}' }] } }],
            }),
            { status: 200 },
          );
        },
        validate: () => {
          throw new Error('missing required field');
        },
      }),
    ).rejects.toThrowError(/schema validation/i);
    expect(schemaAttempts).toBe(1);
  });

  it('throws GEMINI_NOT_CONFIGURED when API key is missing', async () => {
    await expect(generateGeminiJson({ prompt: 'test', env: {} })).rejects.toMatchObject({
      code: 'GEMINI_NOT_CONFIGURED',
      statusCode: 503,
    });
  });
});

describe('AI Research Intelligence Agent', () => {
  beforeEach(() => {
    setStorageRepositoryForTests(new InMemoryStorageRepository());
    resetMockStoreForTests();
  });

  afterEach(() => {
    setStorageRepositoryForTests(null);
  });

  it('chunks papers into batches of 9 and aggregates usage tokens', async () => {
    const dossier = makeDossier(20, [20]);
    const papers = dossier.references.map((r, i) =>
      makePaper(i + 1, dossier.content_id, i + 1 === 20 ? null : `Abstract text for study ${i + 1} showing mood repair effects.`),
    );

    expect(chunkArray(papers, 9).map((b) => b.length)).toEqual([9, 9, 2]);

    const seenBatchSizes: number[] = [];
    const mockGenerate = vi.fn(async (req: any) => {
      const parsedPrompt = JSON.parse(req.prompt);
      if (Array.isArray(parsedPrompt.papers)) {
        seenBatchSizes.push(parsedPrompt.papers.length);
        return {
          data: parsedPrompt.papers.map((p: any) => ({
            reference_id: p.reference_id,
            relevance_score: 88,
            relevance_verdict: 'relevant',
            relevance_rationale: 'Directly studies procrastination.',
            research_design: 'Cross-sectional survey',
            population: 'University students',
            key_findings: ['Task aversiveness correlated with delay.'],
            evidence_strength: 'moderate_abstract',
            limitations: ['Self-reported measures'],
            mechanisms: ['Short-term mood repair'],
            confidence: 0.9,
          })),
          model: 'gemini-3.5-flash-lite',
          modelVersion: 'gemini-3.5-flash-lite',
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
          latencyMs: 250,
          attempts: 1,
        };
      }
      return {
        data: {
          executive_summary: 'Abstracts consistently link aversive emotions to task avoidance.',
          supported_findings: [
            { statement: 'Task aversiveness predicts delay.', reference_ids: ['R1', 'R2'], confidence: 0.85, caveat: 'Abstract only.' },
          ],
          interpretations: [
            { statement: 'Procrastination functions as mood repair.', reference_ids: ['R1', 'R3'], confidence: 0.7, caveat: 'Non-causal.' },
          ],
          mechanisms_and_patterns: [
            { name: 'Temporal Discounting', description: 'Immediate relief beats delayed payoff.', claim_category: 'interpretation', reference_ids: ['R1', 'R4'], confidence: 0.75, caveat: 'Abstract synthesis.' },
          ],
          agreements: [
            { theme: 'Emotion regulation', summary: 'Multiple abstracts link negative affect to delay.', claim_category: 'supported_finding', reference_ids: ['R1', 'R2'], confidence: 0.8 },
          ],
          contradictions: [
            { issue: 'Conscientiousness vs affect', summary: 'Relative weighting differs across samples.', claim_category: 'interpretation', reference_ids: ['R2', 'R5'], possible_reason: 'Different scales.' },
          ],
          research_gaps: [
            { gap: 'Limited longitudinal trials', why_it_matters: 'Cannot establish causality.', severity: 'high', reference_ids: ['R1'] },
          ],
          story_angles: [
            {
              title: 'Why Smart People Delay Simple Tasks',
              hook: 'You do not put off work because you forgot—you put it off because it hurts.',
              central_tension: 'Short-term relief vs long-term regret.',
              psychological_mechanisms: ['Mood repair', 'Temporal discounting'],
              evidence_caveats: 'Verify longitudinal effect sizes in full papers.',
              claim_category: 'hypothesis',
              reference_ids: ['R1', 'R2'],
              evidence_strength: 'moderate_abstract',
            },
          ],
        },
        model: 'gemini-3.5-flash-lite',
        modelVersion: 'gemini-3.5-flash-lite',
        finishReason: 'STOP',
        usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 120, totalTokenCount: 320 },
        latencyMs: 400,
        attempts: 1,
      };
    });

    const brief = await generateAiResearchBrief(dossier, {
      papers,
      batchSize: 9,
      env: { GEMINI_API_KEY: 'AIzaMockKey1234567890' },
      generateJsonImpl: mockGenerate as any,
    });

    expect(seenBatchSizes).toEqual([9, 9, 2]);
    expect(mockGenerate).toHaveBeenCalledTimes(4);
    expect(brief.usage.batch_count).toBe(3);
    expect(brief.usage.call_count).toBe(4);
    expect(brief.usage.total_tokens).toBe(150 * 3 + 320);
    expect(brief.is_ai_generated).toBe(true);
    expect(brief.review_status).toBe('draft');
    expect(brief.evidence_scope).toBe('title_and_abstract_only');
    // Missing abstract paper R20 must be downgraded to title_only even though mock returned findings + 0.9 confidence
    const r20 = brief.paper_appraisals.find((a) => a.reference_id === 'R20')!;
    expect(r20.evidence_scope).toBe('title_only');
    expect(r20.evidence_strength).toBe('title_only');
    expect(r20.key_findings).toEqual([]);
    expect(r20.confidence).toBeLessThanOrEqual(0.4);
  });

  it('strips fabricated reference IDs, rejects uncited claims, and flags full-text overclaims', () => {
    const allowed = new Set(['R1', 'R2']);
    const result = validateAndSanitizeSynthesis(
      {
        supported_findings: [
          { statement: 'Valid finding with mixed IDs', reference_ids: ['R1', 'R999'], confidence: 0.8, caveat: 'c' },
          { statement: 'Fabricated-only finding', reference_ids: ['R888'], confidence: 0.9, caveat: 'c' },
          { statement: 'Uncited finding', reference_ids: [], confidence: 0.7, caveat: 'c' },
          { statement: 'Our full-text review proved causality.', reference_ids: ['R2'], confidence: 0.9, caveat: 'c' },
        ],
        interpretations: [],
        mechanisms_and_patterns: [],
        agreements: [],
        contradictions: [],
        research_gaps: [],
        story_angles: [
          {
            title: 'Creative Exploratory Frame',
            hook: 'What if relief is the real trap?',
            central_tension: 'Relief vs regret',
            psychological_mechanisms: ['Avoidance'],
            evidence_caveats: 'Creative framing only.',
            claim_category: 'creative_addition',
            reference_ids: [],
            evidence_strength: 'weak',
          },
          {
            title: 'Uncited Research Hypothesis',
            hook: 'Claimed fact with no paper',
            central_tension: 'None',
            psychological_mechanisms: [],
            evidence_caveats: 'c',
            claim_category: 'hypothesis',
            reference_ids: ['R777'],
            evidence_strength: 'weak',
          },
        ],
      },
      allowed,
      {
        status: 'aligned',
        total_papers: 2,
        relevant_count: 2,
        borderline_count: 0,
        off_topic_count: 0,
        title_only_count: 0,
        mismatch_ratio: 0,
        warnings: [],
      },
    );

    expect(result.supported_findings).toHaveLength(2);
    expect(result.supported_findings[0].reference_ids).toEqual(['R1']);
    expect(result.validation_summary.invalid_reference_ids_removed).toEqual(['R999', 'R888', 'R777']);
    expect(result.story_angles).toHaveLength(1);
    expect(result.story_angles[0].claim_category).toBe('creative_addition');
    expect(result.flagged_claims.some((f) => /full-text/i.test(f.reason))).toBe(true);
    expect(result.validation_status).toBe('validated_with_warnings');
  });

  it('flags mismatched research corpus when majority of papers are off-topic', async () => {
    const dossier = makeDossier(4, [], 'Why Most Men Are Poor.');
    const papers = dossier.references.map((r, i) =>
      makePaper(i + 1, dossier.content_id, `Academic procrastination abstract ${i + 1}.`),
    );

    const brief = await generateAiResearchBrief(dossier, {
      papers,
      env: { GEMINI_API_KEY: 'AIzaMockKey1234567890' },
      generateJsonImpl: (async (req: any) => {
        const promptObj = JSON.parse(req.prompt);
        if (Array.isArray(promptObj.papers)) {
          return {
            data: promptObj.papers.map((p: any) => ({
              reference_id: p.reference_id,
              relevance_score: 15,
              relevance_verdict: 'off_topic',
              relevance_rationale: 'Studies academic procrastination, not poverty.',
              research_design: 'Survey',
              population: 'Students',
              key_findings: ['Task delay linked to anxiety.'],
              evidence_strength: 'limited_abstract',
              limitations: ['Off-topic sample'],
              mechanisms: ['Avoidance'],
              confidence: 0.85,
            })),
            model: 'gemini-3.5-flash-lite',
            modelVersion: 'gemini-3.5-flash-lite',
            finishReason: 'STOP',
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 50, totalTokenCount: 100 },
            latencyMs: 100,
            attempts: 1,
          };
        }
        return {
          data: {
            executive_summary: 'The collected corpus is off-topic and cannot answer why most men are poor.',
            supported_findings: [],
            interpretations: [],
            mechanisms_and_patterns: [],
            agreements: [],
            contradictions: [],
            research_gaps: [
              { gap: 'Missing poverty economics literature', why_it_matters: 'Corpus covers procrastination instead.', severity: 'high', reference_ids: ['R1'] },
            ],
            story_angles: [],
          },
          model: 'gemini-3.5-flash-lite',
          modelVersion: 'gemini-3.5-flash-lite',
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 50, totalTokenCount: 100 },
          latencyMs: 100,
          attempts: 1,
        };
      }) as any,
    });

    expect(brief.corpus_assessment.status).toBe('mismatched');
    expect(brief.corpus_assessment.off_topic_count).toBe(4);
    expect(brief.validation_status).toBe('flagged_weak_corpus');
  });

  it('preserves deterministic dossier unchanged on failure and supports persistence + human review', async () => {
    const dossier = makeDossier(2);
    await store.saveDossier(dossier);
    const papers = dossier.references.map((r, i) =>
      makePaper(i + 1, dossier.content_id, `Abstract ${i + 1} on procrastination.`),
    );

    // 1. Failure leaves deterministic dossier untouched
    await expect(
      analyzeDossierWithAi(dossier.id, {
        papers,
        actor: { userId: 'editor-1', role: 'EDITOR' },
        generateJsonImpl: async () => {
          throw new GeminiClientError('Gemini API returned HTTP 503: overloaded', {
            code: 'GEMINI_HTTP_ERROR',
            statusCode: 502,
            retryable: true,
          });
        },
      }),
    ).rejects.toBeInstanceOf(ResearchAgentError);

    const afterFailure = await store.getDossier(dossier.id);
    expect(afterFailure?.ai_research_brief).toBeUndefined();
    expect(afterFailure?.is_ai_generated).toBe(false);
    expect(afterFailure?.findings[0].statement).toBe('Deterministic excerpt kept unchanged.');

    // 2. Success stores brief additively in draft status, leaving deterministic fields intact
    const { dossier: updated } = await analyzeDossierWithAi(dossier.id, {
      papers,
      actor: { userId: 'editor-1', role: 'EDITOR' },
      generateJsonImpl: (async (req: any) => {
        const promptObj = JSON.parse(req.prompt);
        if (Array.isArray(promptObj.papers)) {
          return {
            data: promptObj.papers.map((p: any) => ({
              reference_id: p.reference_id,
              relevance_score: 90,
              relevance_verdict: 'relevant',
              relevance_rationale: 'Relevant.',
              research_design: 'Survey',
              population: 'Adults',
              key_findings: ['Finding A'],
              evidence_strength: 'moderate_abstract',
              limitations: ['Cross-sectional'],
              mechanisms: ['Mood repair'],
              confidence: 0.8,
            })),
            model: 'gemini-3.5-flash-lite',
            modelVersion: 'gemini-3.5-flash-lite',
            finishReason: 'STOP',
            usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 40, totalTokenCount: 80 },
            latencyMs: 120,
            attempts: 1,
          };
        }
        return {
          data: {
            executive_summary: 'Brief summary.',
            supported_findings: [{ statement: 'Mood repair linked to delay.', reference_ids: ['R1'], confidence: 0.8, caveat: 'Abstract only.' }],
            interpretations: [],
            mechanisms_and_patterns: [],
            agreements: [],
            contradictions: [],
            research_gaps: [],
            story_angles: [],
          },
          model: 'gemini-3.5-flash-lite',
          modelVersion: 'gemini-3.5-flash-lite',
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 40, totalTokenCount: 80 },
          latencyMs: 120,
          attempts: 1,
        };
      }) as any,
    });

    expect(updated.is_ai_generated).toBe(false);
    expect(updated.extractor_version).toBe('deterministic-abstract-extractor-v1');
    expect(updated.findings[0].statement).toBe('Deterministic excerpt kept unchanged.');
    expect(updated.ai_research_brief?.is_ai_generated).toBe(true);
    expect(updated.ai_research_brief?.review_status).toBe('draft');
    expect(updated.ai_research_brief?.model).toBe('gemini-3.5-flash-lite');

    // 3. Human review updates AI brief review status independently
    const reviewed = await reviewDossierAiBrief(dossier.id, {
      status: 'reviewed',
      reviewNotes: 'Checked R1 abstract; approved for Story Studio exploration.',
      actor: { userId: 'reviewer-1', role: 'ADMIN' },
    });
    expect(reviewed.ai_research_brief?.review_status).toBe('reviewed');
    expect(reviewed.ai_research_brief?.reviewed_by?.userId).toBe('reviewer-1');
    expect(reviewed.review_status).toBe('draft'); // deterministic review status unchanged
  });

  it('uses canonical Procrastination topic for 38 procrastination papers even when legacy queue title is stale', async () => {
    // Mirrors legacy staging dossier 4b8fe0c9: stale queue title "Why Most Men Are Poor.", no canonical_topic field
    const legacyDossier = makeDossier(38, [], 'Why Most Men Are Poor.');
    expect(legacyDossier.canonical_topic).toBeUndefined();

    const resolved = resolveCanonicalResearchTopic(legacyDossier);
    expect(resolved.canonicalTopic).toBe('Procrastination');
    expect(resolved.queueTopic).toBe('Why Most Men Are Poor.');
    expect(resolved.profileId).toBe('procrastination');
    expect(resolved.source).toBe('research_profile');
    expect(resolved.hasMismatch).toBe(true);
    expect(detectTopicIdentityMismatch('Academic Procrastination Habits', 'Procrastination', ['procrastinat'])).toBe(false);

    const papers = legacyDossier.references.map((r, i) =>
      makePaper(
        i + 1,
        legacyDossier.content_id,
        `Study ${i + 1} investigates academic procrastination, task aversiveness, and emotion regulation.`,
      ),
    );

    const capturedPrompts: Array<Record<string, unknown>> = [];
    const brief = await generateAiResearchBrief(legacyDossier, {
      papers,
      batchSize: 9,
      env: { GEMINI_API_KEY: 'AIzaMockKey1234567890' },
      generateJsonImpl: (async (req: any) => {
        const promptObj = JSON.parse(req.prompt);
        capturedPrompts.push(promptObj);
        if (Array.isArray(promptObj.papers)) {
          // Strict check: prompt evaluates against canonical target_topic "Procrastination", never stale queue label
          const targetTopic = String(promptObj.target_topic);
          const isProcrastinationTopic = /procrastinat/i.test(targetTopic);
          return {
            data: promptObj.papers.map((p: any) => ({
              reference_id: p.reference_id,
              relevance_score: isProcrastinationTopic ? 90 : 10,
              relevance_verdict: isProcrastinationTopic ? 'relevant' : 'off_topic',
              relevance_rationale: isProcrastinationTopic
                ? 'Directly examines procrastination and emotion regulation.'
                : 'Off topic.',
              research_design: 'Survey',
              population: 'Students',
              key_findings: ['Task aversiveness correlated with procrastination.'],
              evidence_strength: 'moderate_abstract',
              limitations: ['Cross-sectional design'],
              mechanisms: ['Mood repair'],
              confidence: 0.85,
            })),
            model: 'gemini-3.5-flash-lite',
            modelVersion: 'gemini-3.5-flash-lite',
            finishReason: 'STOP',
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
            latencyMs: 100,
            attempts: 1,
          };
        }
        return {
          data: {
            executive_summary: 'The 38 procrastination abstracts consistently link emotion regulation and task aversiveness to delay.',
            supported_findings: [
              { statement: 'Task aversiveness is linked to procrastination.', reference_ids: ['R1', 'R2'], confidence: 0.85, caveat: 'Abstract only.' },
            ],
            interpretations: [],
            mechanisms_and_patterns: [],
            agreements: [],
            contradictions: [],
            research_gaps: [],
            story_angles: [],
          },
          model: 'gemini-3.5-flash-lite',
          modelVersion: 'gemini-3.5-flash-lite',
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
          latencyMs: 100,
          attempts: 1,
        };
      }) as any,
    });

    // Verify all appraisal prompts and synthesis prompt received canonical topic "Procrastination"
    expect(capturedPrompts.length).toBe(6); // ceil(38/9)=5 batches + 1 synthesis
    for (const p of capturedPrompts) {
      expect(p.target_topic).toBe('Procrastination');
      expect(p.historical_queue_title_do_not_use_for_relevance).toBe('Why Most Men Are Poor.');
    }

    // All 38 procrastination papers are accurately aligned, NOT flagged off-topic
    expect(brief.topic).toBe('Procrastination');
    expect(brief.canonical_topic).toBe('Procrastination');
    expect(brief.queue_topic_at_analysis).toBe('Why Most Men Are Poor.');
    expect(brief.topic_identity_mismatch).toBe(true);
    expect(brief.topic_identity_warning).toContain('Why Most Men Are Poor.');
    expect(brief.corpus_assessment.total_papers).toBe(38);
    expect(brief.corpus_assessment.relevant_count).toBe(38);
    expect(brief.corpus_assessment.off_topic_count).toBe(0);
    expect(brief.corpus_assessment.status).toBe('aligned');
    expect(brief.validation_status).toBe('validated');

    // Original historical dossier record field is NOT overwritten
    expect(legacyDossier.topic).toBe('Why Most Men Are Poor.');
  });

  it('still strictly flags genuinely unrelated papers as off_topic under canonical Procrastination topic', async () => {
    const dossier = makeDossier(4, [], 'Procrastination');
    const unrelatedPapers = dossier.references.map((r, i) =>
      makePaper(i + 1, dossier.content_id, `Macroeconomic fiscal policy and sovereign debt yields study ${i + 1}.`),
    );

    const brief = await generateAiResearchBrief(dossier, {
      papers: unrelatedPapers,
      env: { GEMINI_API_KEY: 'AIzaMockKey1234567890' },
      generateJsonImpl: (async (req: any) => {
        const promptObj = JSON.parse(req.prompt);
        if (Array.isArray(promptObj.papers)) {
          return {
            data: promptObj.papers.map((p: any) => ({
              reference_id: p.reference_id,
              relevance_score: 5,
              relevance_verdict: 'off_topic',
              relevance_rationale: 'Macroeconomics paper unrelated to procrastination.',
              research_design: 'Econometric analysis',
              population: 'National economies',
              key_findings: [],
              evidence_strength: 'weak',
              limitations: ['Off-topic'],
              mechanisms: [],
              confidence: 0.9,
            })),
            model: 'gemini-3.5-flash-lite',
            modelVersion: 'gemini-3.5-flash-lite',
            finishReason: 'STOP',
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, totalTokenCount: 75 },
            latencyMs: 80,
            attempts: 1,
          };
        }
        return {
          data: {
            executive_summary: 'Corpus is unrelated to Procrastination.',
            supported_findings: [],
            interpretations: [],
            mechanisms_and_patterns: [],
            agreements: [],
            contradictions: [],
            research_gaps: [
              { gap: 'Missing procrastination literature', why_it_matters: 'Papers cover fiscal policy.', severity: 'high', reference_ids: ['R1'] },
            ],
            story_angles: [],
          },
          model: 'gemini-3.5-flash-lite',
          modelVersion: 'gemini-3.5-flash-lite',
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, totalTokenCount: 75 },
          latencyMs: 80,
          attempts: 1,
        };
      }) as any,
    });

    expect(brief.canonical_topic).toBe('Procrastination');
    expect(brief.topic_identity_mismatch).toBe(false);
    expect(brief.corpus_assessment.status).toBe('mismatched');
    expect(brief.corpus_assessment.off_topic_count).toBe(4);
    expect(brief.validation_status).toBe('flagged_weak_corpus');
  });

  it('populates explicit canonical_topic and preserved queue_topic on future dossiers', async () => {
    const queueItem = await store.createQueueTopic('Why Most Men Are Poor.', 'procrastination');
    const dossier = await generateResearchDossier({
      contentId: queueItem.id,
      profileId: 'procrastination',
      actor: { userId: 'editor-1', role: 'EDITOR' },
    });

    expect(dossier.topic).toBe('Procrastination');
    expect(dossier.canonical_topic).toBe('Procrastination');
    expect(dossier.queue_topic).toBe('Why Most Men Are Poor.');
    expect(dossier.topic_profile_id).toBe('procrastination');
    expect(dossier.topic_profile_display_name).toBe('Procrastination');
    expect(dossier.topic_identity_source).toBe('research_profile');
    expect(dossier.topic_mismatch_detected).toBe(true);

    // Queue record itself remains preserved verbatim
    const savedQueueTopic = await store.getNextTopic(queueItem.id);
    expect(savedQueueTopic?.topic).toBe('Why Most Men Are Poor.');
  });
});
