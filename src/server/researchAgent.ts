import { randomUUID } from 'node:crypto';
import {
  resolveCanonicalResearchTopic,
  type DossierActor,
  type DossierReference,
  type ResearchDossier,
  type TopicIdentityResolution,
} from './dossier.js';
import {
  GEMINI_DEFAULT_TEMPERATURE,
  GEMINI_DEFAULT_TIMEOUT_MS,
  GEMINI_NATIVE_DEFAULT_MODEL,
  GeminiClientError,
  type GeminiJsonRequest,
  type GeminiJsonResponse,
  generateGeminiJson,
  resolveGeminiModel,
} from './geminiClient.js';
import { type ResearchPaper, store } from './store.js';

export const RESEARCH_AGENT_VERSION = 'ai-research-agent-v1';
export const DEFAULT_APPRAISAL_BATCH_SIZE = 9;
export const MIN_APPRAISAL_BATCH_SIZE = 5;
export const MAX_APPRAISAL_BATCH_SIZE = 12;
const MAX_ABSTRACT_CHARS_PER_PAPER = 2_400;

export type AiBriefReviewStatus = 'draft' | 'reviewed';
export type AiClaimCategory =
  | 'supported_finding'
  | 'interpretation'
  | 'hypothesis'
  | 'creative_addition';
export type AiValidationStatus = 'validated' | 'validated_with_warnings' | 'flagged_weak_corpus';
export type AiCorpusStatus = 'aligned' | 'mixed' | 'mismatched' | 'insufficient';
export type AiRelevanceVerdict = 'relevant' | 'borderline' | 'off_topic';
export type AiEvidenceStrength = 'moderate_abstract' | 'limited_abstract' | 'title_only' | 'weak';

export interface AiPaperAppraisal {
  reference_id: string;
  paper_id: string;
  title: string;
  evidence_scope: 'abstract_only' | 'title_only';
  relevance_score: number;
  relevance_verdict: AiRelevanceVerdict;
  relevance_rationale: string;
  research_design: string;
  population: string;
  key_findings: string[];
  evidence_strength: AiEvidenceStrength;
  limitations: string[];
  mechanisms: string[];
  confidence: number;
}

export interface AiCategorizedClaim {
  id: string;
  claim_category: 'supported_finding' | 'interpretation';
  statement: string;
  reference_ids: string[];
  confidence: number;
  caveat: string;
  requires_full_text_check: true;
}

export interface AiMechanismPattern {
  id: string;
  name: string;
  description: string;
  claim_category: 'supported_finding' | 'interpretation' | 'hypothesis';
  reference_ids: string[];
  confidence: number;
  caveat: string;
}

export interface AiAgreementItem {
  id: string;
  theme: string;
  summary: string;
  claim_category: 'supported_finding' | 'interpretation';
  reference_ids: string[];
  confidence: number;
  requires_full_text_check: true;
}

export interface AiContradictionItem {
  id: string;
  issue: string;
  summary: string;
  claim_category: 'supported_finding' | 'interpretation';
  reference_ids: string[];
  possible_reason: string;
  requires_full_text_check: true;
}

export interface AiResearchGapItem {
  id: string;
  gap: string;
  why_it_matters: string;
  severity: 'high' | 'medium' | 'low';
  reference_ids: string[];
  requires_full_text_check: true;
}

export interface AiStoryAngle {
  id: string;
  claim_category: 'hypothesis' | 'creative_addition';
  title: string;
  hook: string;
  central_tension: string;
  psychological_mechanisms: string[];
  evidence_caveats: string;
  reference_ids: string[];
  evidence_strength: AiEvidenceStrength;
  requires_human_review: true;
}

export interface AiFlaggedClaim {
  section: string;
  claim_text: string;
  reason: string;
  invalid_reference_ids: string[];
}

export interface AiCorpusQualityAssessment {
  status: AiCorpusStatus;
  total_papers: number;
  relevant_count: number;
  borderline_count: number;
  off_topic_count: number;
  title_only_count: number;
  mismatch_ratio: number;
  warnings: string[];
}

export interface AiValidationSummary {
  total_claims_checked: number;
  valid_cited_claims: number;
  rejected_or_flagged_claims: number;
  invalid_reference_ids_removed: string[];
  corpus_warnings: string[];
}

export interface AiUsageSummary {
  prompt_tokens: number;
  output_tokens: number;
  total_tokens: number;
  call_count: number;
  batch_count: number;
  total_latency_ms: number;
}

export interface AiResearchBrief {
  id: string;
  dossier_id: string;
  content_id: string;
  topic: string;
  canonical_topic?: string;
  topic_profile_id?: string;
  topic_profile_display_name?: string;
  queue_topic_at_analysis?: string;
  topic_identity_source?: 'research_profile' | 'queue_topic';
  topic_identity_mismatch?: boolean;
  topic_identity_warning?: string | null;
  agent_version: string;
  provider: 'google-gemini-native-rest';
  model: string;
  model_version: string | null;
  is_ai_generated: true;
  evidence_scope: 'title_and_abstract_only';
  disclaimer: string;
  generated_at: string;
  created_by: DossierActor | null;
  review_status: AiBriefReviewStatus;
  review_notes: string | null;
  reviewed_by: DossierActor | null;
  reviewed_at: string | null;
  validation_status: AiValidationStatus;
  validation_summary: AiValidationSummary;
  usage: AiUsageSummary;
  corpus_assessment: AiCorpusQualityAssessment;
  executive_summary: string;
  supported_findings: AiCategorizedClaim[];
  interpretations: AiCategorizedClaim[];
  paper_appraisals: AiPaperAppraisal[];
  mechanisms_and_patterns: AiMechanismPattern[];
  synthesis: {
    agreements: AiAgreementItem[];
    contradictions: AiContradictionItem[];
    research_gaps: AiResearchGapItem[];
  };
  story_angles: AiStoryAngle[];
  flagged_claims: AiFlaggedClaim[];
}

export class ResearchAgentError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 502, code = 'RESEARCH_AGENT_ERROR') {
    super(message);
    this.name = 'ResearchAgentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type GenerateJsonFn = <T>(request: GeminiJsonRequest<T>) => Promise<GeminiJsonResponse<T>>;

export interface RunResearchAgentOptions {
  batchSize?: number;
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
  actor?: DossierActor | null;
  env?: NodeJS.ProcessEnv;
  papers?: ResearchPaper[];
  generateJsonImpl?: GenerateJsonFn;
}

const APPRAISAL_BATCH_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['appraisals'],
  properties: {
    appraisals: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'reference_id',
          'relevance_score',
          'relevance_verdict',
          'relevance_rationale',
          'research_design',
          'population',
          'key_findings',
          'evidence_strength',
          'limitations',
          'mechanisms',
          'confidence',
        ],
        properties: {
          reference_id: { type: 'STRING' },
          relevance_score: { type: 'NUMBER' },
          relevance_verdict: { type: 'STRING', enum: ['relevant', 'borderline', 'off_topic'] },
          relevance_rationale: { type: 'STRING' },
          research_design: { type: 'STRING' },
          population: { type: 'STRING' },
          key_findings: { type: 'ARRAY', items: { type: 'STRING' } },
          evidence_strength: {
            type: 'STRING',
            enum: ['moderate_abstract', 'limited_abstract', 'title_only', 'weak'],
          },
          limitations: { type: 'ARRAY', items: { type: 'STRING' } },
          mechanisms: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'NUMBER' },
        },
      },
    },
  },
};

const SYNTHESIS_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: [
    'executive_summary',
    'supported_findings',
    'interpretations',
    'mechanisms_and_patterns',
    'agreements',
    'contradictions',
    'research_gaps',
    'story_angles',
  ],
  properties: {
    executive_summary: { type: 'STRING' },
    supported_findings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['statement', 'reference_ids', 'confidence', 'caveat'],
        properties: {
          statement: { type: 'STRING' },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'NUMBER' },
          caveat: { type: 'STRING' },
        },
      },
    },
    interpretations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['statement', 'reference_ids', 'confidence', 'caveat'],
        properties: {
          statement: { type: 'STRING' },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'NUMBER' },
          caveat: { type: 'STRING' },
        },
      },
    },
    mechanisms_and_patterns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['name', 'description', 'claim_category', 'reference_ids', 'confidence', 'caveat'],
        properties: {
          name: { type: 'STRING' },
          description: { type: 'STRING' },
          claim_category: {
            type: 'STRING',
            enum: ['supported_finding', 'interpretation', 'hypothesis'],
          },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'NUMBER' },
          caveat: { type: 'STRING' },
        },
      },
    },
    agreements: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['theme', 'summary', 'claim_category', 'reference_ids', 'confidence'],
        properties: {
          theme: { type: 'STRING' },
          summary: { type: 'STRING' },
          claim_category: { type: 'STRING', enum: ['supported_finding', 'interpretation'] },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          confidence: { type: 'NUMBER' },
        },
      },
    },
    contradictions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['issue', 'summary', 'claim_category', 'reference_ids', 'possible_reason'],
        properties: {
          issue: { type: 'STRING' },
          summary: { type: 'STRING' },
          claim_category: { type: 'STRING', enum: ['supported_finding', 'interpretation'] },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          possible_reason: { type: 'STRING' },
        },
      },
    },
    research_gaps: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['gap', 'why_it_matters', 'severity', 'reference_ids'],
        properties: {
          gap: { type: 'STRING' },
          why_it_matters: { type: 'STRING' },
          severity: { type: 'STRING', enum: ['high', 'medium', 'low'] },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
        },
      },
    },
    story_angles: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'title',
          'hook',
          'central_tension',
          'psychological_mechanisms',
          'evidence_caveats',
          'claim_category',
          'reference_ids',
          'evidence_strength',
        ],
        properties: {
          title: { type: 'STRING' },
          hook: { type: 'STRING' },
          central_tension: { type: 'STRING' },
          psychological_mechanisms: { type: 'ARRAY', items: { type: 'STRING' } },
          evidence_caveats: { type: 'STRING' },
          claim_category: { type: 'STRING', enum: ['hypothesis', 'creative_addition'] },
          reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
          evidence_strength: {
            type: 'STRING',
            enum: ['moderate_abstract', 'limited_abstract', 'title_only', 'weak'],
          },
        },
      },
    },
  },
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const cleaned = cleanText(item, maxLen);
    if (cleaned) out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeBatchSize(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_APPRAISAL_BATCH_SIZE;
  return Math.max(MIN_APPRAISAL_BATCH_SIZE, Math.min(MAX_APPRAISAL_BATCH_SIZE, Math.round(raw)));
}

export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, Math.floor(chunkSize));
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

function hasOverclaimingFullTextLanguage(text: string): boolean {
  return /\b(full[- ]text (review|analysis|verification|verified)|reviewed the (full|entire) paper|verified the full study)\b/i.test(
    text,
  );
}

function partitionReferenceIds(
  rawIds: unknown,
  allowedRefIds: ReadonlySet<string>,
): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(rawIds)) return { valid, invalid };
  for (const item of rawIds) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (allowedRefIds.has(id)) {
      valid.push(id);
    } else {
      invalid.push(id);
    }
  }
  return { valid, invalid };
}

function parseAppraisalBatchPayload(raw: unknown): Array<Record<string, unknown>> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Expected JSON object with "appraisals" array.');
  }
  const appraisals = (raw as { appraisals?: unknown }).appraisals;
  if (!Array.isArray(appraisals)) {
    throw new Error('Missing "appraisals" array in Gemini response.');
  }
  return appraisals.filter((item): item is Record<string, unknown> =>
    Boolean(item && typeof item === 'object'),
  );
}

function parseSynthesisPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Expected JSON object for cross-study synthesis.');
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.executive_summary !== 'string') {
    throw new Error('Missing "executive_summary" string in synthesis response.');
  }
  return rec;
}

function buildAppraisalPrompt(
  topicIdentity: TopicIdentityResolution,
  batch: Array<{ ref: DossierReference; abstract: string | null }>,
): string {
  const papersPayload = batch.map(({ ref, abstract }) => ({
    reference_id: ref.reference_id,
    title: ref.title,
    authors: ref.authors.slice(0, 6),
    year: ref.publication_year,
    venue: ref.publication_name,
    has_abstract: ref.has_abstract && Boolean(abstract),
    abstract:
      abstract && abstract.trim()
        ? abstract.trim().slice(0, MAX_ABSTRACT_CHARS_PER_PAPER)
        : '[MISSING ABSTRACT — TITLE ONLY; DO NOT INFER METHODS OR FINDINGS]',
  }));

  return JSON.stringify(
    {
      task: 'Appraise each academic source against the authoritative canonical research topic and active research profile using ONLY the provided title and abstract text.',
      target_topic: topicIdentity.canonicalTopic,
      research_profile: {
        id: topicIdentity.profileId,
        display_name: topicIdentity.profileDisplayName,
        primary_terms: topicIdentity.primarySearchTerms,
        related_concepts: topicIdentity.relatedConceptKeys,
      },
      ...(topicIdentity.hasMismatch
        ? {
            historical_queue_title_do_not_use_for_relevance: topicIdentity.queueTopic,
            topic_identity_note:
              'The historical queue title differs from the active research profile. Judge semantic relevance STRICTLY against target_topic and research_profile — NEVER against historical_queue_title_do_not_use_for_relevance.',
          }
        : {}),
      strict_rules: [
        'Use ONLY the exact reference_id values provided in papers[].',
        'Judge semantic relevance strictly against target_topic and research_profile. Do NOT weaken relevance standards: if a paper studies a genuinely unrelated subject with no meaningful link to target_topic/research_profile, mark relevance_verdict as "off_topic" and give a low relevance_score (0-35).',
        'If has_abstract is false, set evidence_strength to "title_only", keep key_findings empty [], set research_design and population to "Not stated (title only)", and keep confidence <= 0.4.',
        'Never invent findings, sample sizes, authors, statistics, or full-text claims.',
        'Distinguish clearly when details are not stated in the abstract.',
      ],
      papers: papersPayload,
    },
    null,
    2,
  );
}

function buildSynthesisPrompt(
  dossier: ResearchDossier,
  topicIdentity: TopicIdentityResolution,
  appraisals: AiPaperAppraisal[],
  corpusAssessment: AiCorpusQualityAssessment,
): string {
  const alignedPapers = appraisals.filter((a) => a.relevance_verdict !== 'off_topic');
  const focusPapers = alignedPapers.length > 0 ? alignedPapers : appraisals.slice(0, 12);
  const compactAppraisals = focusPapers.map((a) => ({
    reference_id: a.reference_id,
    title: a.title,
    evidence_scope: a.evidence_scope,
    relevance_verdict: a.relevance_verdict,
    relevance_score: a.relevance_score,
    research_design: a.research_design,
    population: a.population,
    key_findings: a.key_findings.slice(0, 3),
    evidence_strength: a.evidence_strength,
    limitations: a.limitations.slice(0, 2),
    mechanisms: a.mechanisms.slice(0, 3),
  }));

  return JSON.stringify(
    {
      task: 'Synthesize a cited, honest Research Intelligence Brief from the per-paper appraisals below.',
      target_topic: topicIdentity.canonicalTopic,
      research_profile: {
        id: topicIdentity.profileId,
        display_name: topicIdentity.profileDisplayName,
      },
      deterministic_profile_used: dossier.topic_profile_display_name,
      ...(topicIdentity.hasMismatch
        ? {
            historical_queue_title_do_not_use_for_relevance: topicIdentity.queueTopic,
            topic_identity_note:
              'Synthesize STRICTLY around target_topic and research_profile. Note the stale queue label only if relevant for audit transparency; do NOT claim the corpus is mismatched solely because historical_queue_title_do_not_use_for_relevance differs.',
          }
        : {}),
      corpus_status: {
        status: corpusAssessment.status,
        total_papers: corpusAssessment.total_papers,
        relevant_count: corpusAssessment.relevant_count,
        borderline_count: corpusAssessment.borderline_count,
        off_topic_count: corpusAssessment.off_topic_count,
        title_only_count: corpusAssessment.title_only_count,
        warnings: corpusAssessment.warnings,
      },
      strict_rules: [
        'Cite ONLY exact reference_id strings from allowed_reference_ids. Never invent references, studies, or authors.',
        'Every item in supported_findings, interpretations, mechanisms_and_patterns, agreements, contradictions, and research_gaps MUST include at least one valid reference_id.',
        'Separate supported_findings (directly stated in abstracts) from interpretations (plausible non-causal syntheses) and story_angles (creative hypotheses needing editorial verification).',
        'If corpus_status.status is "mismatched" or "insufficient", explicitly state in executive_summary that the collected corpus does NOT adequately address target_topic and avoid fabricating topic conclusions.',
        'Never claim full-text review or full-paper verification; this analysis covers titles and abstracts only.',
        'For story_angles, include compelling hooks, central tension, psychological mechanisms, concrete evidence caveats, and valid reference_ids. Mark claim_category as "hypothesis" (grounded in cited abstracts) or "creative_addition" (exploratory framing).',
      ],
      allowed_reference_ids: dossier.references.map((r) => r.reference_id),
      appraisals: compactAppraisals,
    },
    null,
    2,
  );
}

export function computeCorpusAssessment(appraisals: AiPaperAppraisal[]): AiCorpusQualityAssessment {
  const total = appraisals.length;
  const relevant_count = appraisals.filter((a) => a.relevance_verdict === 'relevant').length;
  const borderline_count = appraisals.filter((a) => a.relevance_verdict === 'borderline').length;
  const off_topic_count = appraisals.filter((a) => a.relevance_verdict === 'off_topic').length;
  const title_only_count = appraisals.filter((a) => a.evidence_scope === 'title_only').length;
  const withAbstract = total - title_only_count;
  const mismatch_ratio = total > 0 ? Number((off_topic_count / total).toFixed(2)) : 1;

  const warnings: string[] = [];
  let status: AiCorpusStatus = 'aligned';

  if (total === 0 || withAbstract === 0) {
    status = 'insufficient';
    warnings.push(
      total === 0
        ? 'No papers are available in the dossier for AI analysis.'
        : 'All papers in the dossier are missing abstracts (title-only evidence cannot support reliable research conclusions).',
    );
  } else if (mismatch_ratio >= 0.5) {
    status = 'mismatched';
    warnings.push(
      `${off_topic_count} of ${total} papers (${Math.round(mismatch_ratio * 100)}%) appear off-topic relative to the dossier topic. Re-run collection with topic-matched queries before editorial use.`,
    );
  } else if (off_topic_count > 0 || title_only_count / total >= 0.3) {
    status = 'mixed';
    if (off_topic_count > 0) {
      warnings.push(
        `${off_topic_count} of ${total} papers appear off-topic and were excluded from primary synthesis.`,
      );
    }
    if (title_only_count > 0) {
      warnings.push(
        `${title_only_count} of ${total} papers lack abstracts and are downgraded to title-only evidence.`,
      );
    }
  } else if (title_only_count > 0) {
    warnings.push(
      `${title_only_count} of ${total} papers lack abstracts (title-only evidence).`,
    );
  }

  return {
    status,
    total_papers: total,
    relevant_count,
    borderline_count,
    off_topic_count,
    title_only_count,
    mismatch_ratio,
    warnings,
  };
}

export interface ValidationResult {
  supported_findings: AiCategorizedClaim[];
  interpretations: AiCategorizedClaim[];
  mechanisms_and_patterns: AiMechanismPattern[];
  synthesis: {
    agreements: AiAgreementItem[];
    contradictions: AiContradictionItem[];
    research_gaps: AiResearchGapItem[];
  };
  story_angles: AiStoryAngle[];
  flagged_claims: AiFlaggedClaim[];
  validation_summary: AiValidationSummary;
  validation_status: AiValidationStatus;
}

/**
 * Deterministic safety & citation validator.
 * Strips unknown/fabricated reference IDs, rejects uncited research-based claims,
 * flags overclaiming full-text wording, and computes overall validation status.
 */
export function validateAndSanitizeSynthesis(
  rawSynthesis: Record<string, unknown>,
  allowedRefIds: ReadonlySet<string>,
  corpusAssessment: AiCorpusQualityAssessment,
  initialFlaggedClaims: AiFlaggedClaim[] = [],
  initialRemovedIds: string[] = [],
): ValidationResult {
  const flagged: AiFlaggedClaim[] = [...initialFlaggedClaims];
  const invalidRemovedSet = new Set<string>(initialRemovedIds);
  let totalChecked = 0;
  let validCited = 0;

  const trackRemoved = (ids: string[]) => {
    for (const id of ids) invalidRemovedSet.add(id);
  };

  const flagFullTextOverclaim = (section: string, text: string) => {
    if (hasOverclaimingFullTextLanguage(text)) {
      flagged.push({
        section,
        claim_text: text.slice(0, 220),
        reason: 'Overclaimed full-text verification; scope is strictly title and abstract only.',
        invalid_reference_ids: [],
      });
    }
  };

  const checkCitations = (
    section: string,
    claimText: string,
    rawRefIds: unknown,
    requireCitation: boolean,
  ): string[] | null => {
    totalChecked++;
    const { valid, invalid } = partitionReferenceIds(rawRefIds, allowedRefIds);
    if (invalid.length > 0) {
      trackRemoved(invalid);
      flagged.push({
        section,
        claim_text: claimText.slice(0, 220),
        reason:
          valid.length > 0
            ? `Removed ${invalid.length} unrecognized reference ID(s) not present in input dossier.`
            : 'Rejected because all cited reference IDs were unrecognized / fabricated.',
        invalid_reference_ids: invalid,
      });
    }
    if (requireCitation && valid.length === 0) {
      if (invalid.length === 0) {
        flagged.push({
          section,
          claim_text: claimText.slice(0, 220),
          reason: 'Rejected because research-based claim lacked any valid dossier reference ID.',
          invalid_reference_ids: [],
        });
      }
      return null;
    }
    if (valid.length > 0) validCited++;
    return valid;
  };

  const supported_findings: AiCategorizedClaim[] = [];
  if (Array.isArray(rawSynthesis.supported_findings)) {
    rawSynthesis.supported_findings.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const statement = cleanText(rec.statement, 600);
      if (!statement) return;
      const refs = checkCitations('supported_findings', statement, rec.reference_ids, true);
      if (!refs) return;
      flagFullTextOverclaim('supported_findings', statement);
      supported_findings.push({
        id: `ai-finding-${idx + 1}`,
        claim_category: 'supported_finding',
        statement,
        reference_ids: refs,
        confidence: clampNumber(rec.confidence, 0, 1, 0.5),
        caveat:
          cleanText(rec.caveat, 300) ||
          'Derived from title/abstract text only; verify full paper before publishing factual claims.',
        requires_full_text_check: true,
      });
    });
  }

  const interpretations: AiCategorizedClaim[] = [];
  if (Array.isArray(rawSynthesis.interpretations)) {
    rawSynthesis.interpretations.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const statement = cleanText(rec.statement, 600);
      if (!statement) return;
      const refs = checkCitations('interpretations', statement, rec.reference_ids, true);
      if (!refs) return;
      flagFullTextOverclaim('interpretations', statement);
      interpretations.push({
        id: `ai-interp-${idx + 1}`,
        claim_category: 'interpretation',
        statement,
        reference_ids: refs,
        confidence: clampNumber(rec.confidence, 0, 1, 0.45),
        caveat:
          cleanText(rec.caveat, 300) ||
          'Tentative AI interpretation based on abstracts; human review required.',
        requires_full_text_check: true,
      });
    });
  }

  const mechanisms_and_patterns: AiMechanismPattern[] = [];
  if (Array.isArray(rawSynthesis.mechanisms_and_patterns)) {
    rawSynthesis.mechanisms_and_patterns.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const name = cleanText(rec.name, 140);
      const description = cleanText(rec.description, 500);
      if (!name || !description) return;
      const refs = checkCitations(
        'mechanisms_and_patterns',
        `${name}: ${description}`,
        rec.reference_ids,
        true,
      );
      if (!refs) return;
      const rawCat = String(rec.claim_category || 'interpretation');
      const claim_category: AiMechanismPattern['claim_category'] =
        rawCat === 'supported_finding' || rawCat === 'hypothesis' ? rawCat : 'interpretation';
      mechanisms_and_patterns.push({
        id: `ai-mech-${idx + 1}`,
        name,
        description,
        claim_category,
        reference_ids: refs,
        confidence: clampNumber(rec.confidence, 0, 1, 0.5),
        caveat:
          cleanText(rec.caveat, 260) ||
          'Inferred from abstract text only; requires human editorial check.',
      });
    });
  }

  const agreements: AiAgreementItem[] = [];
  if (Array.isArray(rawSynthesis.agreements)) {
    rawSynthesis.agreements.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const theme = cleanText(rec.theme, 160);
      const summary = cleanText(rec.summary, 500);
      if (!theme || !summary) return;
      const refs = checkCitations('agreements', `${theme}: ${summary}`, rec.reference_ids, true);
      if (!refs) return;
      agreements.push({
        id: `ai-agree-${idx + 1}`,
        theme,
        summary,
        claim_category:
          rec.claim_category === 'supported_finding' ? 'supported_finding' : 'interpretation',
        reference_ids: refs,
        confidence: clampNumber(rec.confidence, 0, 1, 0.5),
        requires_full_text_check: true,
      });
    });
  }

  const contradictions: AiContradictionItem[] = [];
  if (Array.isArray(rawSynthesis.contradictions)) {
    rawSynthesis.contradictions.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const issue = cleanText(rec.issue, 160);
      const summary = cleanText(rec.summary, 500);
      if (!issue || !summary) return;
      const refs = checkCitations('contradictions', `${issue}: ${summary}`, rec.reference_ids, true);
      if (!refs) return;
      contradictions.push({
        id: `ai-contra-${idx + 1}`,
        issue,
        summary,
        claim_category:
          rec.claim_category === 'supported_finding' ? 'supported_finding' : 'interpretation',
        reference_ids: refs,
        possible_reason:
          cleanText(rec.possible_reason, 300) ||
          'Differences in study design, sample, or measurement may explain the divergence.',
        requires_full_text_check: true,
      });
    });
  }

  const research_gaps: AiResearchGapItem[] = [];
  if (Array.isArray(rawSynthesis.research_gaps)) {
    rawSynthesis.research_gaps.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const gap = cleanText(rec.gap, 260);
      const why = cleanText(rec.why_it_matters, 400);
      if (!gap || !why) return;
      const refs = checkCitations('research_gaps', `${gap}: ${why}`, rec.reference_ids, true);
      if (!refs) return;
      const severity: AiResearchGapItem['severity'] =
        rec.severity === 'high' || rec.severity === 'low' ? rec.severity : 'medium';
      research_gaps.push({
        id: `ai-gap-${idx + 1}`,
        gap,
        why_it_matters: why,
        severity,
        reference_ids: refs,
        requires_full_text_check: true,
      });
    });
  }

  const story_angles: AiStoryAngle[] = [];
  if (Array.isArray(rawSynthesis.story_angles)) {
    rawSynthesis.story_angles.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const title = cleanText(rec.title, 160);
      const hook = cleanText(rec.hook, 360);
      if (!title || !hook) return;
      const claim_category: AiStoryAngle['claim_category'] =
        rec.claim_category === 'creative_addition' ? 'creative_addition' : 'hypothesis';
      // Research hypotheses require at least one valid citation; creative additions keep only valid citations
      const refs = checkCitations(
        'story_angles',
        `${title}: ${hook}`,
        rec.reference_ids,
        claim_category === 'hypothesis',
      );
      if (!refs) return;
      const rawStrength = String(rec.evidence_strength || 'limited_abstract');
      const evidence_strength: AiEvidenceStrength =
        rawStrength === 'moderate_abstract' ||
        rawStrength === 'title_only' ||
        rawStrength === 'weak'
          ? rawStrength
          : 'limited_abstract';
      story_angles.push({
        id: `ai-angle-${idx + 1}`,
        claim_category,
        title,
        hook,
        central_tension: cleanText(rec.central_tension, 360),
        psychological_mechanisms: cleanStringArray(rec.psychological_mechanisms, 6, 120),
        evidence_caveats:
          cleanText(rec.evidence_caveats, 360) ||
          'Story hypothesis generated from abstracts only; human editorial & factual review required.',
        reference_ids: refs,
        evidence_strength,
        requires_human_review: true,
      });
    });
  }

  const invalidRemoved = Array.from(invalidRemovedSet);
  const validation_summary: AiValidationSummary = {
    total_claims_checked: totalChecked,
    valid_cited_claims: validCited,
    rejected_or_flagged_claims: flagged.length,
    invalid_reference_ids_removed: invalidRemoved,
    corpus_warnings: [...corpusAssessment.warnings],
  };

  let validation_status: AiValidationStatus = 'validated';
  if (corpusAssessment.status === 'mismatched' || corpusAssessment.status === 'insufficient') {
    validation_status = 'flagged_weak_corpus';
  } else if (flagged.length > 0 || corpusAssessment.status === 'mixed') {
    validation_status = 'validated_with_warnings';
  }

  return {
    supported_findings,
    interpretations,
    mechanisms_and_patterns,
    synthesis: {
      agreements,
      contradictions,
      research_gaps,
    },
    story_angles,
    flagged_claims: flagged,
    validation_summary,
    validation_status,
  };
}

/**
 * Runs the AI Research Intelligence Agent over an existing deterministic ResearchDossier.
 * Does NOT mutate any deterministic dossier field.
 */
export async function generateAiResearchBrief(
  dossier: ResearchDossier,
  options: RunResearchAgentOptions = {},
): Promise<AiResearchBrief> {
  const env = options.env ?? process.env;
  const generateJson = options.generateJsonImpl ?? generateGeminiJson;
  const model = resolveGeminiModel(options.model, env) || GEMINI_NATIVE_DEFAULT_MODEL;
  const batchSize = normalizeBatchSize(options.batchSize);
  const temperature =
    typeof options.temperature === 'number'
      ? Math.max(0.1, Math.min(0.2, options.temperature))
      : GEMINI_DEFAULT_TEMPERATURE;
  const timeoutMs = options.timeoutMs ?? GEMINI_DEFAULT_TIMEOUT_MS;

  if (!dossier.references || dossier.references.length === 0) {
    throw new ResearchAgentError(
      'Cannot run AI research analysis on a dossier with zero references.',
      400,
      'EMPTY_DOSSIER',
    );
  }

  const topicIdentity = resolveCanonicalResearchTopic(dossier);
  const topicIdentityWarning = topicIdentity.hasMismatch
    ? `Historical queue label ("${topicIdentity.queueTopic}") differs from the active research profile ("${topicIdentity.canonicalTopic}"). Analysis evaluated relevance strictly against "${topicIdentity.canonicalTopic}" without altering historical queue or dossier records.`
    : null;

  const papers = options.papers ?? (await store.listPapers(dossier.content_id));
  const paperById = new Map<string, ResearchPaper>();
  for (const paper of papers) {
    paperById.set(paper.id, paper);
  }

  const refMap = new Map<string, DossierReference>();
  const allowedRefIds = new Set<string>();
  const appraisalInputs: Array<{ ref: DossierReference; abstract: string | null }> = [];
  for (const ref of dossier.references) {
    refMap.set(ref.reference_id, ref);
    allowedRefIds.add(ref.reference_id);
    const paper = paperById.get(ref.paper_id);
    appraisalInputs.push({
      ref,
      abstract: paper?.abstract?.trim() ? paper.abstract.trim() : null,
    });
  }

  const usage: AiUsageSummary = {
    prompt_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    call_count: 0,
    batch_count: 0,
    total_latency_ms: 0,
  };

  let resolvedModelVersion: string | null = null;
  let resolvedModel = model;

  const recordUsage = (res: GeminiJsonResponse<unknown>) => {
    usage.prompt_tokens += res.usageMetadata.promptTokenCount;
    usage.output_tokens += res.usageMetadata.candidatesTokenCount;
    usage.total_tokens += res.usageMetadata.totalTokenCount;
    usage.call_count += 1;
    usage.total_latency_ms += res.latencyMs;
    if (res.model) resolvedModel = res.model;
    if (res.modelVersion) resolvedModelVersion = res.modelVersion;
  };

  const wrapGeminiError = (err: unknown): never => {
    if (err instanceof ResearchAgentError) throw err;
    if (err instanceof GeminiClientError) {
      throw new ResearchAgentError(err.message, err.statusCode, err.code);
    }
    const msg = err instanceof Error ? err.message : 'Unexpected AI research agent failure.';
    throw new ResearchAgentError(msg, 502, 'RESEARCH_AGENT_ERROR');
  };

  // Stage A: Batched per-paper semantic appraisal (8–10 papers per call)
  const batches = chunkArray(appraisalInputs, batchSize);
  usage.batch_count = batches.length;

  const appraisalByRef = new Map<string, AiPaperAppraisal>();
  const initialFlagged: AiFlaggedClaim[] = [];
  const initialRemovedIds: string[] = [];

  for (const batch of batches) {
    const batchRefIds = new Set(batch.map((item) => item.ref.reference_id));
    let response: GeminiJsonResponse<Array<Record<string, unknown>>>;
    try {
      response = await generateJson({
        model,
        env,
        temperature,
        timeoutMs,
        maxRetries: options.maxRetries,
        systemInstruction:
          'You are a careful academic research appraiser for Behind Our Behaviour. Analyse ONLY titles and abstracts. Never claim full-text verification. Return strict JSON matching the schema.',
        prompt: buildAppraisalPrompt(topicIdentity, batch),
        responseSchema: APPRAISAL_BATCH_SCHEMA,
        validate: parseAppraisalBatchPayload,
      });
    } catch (err) {
      return wrapGeminiError(err);
    }

    recordUsage(response);

    for (const rawItem of response.data) {
      const refId = cleanText(rawItem.reference_id, 40);
      if (!allowedRefIds.has(refId)) {
        if (refId) {
          initialRemovedIds.push(refId);
          initialFlagged.push({
            section: 'paper_appraisals',
            claim_text: `Appraisal returned unknown reference_id "${refId}".`,
            reason: 'Rejected because reference_id is not present in the input dossier.',
            invalid_reference_ids: [refId],
          });
        }
        continue;
      }
      if (!batchRefIds.has(refId)) continue;

      const ref = refMap.get(refId)!;
      const paper = paperById.get(ref.paper_id);
      const hasAbstract = Boolean(ref.has_abstract && paper?.abstract?.trim());
      const rawVerdict = String(rawItem.relevance_verdict || 'borderline');
      const relevance_verdict: AiRelevanceVerdict =
        rawVerdict === 'relevant' || rawVerdict === 'off_topic' ? rawVerdict : 'borderline';
      const rawStrength = String(rawItem.evidence_strength || (hasAbstract ? 'limited_abstract' : 'title_only'));
      let evidence_strength: AiEvidenceStrength =
        rawStrength === 'moderate_abstract' ||
        rawStrength === 'limited_abstract' ||
        rawStrength === 'title_only' ||
        rawStrength === 'weak'
          ? rawStrength
          : hasAbstract
            ? 'limited_abstract'
            : 'title_only';

      let confidence = clampNumber(rawItem.confidence, 0, 1, hasAbstract ? 0.5 : 0.3);
      let key_findings = cleanStringArray(rawItem.key_findings, 5, 320);

      // Strictly enforce title-only epistemic downgrade regardless of model output
      if (!hasAbstract) {
        evidence_strength = 'title_only';
        confidence = Math.min(confidence, 0.4);
        key_findings = [];
      }

      appraisalByRef.set(refId, {
        reference_id: ref.reference_id,
        paper_id: ref.paper_id,
        title: ref.title,
        evidence_scope: hasAbstract ? 'abstract_only' : 'title_only',
        relevance_score: Math.round(clampNumber(rawItem.relevance_score, 0, 100, 50)),
        relevance_verdict,
        relevance_rationale: cleanText(rawItem.relevance_rationale, 320),
        research_design: hasAbstract
          ? cleanText(rawItem.research_design, 160) || 'Not stated in abstract'
          : 'Not stated (title only)',
        population: hasAbstract
          ? cleanText(rawItem.population, 160) || 'Not stated in abstract'
          : 'Not stated (title only)',
        key_findings,
        evidence_strength,
        limitations: cleanStringArray(rawItem.limitations, 4, 240),
        mechanisms: cleanStringArray(rawItem.mechanisms, 4, 140),
        confidence,
      });
    }
  }

  // Ensure every input dossier reference has an appraisal record (flagging any omitted by model)
  const paper_appraisals: AiPaperAppraisal[] = dossier.references.map((ref) => {
    const existing = appraisalByRef.get(ref.reference_id);
    if (existing) return existing;
    const paper = paperById.get(ref.paper_id);
    const hasAbstract = Boolean(ref.has_abstract && paper?.abstract?.trim());
    return {
      reference_id: ref.reference_id,
      paper_id: ref.paper_id,
      title: ref.title,
      evidence_scope: hasAbstract ? 'abstract_only' : 'title_only',
      relevance_score: 0,
      relevance_verdict: 'borderline',
      relevance_rationale: 'Paper was omitted from AI batch response; manual review required.',
      research_design: 'Not appraised',
      population: 'Not appraised',
      key_findings: [],
      evidence_strength: hasAbstract ? 'weak' : 'title_only',
      limitations: ['Not appraised by model in batch response.'],
      mechanisms: [],
      confidence: 0,
    };
  });

  const corpus_assessment = computeCorpusAssessment(paper_appraisals);

  // Stage B: Cross-study synthesis & story brief
  let synthesisResponse: GeminiJsonResponse<Record<string, unknown>>;
  try {
    synthesisResponse = await generateJson({
      model,
      env,
      temperature,
      timeoutMs,
      maxRetries: options.maxRetries,
      systemInstruction:
        'You are the senior research intelligence strategist for Behind Our Behaviour. Synthesize academic abstracts accurately, distinguish facts from interpretations and hypotheses, cite ONLY provided reference_id values, and never fabricate studies or claim full-text verification.',
      prompt: buildSynthesisPrompt(dossier, topicIdentity, paper_appraisals, corpus_assessment),
      responseSchema: SYNTHESIS_SCHEMA,
      validate: parseSynthesisPayload,
    });
  } catch (err) {
    return wrapGeminiError(err);
  }

  recordUsage(synthesisResponse);

  // Stage C: Deterministic citation, scope, and safety validation
  const validated = validateAndSanitizeSynthesis(
    synthesisResponse.data,
    allowedRefIds,
    corpus_assessment,
    initialFlagged,
    initialRemovedIds,
  );

  const executive_summary = cleanText(synthesisResponse.data.executive_summary, 1_400);
  if (hasOverclaimingFullTextLanguage(executive_summary)) {
    validated.flagged_claims.push({
      section: 'executive_summary',
      claim_text: executive_summary.slice(0, 220),
      reason: 'Executive summary referenced full-text review; analysis covers titles and abstracts only.',
      invalid_reference_ids: [],
    });
    validated.validation_summary.rejected_or_flagged_claims = validated.flagged_claims.length;
    if (validated.validation_status === 'validated') {
      validated.validation_status = 'validated_with_warnings';
    }
  }

  return {
    id: `aibrief-${randomUUID().slice(0, 12)}`,
    dossier_id: dossier.id,
    content_id: dossier.content_id,
    topic: topicIdentity.canonicalTopic,
    canonical_topic: topicIdentity.canonicalTopic,
    topic_profile_id: topicIdentity.profileId,
    topic_profile_display_name: topicIdentity.profileDisplayName,
    queue_topic_at_analysis: topicIdentity.queueTopic,
    topic_identity_source: topicIdentity.source,
    topic_identity_mismatch: topicIdentity.hasMismatch,
    topic_identity_warning: topicIdentityWarning,
    agent_version: RESEARCH_AGENT_VERSION,
    provider: 'google-gemini-native-rest',
    model: resolvedModel,
    model_version: resolvedModelVersion,
    is_ai_generated: true,
    evidence_scope: 'title_and_abstract_only',
    disclaimer:
      'AI-synthesized research brief generated strictly from titles and available abstracts. This is NOT a full-text scientific review. All interpretations, mechanisms, contradictions, and story angles remain in draft status until human review.',
    generated_at: new Date().toISOString(),
    created_by: options.actor ?? null,
    review_status: 'draft',
    review_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    validation_status: validated.validation_status,
    validation_summary: validated.validation_summary,
    usage,
    corpus_assessment,
    executive_summary,
    supported_findings: validated.supported_findings,
    interpretations: validated.interpretations,
    paper_appraisals,
    mechanisms_and_patterns: validated.mechanisms_and_patterns,
    synthesis: validated.synthesis,
    story_angles: validated.story_angles,
    flagged_claims: validated.flagged_claims,
  };
}

/**
 * Runs AI analysis on a persisted dossier and stores the resulting brief additively
 * inside research_dossiers.payload while preserving all deterministic dossier fields unchanged.
 */
export async function analyzeDossierWithAi(
  dossierId: string,
  options: RunResearchAgentOptions = {},
): Promise<{ dossier: ResearchDossier; aiResearchBrief: AiResearchBrief }> {
  const existing = await store.getDossier(dossierId);
  if (!existing) {
    throw new ResearchAgentError('Research dossier not found.', 404, 'DOSSIER_NOT_FOUND');
  }

  const aiBrief = await generateAiResearchBrief(existing, options);
  const updated = await store.saveDossierAiBrief(dossierId, aiBrief, options.actor ?? undefined);
  if (!updated) {
    throw new ResearchAgentError('Research dossier not found.', 404, 'DOSSIER_NOT_FOUND');
  }
  return { dossier: updated, aiResearchBrief: aiBrief };
}

/**
 * Updates independent human review status on the AI research brief inside a dossier.
 */
export async function reviewDossierAiBrief(
  dossierId: string,
  input: {
    status: unknown;
    reviewNotes?: unknown;
    actor: DossierActor;
  },
): Promise<ResearchDossier> {
  const existing = await store.getDossier(dossierId);
  if (!existing) {
    throw new ResearchAgentError('Research dossier not found.', 404, 'DOSSIER_NOT_FOUND');
  }
  if (!existing.ai_research_brief) {
    throw new ResearchAgentError(
      'This dossier does not yet have an AI research brief to review.',
      400,
      'AI_BRIEF_NOT_FOUND',
    );
  }
  const rawStatus = typeof input.status === 'string' ? input.status.trim().toLowerCase() : '';
  if (rawStatus !== 'draft' && rawStatus !== 'reviewed') {
    throw new ResearchAgentError(
      'Invalid review status. Expected "draft" or "reviewed".',
      400,
      'INVALID_REVIEW_STATUS',
    );
  }
  const nextStatus: AiBriefReviewStatus = rawStatus;
  const reviewNotes =
    typeof input.reviewNotes === 'string' && input.reviewNotes.trim()
      ? input.reviewNotes.trim().slice(0, 2000)
      : existing.ai_research_brief.review_notes;
  const now = new Date().toISOString();

  const updatedBrief: AiResearchBrief = {
    ...existing.ai_research_brief,
    review_status: nextStatus,
    review_notes: reviewNotes,
    reviewed_by: nextStatus === 'reviewed' ? input.actor : null,
    reviewed_at: nextStatus === 'reviewed' ? now : null,
  };

  const updated = await store.saveDossierAiBrief(dossierId, updatedBrief, input.actor);
  if (!updated) {
    throw new ResearchAgentError('Research dossier not found.', 404, 'DOSSIER_NOT_FOUND');
  }
  return updated;
}
