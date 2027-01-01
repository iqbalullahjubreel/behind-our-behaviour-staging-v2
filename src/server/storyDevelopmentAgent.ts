import { randomUUID } from 'node:crypto';
import {
  checkTextOriginalityAgainstStudies,
  getStorytellingPatternsByIds,
  type OriginalityCheckResult,
} from './creatorIntelligence.js';
import {
  GEMINI_NATIVE_DEFAULT_MODEL,
  GeminiClientError,
  generateGeminiJson,
  type GeminiJsonRequest,
  type GeminiJsonResponse,
} from './geminiClient.js';
import { logEvent } from './logger.js';
import {
  buildContinuityReport,
  evaluateStoryClaim,
  getStoryProject,
  recordContentRevisionAndInvalidateApproval,
  refreshStoryDerivedFields,
  type StoryActor,
  type StoryClaimCategory,
  type StoryProject,
} from './stories.js';
import { store } from './store.js';

export type StoryDevSection = 'brief' | 'bible' | 'characters' | 'episodes' | 'scene_outline' | 'claims';
export type AiDraftReviewStatus = 'draft' | 'reviewed';

export interface DevelopedSceneBeat {
  beat_number: number;
  title: string;
  duration_seconds: number;
  location: string;
  mood: string;
  emotional_beat: string;
  curiosity_loop: string;
  visual_direction: string;
  narration_direction: string;
  summary: string;
  claim_category: StoryClaimCategory;
  source_reference_ids: string[];
}

export interface DevelopedCharacterDraft {
  temp_key: string;
  name: string;
  description: string;
  visual_appearance: string;
  personality_traits: string[];
  motivations: string[];
  goals: string[];
  history: string;
  continuity_constraints: string[];
  is_fictionalized: boolean;
  relationship_notes: string[];
}

export interface DevelopedEpisodeDraft {
  episode_number: number;
  title: string;
  summary: string;
  unresolved_plot_points: string[];
}

export interface ProposedClaimDraft {
  id: string;
  claim_text: string;
  claim_category: StoryClaimCategory;
  reference_ids: string[];
  rationale: string;
}

export interface AiStoryDevelopmentDraft {
  id: string;
  story_id: string;
  review_status: AiDraftReviewStatus;
  review_notes: string | null;
  reviewed_by: StoryActor | null;
  reviewed_at: string | null;
  is_ai_generated: true;
  provider: 'google-gemini-native-rest';
  model: string;
  evidence_scope: 'title_and_abstract_only' | 'general_creative';
  tone: string;
  pacing: 'slow-burn' | 'balanced' | 'fast-hook';
  style: string;
  creator_direction: string;
  creator_pattern_ids_used: string[];
  brief: {
    premise: string;
    audience_promise: string;
    opening_hook: string;
    central_conflict: string;
    stakes: string;
    escalation: string;
    major_revelations_or_twists: string;
    ending_and_payoff: string;
    unresolved_questions_or_cliffhangers: string;
  };
  story_bible: {
    world_description: string;
    setting: string;
    rules_and_constraints: string[];
    themes: string[];
    continuity_notes: string[];
  };
  characters: DevelopedCharacterDraft[];
  episodes: DevelopedEpisodeDraft[];
  scene_outline: DevelopedSceneBeat[];
  proposed_claims: ProposedClaimDraft[];
  flagged_items: Array<{ section: string; text: string; reason: string }>;
  warnings: string[];
  originality_check: OriginalityCheckResult;
  applied_sections: StoryDevSection[];
  refinement_history: Array<{
    id: string;
    section: StoryDevSection;
    instructions: string;
    timestamp: string;
    actor: StoryActor | null;
  }>;
  usage: {
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    latency_ms: number;
  };
  generated_at: string;
  updated_at: string;
}

export class StoryDevelopmentError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'StoryDevelopmentError';
    this.statusCode = statusCode;
  }
}

const VALID_CLAIM_CATS = new Set<StoryClaimCategory>([
  'documented_fact',
  'interpretation',
  'hypothesis',
  'creative_addition',
]);

const VALID_SECTIONS = new Set<StoryDevSection>([
  'brief',
  'bible',
  'characters',
  'episodes',
  'scene_outline',
  'claims',
]);

export const MAX_REFINEMENT_INSTRUCTION_LENGTH = 6_000;

const CLAIM_CATEGORY_ENUM = ['documented_fact', 'interpretation', 'hypothesis', 'creative_addition'];

const BRIEF_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: [
    'premise',
    'audience_promise',
    'opening_hook',
    'central_conflict',
    'stakes',
    'escalation',
    'major_revelations_or_twists',
    'ending_and_payoff',
    'unresolved_questions_or_cliffhangers',
  ],
  properties: {
    premise: { type: 'STRING' },
    audience_promise: { type: 'STRING' },
    opening_hook: { type: 'STRING' },
    central_conflict: { type: 'STRING' },
    stakes: { type: 'STRING' },
    escalation: { type: 'STRING' },
    major_revelations_or_twists: { type: 'STRING' },
    ending_and_payoff: { type: 'STRING' },
    unresolved_questions_or_cliffhangers: { type: 'STRING' },
  },
};

const STORY_BIBLE_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['world_description', 'setting', 'rules_and_constraints', 'themes', 'continuity_notes'],
  properties: {
    world_description: { type: 'STRING' },
    setting: { type: 'STRING' },
    rules_and_constraints: { type: 'ARRAY', items: { type: 'STRING' } },
    themes: { type: 'ARRAY', items: { type: 'STRING' } },
    continuity_notes: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

const CHARACTER_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: [
    'name',
    'description',
    'visual_appearance',
    'personality_traits',
    'motivations',
    'goals',
    'history',
    'continuity_constraints',
    'relationship_notes',
  ],
  properties: {
    temp_key: { type: 'STRING' },
    name: { type: 'STRING' },
    description: { type: 'STRING' },
    visual_appearance: { type: 'STRING' },
    personality_traits: { type: 'ARRAY', items: { type: 'STRING' } },
    motivations: { type: 'ARRAY', items: { type: 'STRING' } },
    goals: { type: 'ARRAY', items: { type: 'STRING' } },
    history: { type: 'STRING' },
    continuity_constraints: { type: 'ARRAY', items: { type: 'STRING' } },
    is_fictionalized: { type: 'BOOLEAN' },
    relationship_notes: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

const EPISODE_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['episode_number', 'title', 'summary', 'unresolved_plot_points'],
  properties: {
    episode_number: { type: 'INTEGER' },
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
    unresolved_plot_points: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

const SCENE_BEAT_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: [
    'title',
    'duration_seconds',
    'location',
    'mood',
    'emotional_beat',
    'curiosity_loop',
    'visual_direction',
    'narration_direction',
    'summary',
    'claim_category',
    'source_reference_ids',
  ],
  properties: {
    title: { type: 'STRING' },
    duration_seconds: { type: 'INTEGER' },
    location: { type: 'STRING' },
    mood: { type: 'STRING' },
    emotional_beat: { type: 'STRING' },
    curiosity_loop: { type: 'STRING' },
    visual_direction: { type: 'STRING' },
    narration_direction: { type: 'STRING' },
    summary: { type: 'STRING' },
    claim_category: { type: 'STRING', enum: CLAIM_CATEGORY_ENUM },
    source_reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
  },
};

const PROPOSED_CLAIM_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['claim_text', 'claim_category', 'reference_ids', 'rationale'],
  properties: {
    id: { type: 'STRING' },
    claim_text: { type: 'STRING' },
    claim_category: { type: 'STRING', enum: CLAIM_CATEGORY_ENUM },
    reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
    rationale: { type: 'STRING' },
  },
};

export const FULL_DEVELOPMENT_DRAFT_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['brief', 'story_bible', 'characters', 'episodes', 'scene_outline', 'proposed_claims'],
  properties: {
    brief: BRIEF_SCHEMA,
    story_bible: STORY_BIBLE_SCHEMA,
    characters: { type: 'ARRAY', items: CHARACTER_ITEM_SCHEMA },
    episodes: { type: 'ARRAY', items: EPISODE_ITEM_SCHEMA },
    scene_outline: { type: 'ARRAY', items: SCENE_BEAT_ITEM_SCHEMA },
    proposed_claims: { type: 'ARRAY', items: PROPOSED_CLAIM_ITEM_SCHEMA },
  },
};

export const SECTION_REFINEMENT_SCHEMAS: Record<StoryDevSection, Record<string, unknown>> = {
  brief: {
    type: 'OBJECT',
    required: ['brief'],
    properties: { brief: BRIEF_SCHEMA },
  },
  bible: {
    type: 'OBJECT',
    required: ['story_bible'],
    properties: { story_bible: STORY_BIBLE_SCHEMA },
  },
  characters: {
    type: 'OBJECT',
    required: ['characters'],
    properties: { characters: { type: 'ARRAY', items: CHARACTER_ITEM_SCHEMA } },
  },
  episodes: {
    type: 'OBJECT',
    required: ['episodes'],
    properties: { episodes: { type: 'ARRAY', items: EPISODE_ITEM_SCHEMA } },
  },
  scene_outline: {
    type: 'OBJECT',
    required: ['scene_outline'],
    properties: { scene_outline: { type: 'ARRAY', items: SCENE_BEAT_ITEM_SCHEMA } },
  },
  claims: {
    type: 'OBJECT',
    required: ['proposed_claims'],
    properties: { proposed_claims: { type: 'ARRAY', items: PROPOSED_CLAIM_ITEM_SCHEMA } },
  },
};

const SECTION_TOP_LEVEL_KEY: Record<StoryDevSection, string> = {
  brief: 'brief',
  bible: 'story_bible',
  characters: 'characters',
  episodes: 'episodes',
  scene_outline: 'scene_outline',
  claims: 'proposed_claims',
};

const SECTION_MAX_OUTPUT_TOKENS: Record<StoryDevSection, number> = {
  brief: 2048,
  bible: 2048,
  episodes: 2048,
  characters: 3072,
  scene_outline: 4096,
  claims: 4096,
};

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isStringArray(val: unknown): boolean {
  return Array.isArray(val) && val.every((item) => typeof item === 'string');
}

function validateRefinedSectionResponse(
  section: StoryDevSection,
  raw: unknown,
): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Expected a JSON object from Gemini refinement.');
  }
  const key = SECTION_TOP_LEVEL_KEY[section];
  const value = raw[key];

  if (section === 'bible') {
    if (!isPlainObject(value)) {
      throw new Error('Refinement response is missing required "story_bible" object.');
    }
    if (typeof value.world_description !== 'string' || !value.world_description.trim()) {
      throw new Error('Refined "story_bible.world_description" must be a non-empty string.');
    }
    if (value.setting !== undefined && typeof value.setting !== 'string') {
      throw new Error('Refined "story_bible.setting" must be a string.');
    }
    for (const arrKey of ['rules_and_constraints', 'themes', 'continuity_notes'] as const) {
      if (value[arrKey] !== undefined && !isStringArray(value[arrKey])) {
        throw new Error(`Refined "story_bible.${arrKey}" must be an array of strings.`);
      }
    }
    return raw;
  }

  if (section === 'brief') {
    if (!isPlainObject(value)) {
      throw new Error('Refinement response is missing required "brief" object.');
    }
    if (typeof value.premise !== 'string' || !value.premise.trim()) {
      throw new Error('Refined "brief.premise" must be a non-empty string.');
    }
    if (typeof value.opening_hook !== 'string' || !value.opening_hook.trim()) {
      throw new Error('Refined "brief.opening_hook" must be a non-empty string.');
    }
    return raw;
  }

  if (!Array.isArray(value)) {
    throw new Error(`Refinement response is missing required "${key}" array.`);
  }
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainObject(item)) {
      throw new Error(`Refined "${key}[${i}]" must be an object.`);
    }
    if (section === 'characters' && (typeof item.name !== 'string' || !item.name.trim())) {
      throw new Error(`Refined "characters[${i}].name" must be a non-empty string.`);
    }
    if (section === 'episodes' && (typeof item.title !== 'string' || !item.title.trim())) {
      throw new Error(`Refined "episodes[${i}].title" must be a non-empty string.`);
    }
    if (section === 'scene_outline' && (typeof item.title !== 'string' || !item.title.trim())) {
      throw new Error(`Refined "scene_outline[${i}].title" must be a non-empty string.`);
    }
    if (section === 'claims' && (typeof item.claim_text !== 'string' || !item.claim_text.trim())) {
      throw new Error(`Refined "proposed_claims[${i}].claim_text" must be a non-empty string.`);
    }
  }
  return raw;
}

type GeminiCaller = <T = unknown>(request: GeminiJsonRequest<T>) => Promise<GeminiJsonResponse<T>>;
let customStoryDevGeminiCallerForTests: GeminiCaller | null = null;

export function setStoryDevGeminiCallerForTests(caller: GeminiCaller | null): void {
  customStoryDevGeminiCallerForTests = caller;
}

function cleanStr(val: unknown, maxLen = 800): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function cleanStrArr(val: unknown, maxItems = 12, maxLen = 240): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, maxLen);
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function getValidReferenceSet(story: StoryProject): Set<string> {
  const set = new Set<string>();
  for (const d of story.research_integration.linked_dossiers) {
    for (const rid of d.available_reference_ids) {
      if (rid) set.add(rid);
    }
  }
  return set;
}

function filterValidRefs(rawRefs: unknown, validSet: Set<string>): {
  valid: string[];
  removed: string[];
} {
  const valid: string[] = [];
  const removed: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(rawRefs)) return { valid, removed };
  for (const item of rawRefs) {
    if (typeof item !== 'string') continue;
    const rid = item.trim().slice(0, 40);
    if (!rid || seen.has(rid)) continue;
    seen.add(rid);
    if (validSet.has(rid)) valid.push(rid);
    else removed.push(rid);
  }
  return { valid, removed };
}

function buildStoryPromptPayload(
  story: StoryProject,
  options: {
    tone: string;
    pacing: 'slow-burn' | 'balanced' | 'fast-hook';
    style: string;
    creatorDirection: string;
    patternIds: string[];
  },
) {
  const patterns = getStorytellingPatternsByIds(options.patternIds);
  const validRefs = Array.from(getValidReferenceSet(story));
  const handoff = story.research_integration.source_research_handoff ?? null;

  return {
    story: {
      id: story.id,
      title: story.title,
      genre: story.genre,
      classification: story.classification,
      structure_type: story.structure_type,
      target_duration_seconds: story.target_duration_seconds,
      intended_audience: story.intended_audience,
      intended_platform: story.intended_platform,
      existing_brief: story.brief,
      existing_bible: story.story_bible,
      existing_characters: story.characters.map((c) => ({
        name: c.name,
        description: c.description,
        motivations: c.motivations,
        visual_appearance: c.visual_appearance ?? '',
        is_fictionalized: c.is_fictionalized,
      })),
    },
    research_context: handoff
      ? {
          canonical_topic: handoff.canonical_topic,
          evidence_scope: handoff.evidence_scope,
          ai_brief_review_status: handoff.ai_brief_review_status,
          psychological_mechanisms: handoff.psychological_mechanisms,
          evidence_caveats: handoff.evidence_caveats,
          valid_reference_ids: validRefs,
          existing_claims: story.research_integration.factual_claims.map((c) => ({
            claim_category: c.claim_category,
            claim_text: c.claim_text,
            reference_ids: c.reference_ids,
          })),
        }
      : {
          valid_reference_ids: validRefs,
          documented_inspiration: story.research_integration.documented_inspiration,
        },
    creative_controls: {
      tone: options.tone,
      pacing: options.pacing,
      style: options.style,
      creator_direction: options.creatorDirection,
    },
    abstract_storytelling_patterns: patterns.map((p) => ({
      name: p.name,
      archetype: p.archetype,
      abstract_principle: p.abstract_principle,
      how_to_apply: p.how_to_apply,
      do_not_copy_guidance: p.do_not_copy_guidance,
    })),
  };
}

function sanitizeDraftSections(
  raw: Record<string, unknown>,
  story: StoryProject,
  meta: {
    id: string;
    tone: string;
    pacing: 'slow-burn' | 'balanced' | 'fast-hook';
    style: string;
    creatorDirection: string;
    patternIds: string[];
    model: string;
    usage: AiStoryDevelopmentDraft['usage'];
    now: string;
  },
): AiStoryDevelopmentDraft {
  const validRefSet = getValidReferenceSet(story);
  const flaggedItems: AiStoryDevelopmentDraft['flagged_items'] = [];
  const warnings: string[] = [];
  const isDocumentedReal = story.classification === 'documented_real';
  const hasResearch = story.research_integration.linked_dossiers.length > 0;
  const handoff = story.research_integration.source_research_handoff;

  if (hasResearch) {
    warnings.push(
      'Evidence scope is title_and_abstract_only. All research references link to abstracts, not full-text verification.',
    );
  }
  if (handoff?.ai_brief_review_status === 'draft') {
    warnings.push(
      'Source AI Research Brief is still in DRAFT (unreviewed) status. Human review of every factual claim is mandatory.',
    );
  }

  const rawBrief = (raw.brief && typeof raw.brief === 'object' ? raw.brief : {}) as Record<string, unknown>;
  const brief = {
    premise: cleanStr(rawBrief.premise, 1500) || story.brief.premise,
    audience_promise: cleanStr(rawBrief.audience_promise, 800),
    opening_hook: cleanStr(rawBrief.opening_hook, 600) || story.brief.opening_hook,
    central_conflict: cleanStr(rawBrief.central_conflict, 1000) || story.brief.central_conflict,
    stakes: cleanStr(rawBrief.stakes, 1000),
    escalation: cleanStr(rawBrief.escalation, 1200),
    major_revelations_or_twists: isDocumentedReal
      ? ''
      : cleanStr(rawBrief.major_revelations_or_twists, 1200),
    ending_and_payoff: cleanStr(rawBrief.ending_and_payoff, 1000),
    unresolved_questions_or_cliffhangers: cleanStr(rawBrief.unresolved_questions_or_cliffhangers, 1000),
  };

  if (isDocumentedReal && cleanStr(rawBrief.major_revelations_or_twists, 200)) {
    flaggedItems.push({
      section: 'brief',
      text: cleanStr(rawBrief.major_revelations_or_twists, 240),
      reason: 'Dramatized plot twists are blocked on documented_real stories.',
    });
  }

  const rawBible = (raw.story_bible && typeof raw.story_bible === 'object'
    ? raw.story_bible
    : {}) as Record<string, unknown>;
  const storyBible = {
    world_description: cleanStr(rawBible.world_description, 1500),
    setting: cleanStr(rawBible.setting, 600),
    rules_and_constraints: cleanStrArr(rawBible.rules_and_constraints, 12, 300),
    themes: cleanStrArr(rawBible.themes, 10, 120),
    continuity_notes: cleanStrArr(rawBible.continuity_notes, 12, 350),
  };

  const characters: DevelopedCharacterDraft[] = [];
  if (isDocumentedReal) {
    if (Array.isArray(raw.characters) && raw.characters.length > 0) {
      flaggedItems.push({
        section: 'characters',
        text: `${raw.characters.length} generated character(s)`,
        reason: 'Invented fictional characters are disallowed for documented_real stories.',
      });
    }
  } else if (Array.isArray(raw.characters)) {
    for (const item of raw.characters.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const name = cleanStr(c.name, 100);
      if (!name) continue;
      characters.push({
        temp_key: cleanStr(c.temp_key, 40) || `char-${characters.length + 1}`,
        name,
        description: cleanStr(c.description, 500),
        visual_appearance: cleanStr(c.visual_appearance, 400),
        personality_traits: cleanStrArr(c.personality_traits, 8, 60),
        motivations: cleanStrArr(c.motivations, 6, 160),
        goals: cleanStrArr(c.goals, 6, 160),
        history: cleanStr(c.history, 600),
        continuity_constraints: cleanStrArr(c.continuity_constraints, 6, 180),
        is_fictionalized: true,
        relationship_notes: cleanStrArr(c.relationship_notes, 6, 200),
      });
    }
  }

  const episodes: DevelopedEpisodeDraft[] = [];
  if (story.structure_type === 'series' && Array.isArray(raw.episodes)) {
    raw.episodes.slice(0, 6).forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const e = item as Record<string, unknown>;
      const title = cleanStr(e.title, 160);
      if (!title) return;
      episodes.push({
        episode_number: Math.max(1, Math.round(Number(e.episode_number) || idx + 1)),
        title,
        summary: cleanStr(e.summary, 600),
        unresolved_plot_points: cleanStrArr(e.unresolved_plot_points, 6, 180),
      });
    });
  }

  const sceneOutline: DevelopedSceneBeat[] = [];
  if (Array.isArray(raw.scene_outline)) {
    raw.scene_outline.slice(0, 8).forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const s = item as Record<string, unknown>;
      const rawCat = typeof s.claim_category === 'string' ? s.claim_category.trim() : 'creative_addition';
      let claimCategory: StoryClaimCategory = VALID_CLAIM_CATS.has(rawCat as StoryClaimCategory)
        ? (rawCat as StoryClaimCategory)
        : 'creative_addition';
      const { valid, removed } = filterValidRefs(s.source_reference_ids, validRefSet);
      if (removed.length > 0) {
        flaggedItems.push({
          section: 'scene_outline',
          text: `Beat ${idx + 1}: removed invalid reference IDs (${removed.join(', ')})`,
          reason: 'AI output cited reference ID(s) not present in linked research dossiers.',
        });
      }
      if (claimCategory === 'documented_fact' && valid.length === 0) {
        claimCategory = 'hypothesis';
        flaggedItems.push({
          section: 'scene_outline',
          text: `Beat ${idx + 1}: "${cleanStr(s.title, 80)}"`,
          reason: 'Downgraded from documented_fact to hypothesis because no valid dossier reference ID was cited.',
        });
      }
      if (isDocumentedReal && claimCategory === 'creative_addition') {
        flaggedItems.push({
          section: 'scene_outline',
          text: `Beat ${idx + 1}: "${cleanStr(s.title, 80)}"`,
          reason: 'creative_addition beats require reclassification or removal on documented_real stories.',
        });
      }
      sceneOutline.push({
        beat_number: idx + 1,
        title: cleanStr(s.title, 120) || `Beat ${idx + 1}`,
        duration_seconds: Math.max(3, Math.min(60, Math.round(Number(s.duration_seconds) || 10))),
        location: cleanStr(s.location, 140) || storyBible.setting || 'interior setting',
        mood: cleanStr(s.mood, 60) || meta.tone,
        emotional_beat: cleanStr(s.emotional_beat, 140) || 'Curiosity & tension',
        curiosity_loop: cleanStr(s.curiosity_loop, 220),
        visual_direction: cleanStr(s.visual_direction, 320),
        narration_direction: cleanStr(s.narration_direction, 220),
        summary: cleanStr(s.summary, 420),
        claim_category: claimCategory,
        source_reference_ids: valid,
      });
    });
  }

  const proposedClaims: ProposedClaimDraft[] = [];
  if (Array.isArray(raw.proposed_claims)) {
    for (const item of raw.proposed_claims.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const cl = item as Record<string, unknown>;
      const claimText = cleanStr(cl.claim_text, 600);
      if (!claimText) continue;
      const rawCat = typeof cl.claim_category === 'string' ? cl.claim_category.trim() : 'hypothesis';
      const cat: StoryClaimCategory = VALID_CLAIM_CATS.has(rawCat as StoryClaimCategory)
        ? (rawCat as StoryClaimCategory)
        : 'hypothesis';
      const { valid, removed } = filterValidRefs(cl.reference_ids, validRefSet);
      if (removed.length > 0) {
        flaggedItems.push({
          section: 'claims',
          text: claimText,
          reason: `Stripped non-existent reference ID(s): ${removed.join(', ')}.`,
        });
      }
      if (cat === 'documented_fact' && valid.length === 0) {
        flaggedItems.push({
          section: 'claims',
          text: claimText,
          reason: 'Rejected documented_fact proposal because it had no valid linked dossier reference ID.',
        });
        continue;
      }
      proposedClaims.push({
        id: `pclaim-${randomUUID().slice(0, 8)}`,
        claim_text: claimText,
        claim_category: cat,
        reference_ids: cat === 'creative_addition' ? [] : valid,
        rationale: cleanStr(cl.rationale, 240),
      });
    }
  }

  const originalityText = [
    brief.premise,
    brief.opening_hook,
    brief.central_conflict,
    brief.major_revelations_or_twists,
    brief.ending_and_payoff,
    ...sceneOutline.map((s) => `${s.title} ${s.summary}`),
  ].join(' ');
  const originalityCheck = checkTextOriginalityAgainstStudies(originalityText);
  if (!originalityCheck.is_original) {
    warnings.push(originalityCheck.note);
  }

  return {
    id: meta.id,
    story_id: story.id,
    review_status: 'draft',
    review_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    is_ai_generated: true,
    provider: 'google-gemini-native-rest',
    model: meta.model,
    evidence_scope: hasResearch ? 'title_and_abstract_only' : 'general_creative',
    tone: meta.tone,
    pacing: meta.pacing,
    style: meta.style,
    creator_direction: meta.creatorDirection,
    creator_pattern_ids_used: meta.patternIds,
    brief,
    story_bible: storyBible,
    characters,
    episodes,
    scene_outline: sceneOutline,
    proposed_claims: proposedClaims,
    flagged_items: flaggedItems,
    warnings,
    originality_check: originalityCheck,
    applied_sections: [],
    refinement_history: [],
    usage: meta.usage,
    generated_at: meta.now,
    updated_at: meta.now,
  };
}

export async function developStoryWithAi(
  storyId: string,
  options?: {
    tone?: unknown;
    pacing?: unknown;
    style?: unknown;
    creatorDirection?: unknown;
    patternIds?: unknown;
    actor?: StoryActor | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ story: StoryProject; draft: AiStoryDevelopmentDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }

  const tone = cleanStr(options?.tone, 40) || 'intimate-suspense';
  const rawPacing = typeof options?.pacing === 'string' ? options.pacing.trim() : 'balanced';
  const pacing: AiStoryDevelopmentDraft['pacing'] =
    rawPacing === 'slow-burn' || rawPacing === 'fast-hook' ? rawPacing : 'balanced';
  const style = cleanStr(options?.style, 60) || (story.classification === 'documented_real' ? 'investigative-doc' : 'faceless-thriller');
  const creatorDirection = cleanStr(options?.creatorDirection, 800);
  const patternIds = Array.isArray(options?.patternIds)
    ? options.patternIds.filter((x): x is string => typeof x === 'string').slice(0, 5)
    : [];

  const caller = customStoryDevGeminiCallerForTests ?? generateGeminiJson;
  const isDocReal = story.classification === 'documented_real';

  const systemInstruction = [
    'You are the Senior Story Development Agent for Behind Our Behaviour, a short-form faceless storytelling studio exploring human behaviour.',
    'Develop a compelling, emotionally sharp narrative proposal from the provided story project and research context.',
    'CRITICAL FACTUAL INTEGRITY RULES:',
    '- NEVER invent scientific studies, statistics, DOIs, or reference IDs. Only use reference IDs listed in valid_reference_ids.',
    '- Separate documented_fact (must cite valid_reference_ids), interpretation, hypothesis, and creative_addition clearly.',
    '- Treat abstract-only research strictly as preliminary evidence; preserve caveats.',
    isDocReal
      ? '- This story is documented_real: return characters: [], no fictional twists, and no invented dialogue.'
      : '- This story allows fictionalized framing: mark every invented character as is_fictionalized: true and tag dramatized beats/twists as creative_addition.',
    '- If abstract_storytelling_patterns are supplied, learn their structural rhythm only — NEVER copy phrasing, titles, or plots.',
    'Return strict JSON with keys: brief ({ premise, audience_promise, opening_hook, central_conflict, stakes, escalation, major_revelations_or_twists, ending_and_payoff, unresolved_questions_or_cliffhangers }), story_bible ({ world_description, setting, rules_and_constraints, themes, continuity_notes }), characters (array of { name, description, visual_appearance, personality_traits, motivations, goals, history, continuity_constraints, relationship_notes }), episodes (array for series stories only), scene_outline (4-6 beats with title, duration_seconds, location, mood, emotional_beat, curiosity_loop, visual_direction, narration_direction, summary, claim_category, source_reference_ids), proposed_claims (array of { claim_text, claim_category, reference_ids, rationale }).',
  ].join(' ');

  const prompt = JSON.stringify(
    buildStoryPromptPayload(story, { tone, pacing, style, creatorDirection, patternIds }),
  );

  let response: GeminiJsonResponse<Record<string, unknown>>;
  try {
    response = await caller({
      systemInstruction,
      prompt,
      responseSchema: FULL_DEVELOPMENT_DRAFT_SCHEMA,
      temperature: 0.55,
      maxOutputTokens: 4096,
      timeoutMs: 60_000,
      retryOnInvalidJson: true,
      env: options?.env,
      validate: (raw) => {
        if (!isPlainObject(raw)) {
          throw new Error('Expected JSON object from Gemini story developer.');
        }
        if (!isPlainObject(raw.brief)) {
          throw new Error('Response is missing required "brief" object.');
        }
        return raw;
      },
    });
  } catch (err) {
    // Never silently substitute generic thriller templates!
    if (err instanceof GeminiClientError) {
      throw new StoryDevelopmentError(err.message, err.statusCode);
    }
    throw new StoryDevelopmentError(
      err instanceof Error ? err.message : 'AI story development failed.',
      502,
    );
  }

  const now = new Date().toISOString();
  const draft = sanitizeDraftSections(response.data, story, {
    id: `sdev-${randomUUID().slice(0, 10)}`,
    tone,
    pacing,
    style,
    creatorDirection,
    patternIds,
    model: response.model || GEMINI_NATIVE_DEFAULT_MODEL,
    usage: {
      prompt_tokens: response.usageMetadata.promptTokenCount,
      output_tokens: response.usageMetadata.candidatesTokenCount,
      total_tokens: response.usageMetadata.totalTokenCount,
      latency_ms: response.latencyMs,
    },
    now,
  });

  // Save as additive proposal ONLY — never overwrite manual brief/bible/characters or auto-approve!
  story.ai_development_draft = draft;
  story.updated_at = now;
  const saved = await store.saveStory(story);

  logEvent({
    category: 'script',
    message: `Generated AI story development proposal ${draft.id} for "${story.title}" via ${draft.model} (${draft.scene_outline.length} beats, ${draft.characters.length} character drafts, ${draft.flagged_items.length} integrity flags).`,
    storyId: story.id,
    actor: options?.actor ?? null,
  });

  return { story: saved, draft };
}

export async function refineStoryDevelopmentDraft(
  storyId: string,
  input: {
    section: unknown;
    instructions: unknown;
    actor?: StoryActor | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ story: StoryProject; draft: AiStoryDevelopmentDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }

  const existing = story.ai_development_draft;
  if (!existing) {
    throw new StoryDevelopmentError(
      'No AI story development draft exists yet. Generate one before refining.',
      400,
    );
  }

  const rawSection = typeof input.section === 'string' ? input.section.trim() : '';
  if (!VALID_SECTIONS.has(rawSection as StoryDevSection)) {
    throw new StoryDevelopmentError(
      'Invalid section. Expected brief, bible, characters, episodes, scene_outline, or claims.',
      400,
    );
  }
  const section = rawSection as StoryDevSection;
  const rawInstructions = typeof input.instructions === 'string' ? input.instructions.trim() : '';
  if (!rawInstructions) {
    throw new StoryDevelopmentError('Refinement instructions are required.', 400);
  }
  if (rawInstructions.length > MAX_REFINEMENT_INSTRUCTION_LENGTH) {
    throw new StoryDevelopmentError(
      `Refinement instructions exceed the maximum length of ${MAX_REFINEMENT_INSTRUCTION_LENGTH.toLocaleString()} characters (received ${rawInstructions.length.toLocaleString()}). Please shorten your instructions and try again.`,
      400,
    );
  }
  const instructions = rawInstructions;

  const caller = customStoryDevGeminiCallerForTests ?? generateGeminiJson;
  const validRefs = Array.from(getValidReferenceSet(story));
  const targetKey = SECTION_TOP_LEVEL_KEY[section];
  const isDocReal = story.classification === 'documented_real';
  const currentSectionData: Record<StoryDevSection, unknown> = {
    brief: existing.brief,
    bible: existing.story_bible,
    characters: existing.characters,
    episodes: existing.episodes,
    scene_outline: existing.scene_outline,
    claims: existing.proposed_claims,
  };

  const contextSummary: Record<string, unknown> = {
    genre: story.genre,
    tone: existing.tone,
    pacing: existing.pacing,
    style: existing.style,
    structure_type: story.structure_type,
    story_classification: story.classification,
  };
  if (section !== 'brief') {
    contextSummary.brief = {
      premise: existing.brief.premise,
      audience_promise: existing.brief.audience_promise,
      opening_hook: existing.brief.opening_hook,
      central_conflict: existing.brief.central_conflict,
      stakes: existing.brief.stakes,
      escalation: existing.brief.escalation,
      major_revelations_or_twists: existing.brief.major_revelations_or_twists,
      ending_and_payoff: existing.brief.ending_and_payoff,
      unresolved_questions_or_cliffhangers: existing.brief.unresolved_questions_or_cliffhangers,
    };
  }
  if (section !== 'bible') {
    contextSummary.story_bible = {
      world_description: existing.story_bible.world_description,
      setting: existing.story_bible.setting,
      rules_and_constraints: existing.story_bible.rules_and_constraints,
      themes: existing.story_bible.themes,
      continuity_notes: existing.story_bible.continuity_notes,
    };
  }
  if (section !== 'characters' && existing.characters.length > 0) {
    contextSummary.characters = existing.characters.map((c) => ({
      name: c.name,
      description: c.description,
      history: c.history,
      motivations: c.motivations,
      goals: c.goals,
      personality_traits: c.personality_traits,
      relationship_notes: c.relationship_notes,
      continuity_constraints: c.continuity_constraints,
    }));
  }
  if (section !== 'scene_outline' && existing.scene_outline.length > 0) {
    contextSummary.scene_outline = existing.scene_outline.map((b) => ({
      beat_number: b.beat_number,
      title: b.title,
      duration_seconds: b.duration_seconds,
      summary: b.summary,
      claim_category: b.claim_category,
      source_reference_ids: b.source_reference_ids,
    }));
  }

  const systemInstruction = [
    `You are refining ONLY the "${section}" section ("${targetKey}") of an AI story development proposal for Behind Our Behaviour.`,
    'Follow every specific requirement in refinement_instructions thoroughly; replace generic entries with concrete, enforceable story details grounded in context_summary and refinement_instructions when requested.',
    'Preserve factual integrity, NEVER invent reference IDs, and keep documented facts separate from interpretations, hypotheses, and creative additions.',
    isDocReal
      ? 'This story is documented_real: do not introduce fictional characters or dramatized plot twists.'
      : 'Keep fictionalized framing clearly separated from documented facts.',
    `Return strict JSON containing ONLY the single top-level key "${targetKey}" matching the response schema.`,
    'Ensure all JSON strings are properly escaped.',
  ].join(' ');

  const prompt = JSON.stringify({
    story_title: story.title,
    story_genre: story.genre,
    story_classification: story.classification,
    structure_type: story.structure_type,
    valid_reference_ids: validRefs,
    section_to_refine: section,
    refinement_instructions: instructions,
    current_section: { [targetKey]: currentSectionData[section] },
    context_summary: contextSummary,
  });

  let response: GeminiJsonResponse<Record<string, unknown>>;
  try {
    response = await caller({
      systemInstruction,
      prompt,
      responseSchema: SECTION_REFINEMENT_SCHEMAS[section],
      temperature: 0.35,
      maxOutputTokens: SECTION_MAX_OUTPUT_TOKENS[section],
      timeoutMs: 60_000,
      retryOnInvalidJson: true,
      env: input.env,
      validate: (raw) => validateRefinedSectionResponse(section, raw),
    });
  } catch (err) {
    // Existing proposal MUST remain untouched whenever refinement fails
    if (err instanceof GeminiClientError) {
      throw new StoryDevelopmentError(err.message, err.statusCode);
    }
    throw new StoryDevelopmentError(
      err instanceof Error ? err.message : 'Story draft refinement failed.',
      502,
    );
  }

  const now = new Date().toISOString();
  // Sanitize only the refined section via sanitizeDraftSections, then surgically merge onto a clone
  // so untouched sections, claim IDs, long audited claim text, and existing audit flags/warnings stay intact.
  const sanitizedPatch = sanitizeDraftSections(
    {
      brief: section === 'brief' ? response.data.brief : existing.brief,
      story_bible: section === 'bible' ? response.data.story_bible : existing.story_bible,
      characters: section === 'characters' ? response.data.characters : existing.characters,
      episodes: section === 'episodes' ? response.data.episodes : existing.episodes,
      scene_outline:
        section === 'scene_outline' ? response.data.scene_outline : existing.scene_outline,
      proposed_claims: section === 'claims' ? response.data.proposed_claims : existing.proposed_claims,
    },
    story,
    {
      id: existing.id,
      tone: existing.tone,
      pacing: existing.pacing,
      style: existing.style,
      creatorDirection: existing.creator_direction,
      patternIds: existing.creator_pattern_ids_used,
      model: response.model || existing.model,
      usage: existing.usage,
      now,
    },
  );

  const nextDraft: AiStoryDevelopmentDraft = structuredClone(existing);
  if (section === 'brief') {
    nextDraft.brief = sanitizedPatch.brief;
  } else if (section === 'bible') {
    nextDraft.story_bible = sanitizedPatch.story_bible;
  } else if (section === 'characters') {
    nextDraft.characters = sanitizedPatch.characters;
  } else if (section === 'episodes') {
    nextDraft.episodes = sanitizedPatch.episodes;
  } else if (section === 'scene_outline') {
    nextDraft.scene_outline = sanitizedPatch.scene_outline;
  } else if (section === 'claims') {
    nextDraft.proposed_claims = sanitizedPatch.proposed_claims;
  }

  // Merge new flags emitted for the refined section without wiping existing audit flags on other sections
  const newSectionFlags = sanitizedPatch.flagged_items.filter((f) => f.section === section);
  const existingFlagKeys = new Set(
    nextDraft.flagged_items.map((f) => `${f.section}::${f.text}::${f.reason}`),
  );
  for (const flag of newSectionFlags) {
    const key = `${flag.section}::${flag.text}::${flag.reason}`;
    if (!existingFlagKeys.has(key)) {
      nextDraft.flagged_items.push(flag);
      existingFlagKeys.add(key);
    }
  }

  const originalityText = [
    nextDraft.brief.premise,
    nextDraft.brief.opening_hook,
    nextDraft.brief.central_conflict,
    nextDraft.brief.major_revelations_or_twists,
    nextDraft.brief.ending_and_payoff,
    ...nextDraft.scene_outline.map((s) => `${s.title} ${s.summary}`),
  ].join(' ');
  nextDraft.originality_check = checkTextOriginalityAgainstStudies(originalityText);
  if (
    !nextDraft.originality_check.is_original &&
    !nextDraft.warnings.includes(nextDraft.originality_check.note)
  ) {
    nextDraft.warnings.push(nextDraft.originality_check.note);
  }

  nextDraft.model = response.model || existing.model;
  nextDraft.usage = {
    prompt_tokens: existing.usage.prompt_tokens + response.usageMetadata.promptTokenCount,
    output_tokens: existing.usage.output_tokens + response.usageMetadata.candidatesTokenCount,
    total_tokens: existing.usage.total_tokens + response.usageMetadata.totalTokenCount,
    latency_ms: existing.usage.latency_ms + response.latencyMs,
  };
  nextDraft.updated_at = now;
  nextDraft.review_status = 'draft'; // Reset review on modification
  nextDraft.reviewed_by = null;
  nextDraft.reviewed_at = null;
  nextDraft.refinement_history = [
    ...existing.refinement_history,
    {
      id: `ref-${randomUUID().slice(0, 8)}`,
      section,
      instructions,
      timestamp: now,
      actor: input.actor ? { userId: input.actor.userId, role: input.actor.role } : null,
    },
  ];

  story.ai_development_draft = nextDraft;
  story.updated_at = now;
  const saved = await store.saveStory(story);

  return { story: saved, draft: nextDraft };
}

export async function reviewStoryDevelopmentDraft(
  storyId: string,
  input: {
    status: unknown;
    reviewNotes?: unknown;
    actor: StoryActor;
  },
): Promise<{ story: StoryProject; draft: AiStoryDevelopmentDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }
  const draft = story.ai_development_draft;
  if (!draft) {
    throw new StoryDevelopmentError('No AI development draft found on this story.', 404);
  }
  const nextStatus = input.status === 'reviewed' ? 'reviewed' : input.status === 'draft' ? 'draft' : '';
  if (!nextStatus) {
    throw new StoryDevelopmentError('Invalid status. Expected "draft" or "reviewed".', 400);
  }
  const now = new Date().toISOString();
  draft.review_status = nextStatus;
  draft.review_notes = cleanStr(input.reviewNotes, 1000) || null;
  draft.reviewed_by = nextStatus === 'reviewed' ? { userId: input.actor.userId, role: input.actor.role } : null;
  draft.reviewed_at = nextStatus === 'reviewed' ? now : null;
  draft.updated_at = now;
  story.updated_at = now;
  const saved = await store.saveStory(story);
  return { story: saved, draft };
}

export async function patchStoryDevelopmentDraft(
  storyId: string,
  input: {
    brief?: Partial<AiStoryDevelopmentDraft['brief']>;
    story_bible?: Partial<AiStoryDevelopmentDraft['story_bible']>;
    scene_outline?: DevelopedSceneBeat[];
    proposed_claims?: ProposedClaimDraft[];
    flagged_items?: Array<{ section: string; text: string; reason: string }>;
    warnings?: string[];
    auditNote?: string;
    actor?: StoryActor;
  },
): Promise<{ story: StoryProject; draft: AiStoryDevelopmentDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }
  const draft = story.ai_development_draft;
  if (!draft) {
    throw new StoryDevelopmentError('No AI development draft found on this story.', 404);
  }

  const validRefSet = getValidReferenceSet(story);
  const isDocumentedReal = story.classification === 'documented_real';
  const now = new Date().toISOString();

  if (input.brief && typeof input.brief === 'object') {
    const b = input.brief;
    draft.brief = {
      ...draft.brief,
      ...(b.premise !== undefined ? { premise: cleanStr(b.premise, 1500) } : {}),
      ...(b.audience_promise !== undefined
        ? { audience_promise: cleanStr(b.audience_promise, 800) }
        : {}),
      ...(b.opening_hook !== undefined ? { opening_hook: cleanStr(b.opening_hook, 600) } : {}),
      ...(b.central_conflict !== undefined
        ? { central_conflict: cleanStr(b.central_conflict, 1000) }
        : {}),
      ...(b.stakes !== undefined ? { stakes: cleanStr(b.stakes, 1000) } : {}),
      ...(b.escalation !== undefined ? { escalation: cleanStr(b.escalation, 1200) } : {}),
      ...(b.major_revelations_or_twists !== undefined
        ? {
            major_revelations_or_twists: isDocumentedReal
              ? ''
              : cleanStr(b.major_revelations_or_twists, 1200),
          }
        : {}),
      ...(b.ending_and_payoff !== undefined
        ? { ending_and_payoff: cleanStr(b.ending_and_payoff, 1000) }
        : {}),
      ...(b.unresolved_questions_or_cliffhangers !== undefined
        ? {
            unresolved_questions_or_cliffhangers: cleanStr(
              b.unresolved_questions_or_cliffhangers,
              1000,
            ),
          }
        : {}),
    };
  }

  if (input.story_bible && typeof input.story_bible === 'object') {
    const sb = input.story_bible;
    draft.story_bible = {
      ...draft.story_bible,
      ...(sb.world_description !== undefined
        ? { world_description: cleanStr(sb.world_description, 1500) }
        : {}),
      ...(sb.setting !== undefined ? { setting: cleanStr(sb.setting, 600) } : {}),
      ...(Array.isArray(sb.rules_and_constraints)
        ? {
            rules_and_constraints: sb.rules_and_constraints
              .slice(0, 12)
              .map((s) => cleanStr(s, 300))
              .filter(Boolean),
          }
        : {}),
      ...(Array.isArray(sb.themes)
        ? { themes: sb.themes.slice(0, 10).map((s) => cleanStr(s, 120)).filter(Boolean) }
        : {}),
      ...(Array.isArray(sb.continuity_notes)
        ? {
            continuity_notes: sb.continuity_notes
              .slice(0, 12)
              .map((s) => cleanStr(s, 350))
              .filter(Boolean),
          }
        : {}),
    };
  }

  if (Array.isArray(input.scene_outline)) {
    const nextOutline: DevelopedSceneBeat[] = [];
    for (const [idx, item] of input.scene_outline.slice(0, 24).entries()) {
      if (!item || typeof item !== 'object') continue;
      const rawCat =
        typeof item.claim_category === 'string' ? item.claim_category.trim() : 'interpretation';
      const cat: StoryClaimCategory = VALID_CLAIM_CATS.has(rawCat as StoryClaimCategory)
        ? (rawCat as StoryClaimCategory)
        : 'interpretation';
      const { valid, removed } = filterValidRefs(item.source_reference_ids, validRefSet);
      if (removed.length > 0) {
        throw new StoryDevelopmentError(
          `Scene beat ${idx + 1} references unknown dossier reference ID(s): ${removed.join(', ')}.`,
          400,
        );
      }
      nextOutline.push({
        beat_number: Number.isFinite(Number(item.beat_number)) ? Number(item.beat_number) : idx + 1,
        title: cleanStr(item.title, 160) || `Beat ${idx + 1}`,
        duration_seconds: Math.max(3, Math.min(600, Math.round(Number(item.duration_seconds) || 12))),
        location: cleanStr(item.location, 200),
        mood: cleanStr(item.mood, 120),
        emotional_beat: cleanStr(item.emotional_beat, 200),
        curiosity_loop: cleanStr(item.curiosity_loop, 240),
        visual_direction: cleanStr(item.visual_direction, 600),
        narration_direction: cleanStr(item.narration_direction, 600),
        summary: cleanStr(item.summary, 600),
        claim_category: cat,
        source_reference_ids: valid,
      });
    }
    draft.scene_outline = nextOutline;
  }

  if (Array.isArray(input.proposed_claims)) {
    const nextClaims: ProposedClaimDraft[] = [];
    for (const item of input.proposed_claims.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const claimText = cleanStr(item.claim_text, 1000);
      if (!claimText) {
        throw new StoryDevelopmentError('Proposed claim text cannot be empty.', 400);
      }
      const rawCat =
        typeof item.claim_category === 'string' ? item.claim_category.trim() : 'hypothesis';
      if (!VALID_CLAIM_CATS.has(rawCat as StoryClaimCategory)) {
        throw new StoryDevelopmentError(
          `Invalid claim_category "${rawCat}". Expected documented_fact, interpretation, hypothesis, or creative_addition.`,
          400,
        );
      }
      const cat = rawCat as StoryClaimCategory;
      const { valid, removed } = filterValidRefs(item.reference_ids, validRefSet);
      if (removed.length > 0) {
        throw new StoryDevelopmentError(
          `Proposed claim "${item.id || claimText.slice(0, 40)}" references unknown dossier reference ID(s): ${removed.join(', ')}.`,
          400,
        );
      }
      if (cat === 'documented_fact' && valid.length === 0) {
        throw new StoryDevelopmentError(
          `documented_fact claim "${item.id || claimText.slice(0, 40)}" must cite at least one valid linked reference ID.`,
          400,
        );
      }
      nextClaims.push({
        id: cleanStr(item.id, 80) || `pclaim-${randomUUID().slice(0, 8)}`,
        claim_text: claimText,
        claim_category: cat,
        reference_ids: cat === 'creative_addition' ? [] : valid,
        rationale: cleanStr(item.rationale, 600),
      });
    }
    draft.proposed_claims = nextClaims;
  }

  if (Array.isArray(input.flagged_items)) {
    draft.flagged_items = input.flagged_items
      .slice(0, 40)
      .filter((f) => f && typeof f === 'object')
      .map((f) => ({
        section: cleanStr(f.section, 80) || 'claims',
        text: cleanStr(f.text, 600),
        reason: cleanStr(f.reason, 800),
      }))
      .filter((f) => f.text || f.reason);
  }

  if (Array.isArray(input.warnings)) {
    draft.warnings = input.warnings
      .slice(0, 30)
      .map((w) => cleanStr(w, 600))
      .filter(Boolean);
  }

  draft.review_status = 'draft';
  draft.reviewed_by = null;
  draft.reviewed_at = null;
  draft.updated_at = now;
  draft.refinement_history = [
    ...draft.refinement_history,
    {
      id: `audit-${randomUUID().slice(0, 8)}`,
      section: 'claims',
      instructions:
        cleanStr(input.auditNote, 600) || 'Manual epistemic claim audit applied to draft.',
      timestamp: now,
      actor: input.actor ? { userId: input.actor.userId, role: input.actor.role } : null,
    },
  ];
  story.updated_at = now;
  const saved = await store.saveStory(story);
  return { story: saved, draft };
}

const APPLICABLE_SECTIONS = new Set<StoryDevSection>([
  'brief',
  'bible',
  'characters',
  'episodes',
  'claims',
]);

function mergeUniqueStrings(existing: string[], incoming: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...existing, ...incoming]) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function inferRelationshipType(note: string): string {
  const lower = note.toLowerCase();
  if (/\b(brother|sister|sibling|mother|father|parent|family|daughter|son|twin|spouse|wife|husband)\b/.test(lower)) {
    return 'family';
  }
  if (/\b(enemy|rival|antagonist|adversary|betray\w*|frame\w*|oppos\w*|threat\w*|distrust\w*)\b/.test(lower)) {
    return 'adversary';
  }
  if (/\b(mentor|partner|colleague|coworker|boss|executive|employee|manager|business)\b/.test(lower)) {
    return 'professional';
  }
  if (/\b(ally|friend|confidant|protector|protective|support\w*|trust\w*)\b/.test(lower)) {
    return 'ally';
  }
  return 'connected';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findReferencedCharacters(
  note: string,
  ownerId: string,
  allCharacters: StoryProject['characters'],
): StoryProject['characters'] {
  const candidates = allCharacters.filter((c) => c.id !== ownerId);
  const matched: StoryProject['characters'] = [];
  const matchedIds = new Set<string>();

  // Count first-name frequency across all characters so ambiguous first names do not falsely match
  const firstNameCounts = new Map<string, number>();
  for (const c of allCharacters) {
    const first = c.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (first && first.length >= 2) {
      firstNameCounts.set(first, (firstNameCounts.get(first) ?? 0) + 1);
    }
  }

  for (const target of candidates) {
    const fullName = target.name.trim();
    if (!fullName) continue;
    const fullPattern = new RegExp(`\\b${escapeRegExp(fullName)}\\b`, 'i');
    if (fullPattern.test(note)) {
      matched.push(target);
      matchedIds.add(target.id);
      continue;
    }
    const firstName = fullName.split(/\s+/)[0] ?? '';
    if (
      firstName.length >= 3 &&
      (firstNameCounts.get(firstName.toLowerCase()) ?? 0) === 1
    ) {
      const firstPattern = new RegExp(`\\b${escapeRegExp(firstName)}\\b`, 'i');
      if (firstPattern.test(note) && !matchedIds.has(target.id)) {
        matched.push(target);
        matchedIds.add(target.id);
      }
    }
  }

  return matched;
}

export async function applyStoryDevelopmentDraft(
  storyId: string,
  input: {
    sections: unknown;
    acknowledgeDraftAi?: unknown;
    actor: StoryActor;
  },
): Promise<{
  story: StoryProject;
  applied_sections: StoryDevSection[];
  apply_warnings: string[];
  continuity_report: ReturnType<typeof buildContinuityReport>;
}> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }
  const draft = story.ai_development_draft;
  if (!draft) {
    throw new StoryDevelopmentError('No AI story development draft exists to apply.', 400);
  }

  const rawRequested = Array.isArray(input.sections)
    ? Array.from(
        new Set(
          input.sections
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      )
    : [];

  if (rawRequested.length === 0) {
    throw new StoryDevelopmentError(
      'Select at least one section to apply (brief, bible, characters, episodes, claims).',
      400,
    );
  }

  if (rawRequested.includes('scene_outline')) {
    throw new StoryDevelopmentError(
      'Section "scene_outline" cannot be applied directly to manual story records yet. Remove "scene_outline" from sections and apply supported sections (brief, bible, characters, episodes, claims).',
      400,
    );
  }

  const unknownSections = rawRequested.filter((s) => !APPLICABLE_SECTIONS.has(s as StoryDevSection));
  if (unknownSections.length > 0) {
    throw new StoryDevelopmentError(
      `Unsupported section(s): ${unknownSections.join(', ')}. Expected brief, bible, characters, episodes, or claims.`,
      400,
    );
  }

  const requestedSections = rawRequested as StoryDevSection[];

  if (requestedSections.includes('episodes') && story.structure_type !== 'series') {
    throw new StoryDevelopmentError(
      'Episodes cannot be applied to a standalone story. Switch structure_type to "series" before applying episodes.',
      400,
    );
  }

  if (requestedSections.includes('characters') && story.classification === 'documented_real') {
    throw new StoryDevelopmentError(
      'Fictionalized AI characters cannot be applied to a documented_real story.',
      400,
    );
  }

  if (draft.review_status === 'draft' && input.acknowledgeDraftAi !== true) {
    throw new StoryDevelopmentError(
      'AI development draft is unreviewed. Explicitly acknowledge (acknowledgeDraftAi: true) or mark the draft reviewed before applying.',
      400,
    );
  }

  const now = new Date().toISOString();
  const primaryDossierId = story.research_integration.linked_dossier_ids[0] ?? null;
  const actuallyApplied: StoryDevSection[] = [];
  const applyWarnings: string[] = [];

  for (const sec of requestedSections) {
    if (sec === 'brief') {
      story.brief = {
        ...story.brief,
        premise: draft.brief.premise || story.brief.premise,
        audience_promise: draft.brief.audience_promise || story.brief.audience_promise,
        opening_hook: draft.brief.opening_hook || story.brief.opening_hook,
        central_conflict: draft.brief.central_conflict || story.brief.central_conflict,
        stakes: draft.brief.stakes || story.brief.stakes,
        escalation: draft.brief.escalation || story.brief.escalation,
        major_revelations_or_twists:
          story.classification === 'documented_real'
            ? story.brief.major_revelations_or_twists
            : draft.brief.major_revelations_or_twists || story.brief.major_revelations_or_twists,
        ending_and_payoff: draft.brief.ending_and_payoff || story.brief.ending_and_payoff,
        unresolved_questions_or_cliffhangers:
          draft.brief.unresolved_questions_or_cliffhangers ||
          story.brief.unresolved_questions_or_cliffhangers,
      };
      actuallyApplied.push('brief');
    } else if (sec === 'bible') {
      story.story_bible = {
        ...story.story_bible,
        world_description: draft.story_bible.world_description || story.story_bible.world_description,
        setting: draft.story_bible.setting || story.story_bible.setting,
        rules_and_constraints:
          draft.story_bible.rules_and_constraints.length > 0
            ? draft.story_bible.rules_and_constraints
            : story.story_bible.rules_and_constraints,
        themes:
          draft.story_bible.themes.length > 0
            ? draft.story_bible.themes
            : story.story_bible.themes,
        continuity_notes: mergeUniqueStrings(
          story.story_bible.continuity_notes,
          draft.story_bible.continuity_notes,
        ),
      };
      actuallyApplied.push('bible');
    } else if (sec === 'characters') {
      // Pass 1: Deterministic update-or-create matched by case-insensitive character name, preserving IDs & manual data
      const matchedPairs: Array<{
        draftChar: DevelopedCharacterDraft;
        targetChar: StoryProject['characters'][number];
      }> = [];

      for (const ch of draft.characters) {
        const normalizedName = ch.name.trim().toLowerCase();
        if (!normalizedName) continue;
        const existingIdx = story.characters.findIndex(
          (c) => c.name.trim().toLowerCase() === normalizedName,
        );
        if (existingIdx >= 0) {
          const current = story.characters[existingIdx];
          current.description = ch.description.trim() || current.description;
          current.visual_appearance = ch.visual_appearance?.trim() || current.visual_appearance;
          current.history = ch.history.trim() || current.history;
          current.personality_traits = mergeUniqueStrings(
            current.personality_traits,
            ch.personality_traits,
          );
          current.motivations = mergeUniqueStrings(current.motivations, ch.motivations);
          current.goals = mergeUniqueStrings(current.goals, ch.goals);
          current.continuity_constraints = mergeUniqueStrings(
            current.continuity_constraints,
            ch.continuity_constraints,
          );
          current.updated_at = now;
          matchedPairs.push({ draftChar: ch, targetChar: current });
        } else {
          const created: StoryProject['characters'][number] = {
            id: `char-${randomUUID().slice(0, 10)}`,
            name: ch.name.trim(),
            description: ch.description,
            visual_appearance: ch.visual_appearance,
            personality_traits: [...ch.personality_traits],
            motivations: [...ch.motivations],
            goals: [...ch.goals],
            relationships: [],
            history: ch.history,
            important_events: [],
            development_over_time: [],
            continuity_constraints: [...ch.continuity_constraints],
            is_fictionalized: true,
            created_at: now,
            updated_at: now,
          };
          story.characters.push(created);
          matchedPairs.push({ draftChar: ch, targetChar: created });
          if (
            !story.research_integration.fictionalized_elements.includes(
              `Fictionalized character: ${created.name}`,
            )
          ) {
            story.research_integration.fictionalized_elements.push(
              `Fictionalized character: ${created.name}`,
            );
          }
        }
      }

      // Pass 2: Map AI relationship_notes onto CharacterRelationship[] without dropping unmapped notes silently
      for (const { draftChar, targetChar } of matchedPairs) {
        const notes = Array.isArray(draftChar.relationship_notes)
          ? draftChar.relationship_notes
          : [];
        for (const rawNote of notes) {
          const note = rawNote.trim();
          if (!note) continue;
          const refs = findReferencedCharacters(note, targetChar.id, story.characters);
          if (refs.length === 0) {
            applyWarnings.push(
              `Character "${targetChar.name}": relationship note could not be mapped to another character ID and was left in the AI proposal: "${note}".`,
            );
            continue;
          }
          for (const refChar of refs) {
            const existingRel = targetChar.relationships.find(
              (r) =>
                r.target_character_id === refChar.id &&
                r.description.trim().toLowerCase() === note.toLowerCase(),
            );
            if (!existingRel) {
              targetChar.relationships.push({
                target_character_id: refChar.id,
                relation_type: inferRelationshipType(note),
                description: note,
              });
            }
          }
        }
      }

      if (matchedPairs.length > 0) {
        actuallyApplied.push('characters');
      } else {
        applyWarnings.push('No AI draft characters were available to apply.');
      }
    } else if (sec === 'episodes') {
      // Deterministic update-or-create matched by episode_number, preserving IDs & manual links
      let touched = 0;
      for (const ep of draft.episodes) {
        const existingIdx = story.episodes.findIndex((e) => e.episode_number === ep.episode_number);
        if (existingIdx >= 0) {
          const current = story.episodes[existingIdx];
          current.title = ep.title.trim() || current.title;
          current.summary = ep.summary.trim() || current.summary;
          current.unresolved_plot_points = mergeUniqueStrings(
            current.unresolved_plot_points,
            ep.unresolved_plot_points,
          );
          current.updated_at = now;
        } else {
          story.episodes.push({
            id: `ep-${randomUUID().slice(0, 10)}`,
            episode_number: ep.episode_number,
            title: ep.title,
            arc_id: null,
            summary: ep.summary,
            previous_episode_id: null,
            next_episode_id: null,
            unresolved_plot_points: [...ep.unresolved_plot_points],
            character_ids: [],
            continuity_references: [],
            created_at: now,
            updated_at: now,
          });
        }
        touched++;
      }
      if (touched > 0) {
        actuallyApplied.push('episodes');
      } else {
        applyWarnings.push('No AI draft episodes were available to apply.');
      }
    } else if (sec === 'claims') {
      const existingTexts = new Set(
        story.research_integration.factual_claims.map((c) => c.claim_text.toLowerCase()),
      );
      for (const pc of draft.proposed_claims) {
        if (existingTexts.has(pc.claim_text.toLowerCase())) continue;
        const evaluated = evaluateStoryClaim(
          story.classification,
          story.research_integration.linked_dossiers,
          {
            claim_text: pc.claim_text,
            claim_category: pc.claim_category,
            dossier_id: pc.claim_category === 'creative_addition' ? null : primaryDossierId,
            reference_ids: pc.reference_ids,
          },
        );
        story.research_integration.factual_claims.push(evaluated);
        existingTexts.add(pc.claim_text.toLowerCase());
      }
      actuallyApplied.push('claims');
    }
  }

  if (actuallyApplied.length > 0) {
    draft.applied_sections = Array.from(
      new Set([
        ...draft.applied_sections.filter((s) => APPLICABLE_SECTIONS.has(s)),
        ...actuallyApplied,
      ]),
    );
    draft.updated_at = now;

    recordContentRevisionAndInvalidateApproval(
      story,
      `Applied AI story development draft sections: ${actuallyApplied.join(', ')}.`,
      now,
    );
    story.updated_at = now;
    refreshStoryDerivedFields(story);
    const saved = await store.saveStory(story);
    const continuity = buildContinuityReport(saved);

    logEvent({
      category: 'script',
      message: `Applied AI development sections (${actuallyApplied.join(', ')}) to "${saved.title}" (rev v${saved.content_revision}; human approval remains required).`,
      storyId: saved.id,
      actor: input.actor,
    });

    return {
      story: saved,
      applied_sections: actuallyApplied,
      apply_warnings: applyWarnings,
      continuity_report: continuity,
    };
  }

  return {
    story,
    applied_sections: [],
    apply_warnings: applyWarnings,
    continuity_report: buildContinuityReport(story),
  };
}

export async function discardStoryDevelopmentDraft(storyId: string): Promise<StoryProject> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new StoryDevelopmentError(`Story "${storyId}" not found.`, 404);
  }
  story.ai_development_draft = null;
  story.updated_at = new Date().toISOString();
  return store.saveStory(story);
}
