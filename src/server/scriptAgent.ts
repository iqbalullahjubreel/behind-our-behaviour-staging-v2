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
  buildStoryUniverseContext,
  getStoryProject,
  type StoryActor,
  type StoryClaimCategory,
  type StoryProject,
} from './stories.js';
import { store } from './store.js';

export interface ScriptSceneDraftItem {
  scene_number: number;
  title: string;
  duration_seconds: number;
  location: string;
  camera_direction: string;
  mood: string;
  emotional_beat: string;
  curiosity_loop: string;
  narration_direction: string;
  narration: string;
  dialogue: Array<{
    speaker: string;
    character_id: string | null;
    line: string;
    emotion: string;
  }>;
  caption_text: string;
  visual_prompt: string;
  sfx_cue: string;
  character_ids: string[];
  source_reference_ids: string[];
  claim_category: StoryClaimCategory;
}

export interface AiScriptDraft {
  id: string;
  story_id: string;
  episode_id: string | null;
  title: string;
  hook: string;
  opening_beat: string;
  twist_or_revelation: string;
  ending_payoff: string;
  cliffhanger_or_cta: string;
  follow_up_opportunity: string;
  emotional_progression: string[];
  scenes: ScriptSceneDraftItem[];
  word_count: number;
  estimated_duration_seconds: number;
  tone: string;
  pacing: 'slow-burn' | 'balanced' | 'fast-hook';
  style: string;
  creator_pattern_ids_used: string[];
  flagged_citations: string[];
  warnings: string[];
  originality_check: OriginalityCheckResult;
  review_status: 'draft' | 'reviewed';
  review_notes: string | null;
  reviewed_by: StoryActor | null;
  reviewed_at: string | null;
  is_ai_generated: true;
  provider: 'google-gemini-native-rest';
  model: string;
  revision: number;
  usage: {
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    latency_ms: number;
  };
  generated_at: string;
  updated_at: string;
}

export class ScriptAgentError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ScriptAgentError';
    this.statusCode = statusCode;
  }
}

export const MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH = 6_000;

const VALID_CLAIM_CATS = new Set<StoryClaimCategory>([
  'documented_fact',
  'interpretation',
  'hypothesis',
  'creative_addition',
]);

const CLAIM_CATEGORY_ENUM = ['documented_fact', 'interpretation', 'hypothesis', 'creative_addition'];

const DIALOGUE_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['speaker', 'line', 'emotion'],
  properties: {
    speaker: { type: 'STRING' },
    character_id: { type: 'STRING', nullable: true },
    line: { type: 'STRING' },
    emotion: { type: 'STRING' },
  },
};

export const SCRIPT_SCENE_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: [
    'title',
    'duration_seconds',
    'location',
    'camera_direction',
    'mood',
    'emotional_beat',
    'curiosity_loop',
    'narration_direction',
    'narration',
    'dialogue',
    'caption_text',
    'visual_prompt',
    'sfx_cue',
    'character_ids',
    'source_reference_ids',
    'claim_category',
  ],
  properties: {
    scene_number: { type: 'INTEGER' },
    title: { type: 'STRING' },
    duration_seconds: { type: 'INTEGER' },
    location: { type: 'STRING' },
    camera_direction: { type: 'STRING' },
    mood: { type: 'STRING' },
    emotional_beat: { type: 'STRING' },
    curiosity_loop: { type: 'STRING' },
    narration_direction: { type: 'STRING' },
    narration: { type: 'STRING' },
    dialogue: { type: 'ARRAY', items: DIALOGUE_ITEM_SCHEMA },
    caption_text: { type: 'STRING' },
    visual_prompt: { type: 'STRING' },
    sfx_cue: { type: 'STRING' },
    character_ids: { type: 'ARRAY', items: { type: 'STRING' } },
    source_reference_ids: { type: 'ARRAY', items: { type: 'STRING' } },
    claim_category: { type: 'STRING', enum: CLAIM_CATEGORY_ENUM },
  },
};

export const SCRIPT_DRAFT_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['title', 'hook', 'scenes'],
  properties: {
    title: { type: 'STRING' },
    hook: { type: 'STRING' },
    opening_beat: { type: 'STRING' },
    twist_or_revelation: { type: 'STRING' },
    ending_payoff: { type: 'STRING' },
    cliffhanger_or_cta: { type: 'STRING' },
    follow_up_opportunity: { type: 'STRING' },
    emotional_progression: { type: 'ARRAY', items: { type: 'STRING' } },
    scenes: { type: 'ARRAY', items: SCRIPT_SCENE_SCHEMA },
  },
};

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function validateScriptDraftResponse(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Expected JSON object response.');
  }
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw new Error('Script response must contain a non-empty scenes array.');
  }
  for (let i = 0; i < raw.scenes.length; i++) {
    const s = raw.scenes[i];
    if (!isPlainObject(s)) {
      throw new Error(`Script scene[${i}] must be a JSON object.`);
    }
    if (typeof s.title !== 'string' && typeof s.narration !== 'string') {
      throw new Error(`Script scene[${i}] must include a string title or narration.`);
    }
    if (s.dialogue !== undefined && !Array.isArray(s.dialogue)) {
      throw new Error(`Script scene[${i}].dialogue must be an array.`);
    }
    if (s.source_reference_ids !== undefined && !Array.isArray(s.source_reference_ids)) {
      throw new Error(`Script scene[${i}].source_reference_ids must be an array.`);
    }
    if (s.character_ids !== undefined && !Array.isArray(s.character_ids)) {
      throw new Error(`Script scene[${i}].character_ids must be an array.`);
    }
  }
  return raw;
}

function validateRefinedSceneResponse(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Expected JSON object for refined scene.');
  }
  if (typeof raw.title !== 'string' && typeof raw.narration !== 'string') {
    throw new Error('Refined scene must include a string title or narration.');
  }
  if (raw.dialogue !== undefined && !Array.isArray(raw.dialogue)) {
    throw new Error('Refined scene dialogue must be an array.');
  }
  if (raw.source_reference_ids !== undefined && !Array.isArray(raw.source_reference_ids)) {
    throw new Error('Refined scene source_reference_ids must be an array.');
  }
  if (raw.character_ids !== undefined && !Array.isArray(raw.character_ids)) {
    throw new Error('Refined scene character_ids must be an array.');
  }
  return raw;
}

type GeminiCaller = <T = unknown>(request: GeminiJsonRequest<T>) => Promise<GeminiJsonResponse<T>>;
let customScriptGeminiCallerForTests: GeminiCaller | null = null;

export function setScriptGeminiCallerForTests(caller: GeminiCaller | null): void {
  customScriptGeminiCallerForTests = caller;
}

function cleanStr(val: unknown, maxLen = 1000): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function getValidRefSet(story: StoryProject): Set<string> {
  const s = new Set<string>();
  for (const d of story.research_integration.linked_dossiers) {
    for (const rid of d.available_reference_ids) {
      if (rid) s.add(rid);
    }
  }
  return s;
}

function sanitizeScene(
  raw: Record<string, unknown>,
  idx: number,
  story: StoryProject,
  validRefSet: Set<string>,
  validCharSet: Set<string>,
  defaultTone: string,
  flaggedCitations: string[],
): ScriptSceneDraftItem {
  const rawRefs = Array.isArray(raw.source_reference_ids) ? raw.source_reference_ids : [];
  const validRefs: string[] = [];
  for (const item of rawRefs) {
    if (typeof item !== 'string') continue;
    const rid = item.trim().slice(0, 40);
    if (!rid) continue;
    if (validRefSet.has(rid)) {
      if (!validRefs.includes(rid)) validRefs.push(rid);
    } else {
      flaggedCitations.push(`Scene ${idx + 1} cited invalid reference "${rid}" (removed).`);
    }
  }

  const rawCat = typeof raw.claim_category === 'string' ? raw.claim_category.trim() : 'creative_addition';
  let claimCategory: StoryClaimCategory = VALID_CLAIM_CATS.has(rawCat as StoryClaimCategory)
    ? (rawCat as StoryClaimCategory)
    : 'creative_addition';
  if (claimCategory === 'documented_fact' && validRefs.length === 0) {
    claimCategory = 'hypothesis';
    flaggedCitations.push(
      `Scene ${idx + 1} downgraded from documented_fact to hypothesis (no valid dossier citation).`,
    );
  }

  const narration = cleanStr(raw.narration, 1200);
  const rawDialogue =
    story.classification === 'documented_real' || !Array.isArray(raw.dialogue) ? [] : raw.dialogue;

  const dialogue = rawDialogue
    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
    .slice(0, 4)
    .map((d) => ({
      speaker: cleanStr(d.speaker, 80) || 'Character',
      character_id:
        typeof d.character_id === 'string' && validCharSet.has(d.character_id)
          ? d.character_id
          : null,
      line: cleanStr(d.line, 360),
      emotion: cleanStr(d.emotion, 40) || 'tense',
    }))
    .filter((d) => Boolean(d.line));

  const characterIds = Array.isArray(raw.character_ids)
    ? raw.character_ids.filter((id): id is string => typeof id === 'string' && validCharSet.has(id))
    : [];

  return {
    scene_number: idx + 1,
    title: cleanStr(raw.title, 120) || `Scene ${idx + 1}`,
    duration_seconds: Math.max(3, Math.min(60, Math.round(Number(raw.duration_seconds) || 10))),
    location: cleanStr(raw.location, 160) || story.story_bible.setting || 'interior setting',
    camera_direction: cleanStr(raw.camera_direction, 220) || 'Slow push-in close-up',
    mood: cleanStr(raw.mood, 60) || defaultTone,
    emotional_beat: cleanStr(raw.emotional_beat, 140) || 'Tension rising',
    curiosity_loop: cleanStr(raw.curiosity_loop, 220),
    narration_direction: cleanStr(raw.narration_direction, 220) || 'Calm, measured, human voice.',
    narration,
    dialogue,
    caption_text: cleanStr(raw.caption_text, 200) || narration.slice(0, 140),
    visual_prompt: cleanStr(raw.visual_prompt, 500),
    sfx_cue: cleanStr(raw.sfx_cue, 160),
    character_ids: characterIds,
    source_reference_ids: validRefs,
    claim_category: claimCategory,
  };
}

/**
 * Generates a pre-approval AI script & scene plan directly on StoryProject.ai_script_draft
 * using the verified native Gemini REST client (gemini-3.5-flash-lite).
 * Does NOT unlock video rendering or bypass ADMIN approval gates.
 */
export async function generateScriptDraftWithAi(
  storyId: string,
  options?: {
    episodeId?: string | null;
    tone?: unknown;
    pacing?: unknown;
    style?: unknown;
    targetDurationSeconds?: unknown;
    includeDialogue?: unknown;
    patternIds?: unknown;
    actor?: StoryActor | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ story: StoryProject; scriptDraft: AiScriptDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new ScriptAgentError(`Story "${storyId}" not found.`, 404);
  }

  const episodeId =
    typeof options?.episodeId === 'string' && options.episodeId.trim()
      ? options.episodeId.trim()
      : null;
  if (episodeId && !story.episodes.some((e) => e.id === episodeId)) {
    throw new ScriptAgentError(`Episode "${episodeId}" not found in story "${storyId}".`, 400);
  }

  const tone = cleanStr(options?.tone, 40) || 'tense';
  const rawPacing = typeof options?.pacing === 'string' ? options.pacing.trim() : 'balanced';
  const pacing: AiScriptDraft['pacing'] =
    rawPacing === 'slow-burn' || rawPacing === 'fast-hook' ? rawPacing : 'balanced';
  const style =
    cleanStr(options?.style, 60) ||
    (story.classification === 'documented_real' ? 'investigative-doc' : 'faceless-thriller');
  const targetDurationSeconds = Math.max(
    15,
    Math.min(180, Math.round(Number(options?.targetDurationSeconds) || story.target_duration_seconds || 60)),
  );
  const includeDialogue =
    story.classification === 'documented_real' ? false : options?.includeDialogue !== false;
  const patternIds = Array.isArray(options?.patternIds)
    ? options.patternIds.filter((x): x is string => typeof x === 'string').slice(0, 5)
    : [];

  const universe = buildStoryUniverseContext(story, episodeId);
  const patterns = getStorytellingPatternsByIds(patternIds);
  const validRefSet = getValidRefSet(story);
  const validCharSet = new Set(story.characters.map((c) => c.id));
  const caller = customScriptGeminiCallerForTests ?? generateGeminiJson;

  const systemInstruction = [
    'You are the Head Scriptwriter for Behind Our Behaviour, writing compelling spoken-word narration scripts and scene plans for faceless vertical videos.',
    'Write vivid, human, emotionally resonant spoken prose — never robotic essay filler.',
    'FACTUAL INTEGRITY: Only cite reference IDs present in valid_reference_ids. Tag every scene with claim_category: documented_fact (must cite valid ref), interpretation, hypothesis, or creative_addition.',
    story.classification === 'documented_real'
      ? 'This story is documented_real: do NOT invent dialogue, fictional characters, or unverified dramatic twists.'
      : 'Keep dramatized dialogue and fictionalized moments clearly tagged as creative_addition.',
    'If abstract_storytelling_patterns are supplied, mirror only their high-level pacing/structure — never copy text.',
    'Return strict JSON with keys: title, hook, opening_beat, twist_or_revelation, ending_payoff, cliffhanger_or_cta, follow_up_opportunity, emotional_progression (string[]), scenes (array of 4-7 objects with title, duration_seconds, location, camera_direction, mood, emotional_beat, curiosity_loop, narration_direction, narration, dialogue, caption_text, visual_prompt, sfx_cue, character_ids, source_reference_ids, claim_category).',
  ].join(' ');

  const prompt = JSON.stringify({
    universe,
    valid_reference_ids: Array.from(validRefSet),
    scene_outline_seed: story.ai_development_draft?.scene_outline ?? null,
    controls: { tone, pacing, style, targetDurationSeconds, includeDialogue },
    abstract_storytelling_patterns: patterns.map((p) => ({
      name: p.name,
      archetype: p.archetype,
      abstract_principle: p.abstract_principle,
      how_to_apply: p.how_to_apply,
    })),
  });

  let response: GeminiJsonResponse<Record<string, unknown>>;
  try {
    response = await caller({
      systemInstruction,
      prompt,
      responseSchema: SCRIPT_DRAFT_SCHEMA,
      temperature: 0.65,
      maxOutputTokens: 4096,
      timeoutMs: 60_000,
      retryOnInvalidJson: true,
      env: options?.env,
      validate: validateScriptDraftResponse,
    });
  } catch (err) {
    // Never silently fall back to generic thriller templates!
    if (err instanceof GeminiClientError) {
      throw new ScriptAgentError(err.message, err.statusCode);
    }
    throw new ScriptAgentError(
      err instanceof Error ? err.message : 'AI script generation failed.',
      502,
    );
  }

  const flaggedCitations: string[] = [];
  const rawScenes = response.data.scenes as unknown[];
  const scenes = rawScenes
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .slice(0, 10)
    .map((s, idx) =>
      sanitizeScene(s, idx, story, validRefSet, validCharSet, tone, flaggedCitations),
    );

  const allText = scenes
    .map((s) => `${s.narration} ${s.dialogue.map((d) => d.line).join(' ')}`)
    .join(' ');
  const originalityCheck = checkTextOriginalityAgainstStudies(allText);
  const warnings: string[] = [];
  if (story.research_integration.linked_dossiers.length > 0) {
    warnings.push('Research references are title_and_abstract_only; verify claims before approval.');
  }
  if (!originalityCheck.is_original) {
    warnings.push(originalityCheck.note);
  }
  if (story.workflow_status !== 'approved') {
    warnings.push('Draft script saved inside Story Studio. Human ADMIN approval is still required before rendering/publishing.');
  }

  const now = new Date().toISOString();
  const prevRev = story.ai_script_draft?.revision ?? 0;
  const scriptDraft: AiScriptDraft = {
    id: `scrdraft-${randomUUID().slice(0, 10)}`,
    story_id: story.id,
    episode_id: episodeId,
    title: cleanStr(response.data.title, 200) || story.title,
    hook: cleanStr(response.data.hook, 500) || scenes[0]?.narration || '',
    opening_beat: cleanStr(response.data.opening_beat, 1000),
    twist_or_revelation:
      story.classification === 'documented_real'
        ? ''
        : cleanStr(response.data.twist_or_revelation, 1000),
    ending_payoff: cleanStr(response.data.ending_payoff, 1000),
    cliffhanger_or_cta: cleanStr(response.data.cliffhanger_or_cta, 500),
    follow_up_opportunity: cleanStr(response.data.follow_up_opportunity, 400),
    emotional_progression: Array.isArray(response.data.emotional_progression)
      ? response.data.emotional_progression.map((x) => cleanStr(x, 160)).filter(Boolean)
      : scenes.map((s) => `${s.scene_number}. ${s.emotional_beat}`),
    scenes,
    word_count: countWords(allText),
    estimated_duration_seconds: scenes.reduce((sum, s) => sum + s.duration_seconds, 0),
    tone,
    pacing,
    style,
    creator_pattern_ids_used: patternIds,
    flagged_citations: flaggedCitations,
    warnings,
    originality_check: originalityCheck,
    review_status: 'draft',
    review_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    is_ai_generated: true,
    provider: 'google-gemini-native-rest',
    model: response.model || GEMINI_NATIVE_DEFAULT_MODEL,
    revision: prevRev + 1,
    usage: {
      prompt_tokens: response.usageMetadata.promptTokenCount,
      output_tokens: response.usageMetadata.candidatesTokenCount,
      total_tokens: response.usageMetadata.totalTokenCount,
      latency_ms: response.latencyMs,
    },
    generated_at: now,
    updated_at: now,
  };

  story.ai_script_draft = scriptDraft;
  story.updated_at = now;
  const saved = await store.saveStory(story);

  logEvent({
    category: 'script',
    message: `Generated native Gemini script draft v${scriptDraft.revision} (${scenes.length} scenes, ${scriptDraft.word_count} words) for "${story.title}" via ${scriptDraft.model}.`,
    storyId: story.id,
    actor: options?.actor ?? null,
  });

  return { story: saved, scriptDraft };
}

export async function refineScriptSceneWithAi(
  storyId: string,
  sceneNumber: number,
  input: {
    instructions: unknown;
    actor?: StoryActor | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ story: StoryProject; scriptDraft: AiScriptDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new ScriptAgentError(`Story "${storyId}" not found.`, 404);
  }
  const existing = story.ai_script_draft;
  if (!existing) {
    throw new ScriptAgentError('No AI script draft exists yet.', 404);
  }
  const targetIdx = existing.scenes.findIndex((s) => s.scene_number === sceneNumber);
  if (targetIdx < 0) {
    throw new ScriptAgentError(`Scene ${sceneNumber} not found in script draft.`, 404);
  }
  const rawInstructions = typeof input.instructions === 'string' ? input.instructions.trim() : '';
  if (!rawInstructions) {
    throw new ScriptAgentError('Refinement instructions are required.', 400);
  }
  if (rawInstructions.length > MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH) {
    throw new ScriptAgentError(
      `Refinement instructions exceed the maximum length of ${MAX_SCRIPT_REFINEMENT_INSTRUCTION_LENGTH.toLocaleString()} characters (received ${rawInstructions.length.toLocaleString()}). Please shorten your instructions and try again.`,
      400,
    );
  }
  const instructions = rawInstructions;

  const validRefSet = getValidRefSet(story);
  const validCharSet = new Set(story.characters.map((c) => c.id));
  const caller = customScriptGeminiCallerForTests ?? generateGeminiJson;

  let response: GeminiJsonResponse<Record<string, unknown>>;
  try {
    response = await caller({
      systemInstruction:
        'Refine ONLY the target scene in this storytelling script. Keep continuity with neighboring scenes, never fabricate reference IDs, and return strict JSON for the single scene object.',
      prompt: JSON.stringify({
        story_classification: story.classification,
        valid_reference_ids: Array.from(validRefSet),
        previous_scene: existing.scenes[targetIdx - 1] ?? null,
        target_scene: existing.scenes[targetIdx],
        next_scene: existing.scenes[targetIdx + 1] ?? null,
        instructions,
      }),
      responseSchema: SCRIPT_SCENE_SCHEMA,
      temperature: 0.6,
      maxOutputTokens: 2048,
      timeoutMs: 60_000,
      retryOnInvalidJson: true,
      env: input.env,
      validate: validateRefinedSceneResponse,
    });
  } catch (err) {
    // Existing script draft MUST remain untouched whenever refinement fails
    if (err instanceof GeminiClientError) {
      throw new ScriptAgentError(err.message, err.statusCode);
    }
    throw new ScriptAgentError(
      err instanceof Error ? err.message : 'Scene refinement failed.',
      502,
    );
  }

  const flagged: string[] = [];
  const refinedScene = sanitizeScene(
    response.data,
    targetIdx,
    story,
    validRefSet,
    validCharSet,
    existing.tone,
    flagged,
  );

  const nextDraft: AiScriptDraft = structuredClone(existing);
  nextDraft.scenes[targetIdx] = refinedScene;
  const allText = nextDraft.scenes
    .map((s) => `${s.narration} ${s.dialogue.map((d) => d.line).join(' ')}`)
    .join(' ');
  nextDraft.word_count = countWords(allText);
  nextDraft.estimated_duration_seconds = nextDraft.scenes.reduce((sum, s) => sum + s.duration_seconds, 0);
  nextDraft.originality_check = checkTextOriginalityAgainstStudies(allText);
  nextDraft.flagged_citations = [...nextDraft.flagged_citations, ...flagged].slice(-20);
  nextDraft.revision += 1;
  nextDraft.review_status = 'draft';
  nextDraft.reviewed_by = null;
  nextDraft.reviewed_at = null;
  nextDraft.updated_at = new Date().toISOString();
  nextDraft.usage = {
    prompt_tokens: nextDraft.usage.prompt_tokens + response.usageMetadata.promptTokenCount,
    output_tokens: nextDraft.usage.output_tokens + response.usageMetadata.candidatesTokenCount,
    total_tokens: nextDraft.usage.total_tokens + response.usageMetadata.totalTokenCount,
    latency_ms: nextDraft.usage.latency_ms + response.latencyMs,
  };

  story.ai_script_draft = nextDraft;
  story.updated_at = nextDraft.updated_at;
  const saved = await store.saveStory(story);
  return { story: saved, scriptDraft: nextDraft };
}

export async function reviewScriptDraft(
  storyId: string,
  input: { status: unknown; reviewNotes?: unknown; actor: StoryActor },
): Promise<{ story: StoryProject; scriptDraft: AiScriptDraft }> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new ScriptAgentError(`Story "${storyId}" not found.`, 404);
  }
  const draft = story.ai_script_draft;
  if (!draft) {
    throw new ScriptAgentError('No AI script draft exists on this story.', 404);
  }
  const status = input.status === 'reviewed' ? 'reviewed' : input.status === 'draft' ? 'draft' : '';
  if (!status) throw new ScriptAgentError('Invalid status. Expected "draft" or "reviewed".', 400);
  const now = new Date().toISOString();
  draft.review_status = status;
  draft.review_notes = cleanStr(input.reviewNotes, 1000) || null;
  draft.reviewed_by = status === 'reviewed' ? { userId: input.actor.userId, role: input.actor.role } : null;
  draft.reviewed_at = status === 'reviewed' ? now : null;
  draft.updated_at = now;
  story.updated_at = now;
  const saved = await store.saveStory(story);
  return { story: saved, scriptDraft: draft };
}

export async function discardScriptDraft(storyId: string): Promise<StoryProject> {
  let story: StoryProject;
  try {
    story = await getStoryProject(storyId);
  } catch {
    throw new ScriptAgentError(`Story "${storyId}" not found.`, 404);
  }
  story.ai_script_draft = null;
  story.updated_at = new Date().toISOString();
  return store.saveStory(story);
}
