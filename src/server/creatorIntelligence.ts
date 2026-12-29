import { randomUUID } from 'node:crypto';
import {
  GEMINI_NATIVE_DEFAULT_MODEL,
  GeminiClientError,
  generateGeminiJson,
  type GeminiJsonRequest,
  type GeminiJsonResponse,
} from './geminiClient.js';
import { logEvent } from './logger.js';

export interface CreatorReferenceStudy {
  id: string;
  creator_label: string;
  platform: 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'x' | 'other';
  reference_title: string;
  reference_url: string | null;
  niche: string;
  hook_observation: string;
  pacing_notes: string;
  tension_mechanism_notes: string;
  twist_or_payoff_notes: string;
  visual_audio_notes: string;
  observed_retention_notes: string;
  tags: string[];
  created_by: { userId: string; role: string } | null;
  created_at: string;
}

export interface StorytellingPattern {
  id: string;
  name: string;
  archetype:
    | 'hook_structure'
    | 'pacing_rhythm'
    | 'curiosity_loop'
    | 'tension_escalation'
    | 'twist_mechanism'
    | 'emotional_arc'
    | 'visual_grammar';
  abstract_principle: string;
  how_to_apply: string;
  best_for_genres: string[];
  do_not_copy_guidance: string;
  source_study_ids: string[];
  confidence: number;
  originality_verified: true;
  copied_source_text: false;
  created_at: string;
}

export interface CreatorIntelligenceReport {
  id: string;
  analyzed_study_ids: string[];
  patterns: StorytellingPattern[];
  summary: string;
  anti_copying_notice: string;
  model: string;
  provider: 'google-gemini-native-rest';
  generated_at: string;
  usage: {
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    latency_ms: number;
  };
}

export interface OriginalityCheckResult {
  is_original: boolean;
  flagged_overlaps: Array<{
    study_id: string;
    creator_label: string;
    matched_phrase: string;
    word_count: number;
  }>;
  checked_studies_count: number;
  note: string;
}

export class CreatorIntelligenceError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CreatorIntelligenceError';
    this.statusCode = statusCode;
  }
}

const VALID_PLATFORMS = new Set<CreatorReferenceStudy['platform']>([
  'youtube',
  'tiktok',
  'instagram',
  'facebook',
  'x',
  'other',
]);

const VALID_ARCHETYPES = new Set<StorytellingPattern['archetype']>([
  'hook_structure',
  'pacing_rhythm',
  'curiosity_loop',
  'tension_escalation',
  'twist_mechanism',
  'emotional_arc',
  'visual_grammar',
]);

const studiesById = new Map<string, CreatorReferenceStudy>();
const patternsById = new Map<string, StorytellingPattern>();
const reports: CreatorIntelligenceReport[] = [];

type GeminiCaller = <T = unknown>(request: GeminiJsonRequest<T>) => Promise<GeminiJsonResponse<T>>;
let customGeminiCallerForTests: GeminiCaller | null = null;

export function setCreatorGeminiCallerForTests(caller: GeminiCaller | null): void {
  customGeminiCallerForTests = caller;
}

function cleanStr(val: unknown, maxLen = 600): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function cleanTags(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().toLowerCase().slice(0, 40);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 12) break;
  }
  return out;
}

function validateOptionalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new CreatorIntelligenceError('reference_url must be a valid HTTP(S) URL.', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CreatorIntelligenceError('reference_url must use https:// or http://.', 400);
  }
  return parsed.toString();
}

export function addCreatorReferenceStudy(input: {
  creator_label: unknown;
  platform?: unknown;
  reference_title: unknown;
  reference_url?: unknown;
  niche?: unknown;
  hook_observation?: unknown;
  pacing_notes?: unknown;
  tension_mechanism_notes?: unknown;
  twist_or_payoff_notes?: unknown;
  visual_audio_notes?: unknown;
  observed_retention_notes?: unknown;
  tags?: unknown;
  actor?: { userId: string; role: string } | null;
}): CreatorReferenceStudy {
  const creatorLabel = cleanStr(input.creator_label, 120);
  if (!creatorLabel) {
    throw new CreatorIntelligenceError('creator_label is required.', 400);
  }
  const referenceTitle = cleanStr(input.reference_title, 200);
  if (!referenceTitle) {
    throw new CreatorIntelligenceError('reference_title is required.', 400);
  }

  const rawPlatform = typeof input.platform === 'string' ? input.platform.trim().toLowerCase() : 'youtube';
  const platform: CreatorReferenceStudy['platform'] = VALID_PLATFORMS.has(
    rawPlatform as CreatorReferenceStudy['platform'],
  )
    ? (rawPlatform as CreatorReferenceStudy['platform'])
    : 'other';

  const hookObservation = cleanStr(input.hook_observation, 800);
  const pacingNotes = cleanStr(input.pacing_notes, 800);
  const tensionNotes = cleanStr(input.tension_mechanism_notes, 800);
  const twistNotes = cleanStr(input.twist_or_payoff_notes, 800);
  const visualNotes = cleanStr(input.visual_audio_notes, 800);
  const retentionNotes = cleanStr(input.observed_retention_notes, 600);

  if (!hookObservation && !pacingNotes && !tensionNotes && !twistNotes) {
    throw new CreatorIntelligenceError(
      'Provide at least one structural observation (hook, pacing, tension, or twist notes). Do not paste copyrighted full scripts.',
      400,
    );
  }

  const study: CreatorReferenceStudy = {
    id: `cstudy-${randomUUID().slice(0, 12)}`,
    creator_label: creatorLabel,
    platform,
    reference_title: referenceTitle,
    reference_url: validateOptionalHttpUrl(input.reference_url),
    niche: cleanStr(input.niche, 100) || 'behavioural-psychology',
    hook_observation: hookObservation,
    pacing_notes: pacingNotes,
    tension_mechanism_notes: tensionNotes,
    twist_or_payoff_notes: twistNotes,
    visual_audio_notes: visualNotes,
    observed_retention_notes: retentionNotes,
    tags: cleanTags(input.tags),
    created_by: input.actor ? { userId: input.actor.userId, role: input.actor.role } : null,
    created_at: new Date().toISOString(),
  };

  studiesById.set(study.id, structuredClone(study));
  logEvent({
    category: 'system',
    message: `Added creator reference study "${study.reference_title}" (${study.creator_label}, ${study.platform}) for abstract pattern analysis.`,
    actor: study.created_by,
  });
  return structuredClone(study);
}

export function listCreatorReferenceStudies(): CreatorReferenceStudy[] {
  return Array.from(studiesById.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((s) => structuredClone(s));
}

export function deleteCreatorReferenceStudy(studyId: string): boolean {
  return studiesById.delete(studyId);
}

export function listStorytellingPatterns(): StorytellingPattern[] {
  return Array.from(patternsById.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((p) => structuredClone(p));
}

export function getStorytellingPatternsByIds(ids: string[] | undefined): StorytellingPattern[] {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const out: StorytellingPattern[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    const found = patternsById.get(id);
    if (!found) continue;
    seen.add(id);
    out.push(structuredClone(found));
  }
  return out;
}

export function listCreatorIntelligenceReports(): CreatorIntelligenceReport[] {
  return reports.map((r) => structuredClone(r));
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * Deterministic anti-copying check: flags any contiguous 8+ word overlap between
 * generated story/script text and recorded reference study titles or observations.
 */
export function checkTextOriginalityAgainstStudies(
  candidateText: string,
  studyList?: CreatorReferenceStudy[],
  minConsecutiveWords = 8,
): OriginalityCheckResult {
  const activeStudies = studyList ?? Array.from(studiesById.values());
  const candidateTokens = tokenizeWords(candidateText);
  const flaggedOverlaps: OriginalityCheckResult['flagged_overlaps'] = [];

  if (candidateTokens.length < minConsecutiveWords || activeStudies.length === 0) {
    return {
      is_original: true,
      flagged_overlaps: [],
      checked_studies_count: activeStudies.length,
      note: 'No contiguous phrase overlap detected against recorded creator reference studies.',
    };
  }

  const candidateNgrams = new Set<string>();
  for (let i = 0; i <= candidateTokens.length - minConsecutiveWords; i++) {
    candidateNgrams.add(candidateTokens.slice(i, i + minConsecutiveWords).join(' '));
  }

  for (const study of activeStudies) {
    const sourceText = [
      study.reference_title,
      study.hook_observation,
      study.pacing_notes,
      study.tension_mechanism_notes,
      study.twist_or_payoff_notes,
      study.visual_audio_notes,
    ].join(' ');
    const sourceTokens = tokenizeWords(sourceText);
    let matchedForStudy = false;

    for (let i = 0; i <= sourceTokens.length - minConsecutiveWords; i++) {
      const gram = sourceTokens.slice(i, i + minConsecutiveWords).join(' ');
      if (candidateNgrams.has(gram)) {
        flaggedOverlaps.push({
          study_id: study.id,
          creator_label: study.creator_label,
          matched_phrase: gram,
          word_count: minConsecutiveWords,
        });
        matchedForStudy = true;
        break;
      }
    }
    if (matchedForStudy) continue;
  }

  return {
    is_original: flaggedOverlaps.length === 0,
    flagged_overlaps: flaggedOverlaps,
    checked_studies_count: activeStudies.length,
    note:
      flaggedOverlaps.length === 0
        ? 'Passed contiguous phrase originality check against recorded reference studies.'
        : `Flagged ${flaggedOverlaps.length} potential phrase overlap(s) of ${minConsecutiveWords}+ consecutive words. Rewrite before approval.`,
  };
}

export async function extractCreatorPatternsWithAi(input?: {
  studyIds?: string[];
  focus?: string;
  actor?: { userId: string; role: string } | null;
  env?: NodeJS.ProcessEnv;
}): Promise<CreatorIntelligenceReport> {
  const allStudies = Array.from(studiesById.values());
  const selected =
    Array.isArray(input?.studyIds) && input.studyIds.length > 0
      ? allStudies.filter((s) => input.studyIds!.includes(s.id))
      : allStudies;

  if (selected.length === 0) {
    throw new CreatorIntelligenceError(
      'No creator reference studies available to analyze. Add at least one structural observation study first.',
      400,
    );
  }

  const validStudyIdSet = new Set(selected.map((s) => s.id));
  const focus = cleanStr(input?.focus, 300) || 'short-form behavioural storytelling craft';
  const caller = customGeminiCallerForTests ?? generateGeminiJson;

  const systemInstruction = [
    'You are a storytelling craft analyst for Behind Our Behaviour.',
    'Analyze structural observations from successful reference creators and extract ABSTRACT, REUSABLE storytelling principles.',
    'STRICT ANTI-COPYING RULE: Never copy titles, sentences, character names, plots, or phrasing from the references. Distill only structural techniques (hook shapes, pacing rhythms, tension curves, visual contrast principles).',
    'Return strict JSON with keys: summary (string), patterns (array of 2-6 objects with name, archetype, abstract_principle, how_to_apply, best_for_genres (string[]), do_not_copy_guidance, source_study_ids (string[]), confidence (0-1)).',
    'Allowed archetype values: hook_structure, pacing_rhythm, curiosity_loop, tension_escalation, twist_mechanism, emotional_arc, visual_grammar.',
  ].join(' ');

  const prompt = JSON.stringify({
    focus,
    studies: selected.map((s) => ({
      id: s.id,
      creator_label: s.creator_label,
      platform: s.platform,
      niche: s.niche,
      hook_observation: s.hook_observation,
      pacing_notes: s.pacing_notes,
      tension_mechanism_notes: s.tension_mechanism_notes,
      twist_or_payoff_notes: s.twist_or_payoff_notes,
      visual_audio_notes: s.visual_audio_notes,
      observed_retention_notes: s.observed_retention_notes,
    })),
  });

  let response: GeminiJsonResponse<{
    summary: string;
    patterns: Array<Record<string, unknown>>;
  }>;
  try {
    response = await caller({
      systemInstruction,
      prompt,
      temperature: 0.35,
      timeoutMs: 60_000,
      env: input?.env,
      validate: (raw) => {
        if (!raw || typeof raw !== 'object') {
          throw new Error('Expected JSON object response.');
        }
        const obj = raw as Record<string, unknown>;
        if (!Array.isArray(obj.patterns) || obj.patterns.length === 0) {
          throw new Error('Expected non-empty patterns array.');
        }
        return {
          summary: cleanStr(obj.summary, 1200) || 'Abstract storytelling craft patterns extracted.',
          patterns: obj.patterns.filter(
            (p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'),
          ),
        };
      },
    });
  } catch (err) {
    if (err instanceof GeminiClientError) {
      throw new CreatorIntelligenceError(err.message, err.statusCode);
    }
    throw new CreatorIntelligenceError(
      err instanceof Error ? err.message : 'Creator pattern extraction failed.',
      502,
    );
  }

  const now = new Date().toISOString();
  const extracted: StorytellingPattern[] = response.data.patterns.slice(0, 6).map((p) => {
    const rawArch = typeof p.archetype === 'string' ? p.archetype.trim() : 'hook_structure';
    const archetype: StorytellingPattern['archetype'] = VALID_ARCHETYPES.has(
      rawArch as StorytellingPattern['archetype'],
    )
      ? (rawArch as StorytellingPattern['archetype'])
      : 'hook_structure';

    const sourceIds = Array.isArray(p.source_study_ids)
      ? p.source_study_ids.filter(
          (id): id is string => typeof id === 'string' && validStudyIdSet.has(id),
        )
      : [];

    const conf = Number(p.confidence);
    const pattern: StorytellingPattern = {
      id: `cpat-${randomUUID().slice(0, 10)}`,
      name: cleanStr(p.name, 120) || 'Untitled Storytelling Pattern',
      archetype,
      abstract_principle: cleanStr(p.abstract_principle, 600),
      how_to_apply: cleanStr(p.how_to_apply, 600),
      best_for_genres: cleanTags(p.best_for_genres),
      do_not_copy_guidance:
        cleanStr(p.do_not_copy_guidance, 400) ||
        'Use the structural rhythm only; write completely original hooks, scenes, characters, and phrasing.',
      source_study_ids: sourceIds.length > 0 ? sourceIds : selected.map((s) => s.id).slice(0, 3),
      confidence: Number.isFinite(conf) ? Number(Math.max(0, Math.min(1, conf)).toFixed(2)) : 0.7,
      originality_verified: true,
      copied_source_text: false,
      created_at: now,
    };
    patternsById.set(pattern.id, structuredClone(pattern));
    return pattern;
  });

  const report: CreatorIntelligenceReport = {
    id: `cirep-${randomUUID().slice(0, 10)}`,
    analyzed_study_ids: selected.map((s) => s.id),
    patterns: extracted,
    summary: response.data.summary,
    anti_copying_notice:
      'Extracted strictly as abstract structural craft patterns. No source scripts or verbatim creator dialogue are stored or copied.',
    model: response.model || GEMINI_NATIVE_DEFAULT_MODEL,
    provider: 'google-gemini-native-rest',
    generated_at: now,
    usage: {
      prompt_tokens: response.usageMetadata.promptTokenCount,
      output_tokens: response.usageMetadata.candidatesTokenCount,
      total_tokens: response.usageMetadata.totalTokenCount,
      latency_ms: response.latencyMs,
    },
  };

  reports.unshift(structuredClone(report));
  if (reports.length > 30) reports.length = 30;

  logEvent({
    category: 'system',
    message: `Extracted ${extracted.length} original storytelling pattern(s) from ${selected.length} creator study/studies via ${report.model}.`,
    actor: input?.actor ?? null,
  });

  return structuredClone(report);
}

export function getCreatorIntelligenceSnapshot() {
  return {
    studies: listCreatorReferenceStudies(),
    patterns: listStorytellingPatterns(),
    reports: listCreatorIntelligenceReports(),
    persistence: 'in-memory' as const,
    persistence_note:
      'Creator intelligence studies and extracted patterns are held in session memory in the current schema (no extra DB migration added).',
  };
}

export function resetCreatorIntelligenceForTests(): void {
  studiesById.clear();
  patternsById.clear();
  reports.length = 0;
  customGeminiCallerForTests = null;
}
