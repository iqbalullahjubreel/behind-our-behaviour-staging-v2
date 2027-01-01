import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';

interface OriginalityView {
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

interface StoryDevDraftView {
  id: string;
  review_status: 'draft' | 'reviewed';
  review_notes: string | null;
  tone: string;
  pacing: string;
  style: string;
  model: string;
  creator_pattern_ids_used?: string[];
  originality_check: OriginalityView;
  flagged_items: Array<{ section: string; text: string; reason: string }>;
  warnings: string[];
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
    world_description?: string;
    setting?: string;
    rules_and_constraints?: string[];
    themes?: string[];
    continuity_notes?: string[];
  };
  characters: Array<{
    temp_key: string;
    name: string;
    description: string;
    visual_appearance?: string;
    personality_traits?: string[];
    motivations?: string[];
    goals?: string[];
    history?: string;
    relationship_notes?: string[];
    continuity_constraints?: string[];
    is_fictionalized: boolean;
  }>;
  episodes: Array<{
    episode_number: number;
    title: string;
    summary: string;
    unresolved_plot_points: string[];
  }>;
  scene_outline: Array<{
    beat_number: number;
    title: string;
    summary: string;
    duration_seconds: number;
    claim_category: string;
    source_reference_ids: string[];
  }>;
  proposed_claims: Array<{
    id: string;
    claim_text: string;
    claim_category: string;
    reference_ids: string[];
    rationale: string;
  }>;
  refinement_history?: Array<{
    id: string;
    section: string;
    instructions: string;
    timestamp: string;
  }>;
  generated_at: string;
  updated_at: string;
}

interface ScriptDraftView {
  id: string;
  revision: number;
  title: string;
  hook: string;
  opening_beat: string;
  twist_or_revelation: string;
  ending_payoff: string;
  cliffhanger_or_cta: string;
  word_count: number;
  estimated_duration_seconds: number;
  tone: string;
  pacing: string;
  style: string;
  model: string;
  review_status: 'draft' | 'reviewed';
  flagged_citations: string[];
  warnings: string[];
  originality_check: OriginalityView;
  scenes: Array<{
    scene_number: number;
    title: string;
    duration_seconds: number;
    location: string;
    mood: string;
    narration: string;
    caption_text: string;
    visual_prompt: string;
    dialogue: Array<{ speaker: string; line: string; emotion: string }>;
    source_reference_ids: string[];
    claim_category: string;
  }>;
  generated_at: string;
  updated_at: string;
}

interface CreatorPatternOption {
  id: string;
  name: string;
  archetype: string;
  abstract_principle: string;
}

interface StoryAiStudioTabProps {
  storyId: string;
  storyClassification: 'fictional' | 'documented_real' | 'inspired_by_real_events';
  storyStructureType?: 'standalone' | 'series';
  workflowStatus: string;
  canWrite: boolean;
  aiDevelopmentDraft: StoryDevDraftView | null | undefined;
  aiScriptDraft: ScriptDraftView | null | undefined;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onStoryUpdated: (story: unknown) => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

const CLAIM_BADGE: Record<string, string> = {
  documented_fact: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  interpretation: 'bg-blue-50 text-blue-800 border-blue-200',
  hypothesis: 'bg-amber-50 text-amber-800 border-amber-200',
  creative_addition: 'bg-purple-50 text-purple-800 border-purple-200',
};

const APPLY_SECTION_OPTIONS = [
  { key: 'brief', label: 'Brief & Hook' },
  { key: 'bible', label: 'Story Bible' },
  { key: 'characters', label: 'Characters' },
  { key: 'episodes', label: 'Episodes' },
  { key: 'claims', label: 'Factual Claims' },
] as const;

const MAX_REFINEMENT_INSTRUCTION_LENGTH = 6_000;

export function StoryAiStudioTab({
  storyId,
  storyClassification,
  storyStructureType = 'standalone',
  workflowStatus,
  canWrite,
  aiDevelopmentDraft,
  aiScriptDraft,
  apiFetch,
  onStoryUpdated,
  onNotice,
  onError,
}: StoryAiStudioTabProps) {
  const isSectionEligible = useCallback(
    (key: string): boolean => {
      if (key === 'episodes') return storyStructureType === 'series';
      if (key === 'characters') return storyClassification !== 'documented_real';
      return true;
    },
    [storyClassification, storyStructureType],
  );

  const [tone, setTone] = useState('tense');
  const [pacing, setPacing] = useState<'slow-burn' | 'balanced' | 'fast-hook'>('balanced');
  const [style, setStyle] = useState(
    storyClassification === 'documented_real' ? 'investigative-doc' : 'faceless-thriller',
  );
  const [creatorDirection, setCreatorDirection] = useState('');
  const [targetDuration, setTargetDuration] = useState(60);
  const [includeDialogue, setIncludeDialogue] = useState(true);

  const [patterns, setPatterns] = useState<CreatorPatternOption[]>([]);
  const [selectedPatternIds, setSelectedPatternIds] = useState<string[]>([]);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [applySections, setApplySections] = useState<string[]>(() =>
    storyStructureType === 'series' ? ['brief', 'bible', 'episodes'] : ['brief', 'bible'],
  );
  const [ackDraftAi, setAckDraftAi] = useState(false);

  const [refineSection, setRefineSection] = useState('brief');
  const [refineInstructions, setRefineInstructions] = useState('');

  const [sceneRefineMap, setSceneRefineMap] = useState<Record<number, string>>({});

  useEffect(() => {
    setApplySections((prev) => prev.filter((key) => isSectionEligible(key)));
  }, [isSectionEligible]);

  const loadPatterns = useCallback(async () => {
    try {
      const res = await apiFetch('/api/creator-intelligence');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.patterns)) {
        setPatterns(data.patterns);
      }
    } catch {
      // Optional enrichment; silent fail keeps Story Studio usable
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadPatterns();
  }, [loadPatterns]);

  const togglePattern = (id: string) => {
    setSelectedPatternIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleApplySection = (key: string) => {
    if (!isSectionEligible(key)) return;
    setApplySections((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  };

  const handleDevelopStory = async () => {
    setBusyAction('develop');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/develop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tone,
          pacing,
          style,
          creatorDirection: creatorDirection.trim() || undefined,
          patternIds: selectedPatternIds.length > 0 ? selectedPatternIds : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Story development failed.');
      onStoryUpdated(data.story);
      setAckDraftAi(false);
      onNotice('Generated AI story development proposal. Review before applying any section.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Story development failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefineSection = async () => {
    const trimmed = refineInstructions.trim();
    if (!trimmed) {
      onError('Enter refinement instructions first.');
      return;
    }
    if (trimmed.length > MAX_REFINEMENT_INSTRUCTION_LENGTH) {
      onError(
        `Refinement instructions exceed the maximum length of ${MAX_REFINEMENT_INSTRUCTION_LENGTH.toLocaleString()} characters (${trimmed.length.toLocaleString()} entered). Please shorten them before refining.`,
      );
      return;
    }
    setBusyAction('refine');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/develop/refine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section: refineSection,
          instructions: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Section refinement failed.');
      onStoryUpdated(data.story);
      setRefineInstructions('');
      setAckDraftAi(false);
      onNotice(`Refined AI proposal section "${refineSection}" and reset status to draft.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Section refinement failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewDraft = async (status: 'draft' | 'reviewed') => {
    setBusyAction('review_dev');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/develop/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update draft review status.');
      onStoryUpdated(data.story);
      onNotice(`Marked AI story proposal as ${status}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update draft review status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyDraft = async () => {
    const eligibleSections = applySections.filter((key) => isSectionEligible(key));
    if (eligibleSections.length === 0) {
      onError('Select at least one eligible section to apply.');
      return;
    }
    setBusyAction('apply');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/develop/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sections: eligibleSections,
          acknowledgeDraftAi: ackDraftAi,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to apply AI story proposal.');
      onStoryUpdated(data.story);
      const appliedList = Array.isArray(data.applied_sections)
        ? data.applied_sections
        : eligibleSections;
      const warnings = Array.isArray(data.apply_warnings) ? data.apply_warnings : [];
      const warningSuffix =
        warnings.length > 0 ? ` Notes: ${warnings.join(' | ')}` : '';
      onNotice(
        appliedList.length > 0
          ? `Applied ${appliedList.join(', ')} to story. Any prior approval was invalidated for fresh review.${warningSuffix}`
          : `No sections were applied.${warningSuffix}`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to apply AI story proposal.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscardDraft = async () => {
    setBusyAction('discard_dev');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/develop`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to discard draft.');
      onStoryUpdated(data.story);
      onNotice('Discarded AI story development proposal.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to discard draft.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateScriptDraft = async () => {
    setBusyAction('script');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/script-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tone,
          pacing,
          style,
          targetDurationSeconds: targetDuration,
          includeDialogue,
          patternIds: selectedPatternIds.length > 0 ? selectedPatternIds : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Script draft generation failed.');
      onStoryUpdated(data.story);
      onNotice(
        `Generated ${data.scriptDraft?.scenes?.length ?? 0}-scene pre-approval AI script draft.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Script draft generation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefineScene = async (sceneNumber: number) => {
    const instructions = (sceneRefineMap[sceneNumber] || '').trim();
    if (!instructions) {
      onError(`Enter refinement instructions for scene ${sceneNumber}.`);
      return;
    }
    setBusyAction(`scene-${sceneNumber}`);
    try {
      const res = await apiFetch(
        `/api/stories/${encodeURIComponent(storyId)}/script-draft/scenes/${sceneNumber}/refine`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instructions }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Scene refinement failed.');
      onStoryUpdated(data.story);
      setSceneRefineMap((prev) => ({ ...prev, [sceneNumber]: '' }));
      onNotice(`Refined Scene ${sceneNumber} and reset script draft status to draft.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Scene refinement failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewScript = async (status: 'draft' | 'reviewed') => {
    setBusyAction('review_script');
    try {
      const res = await apiFetch(
        `/api/stories/${encodeURIComponent(storyId)}/script-draft/review`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update script review status.');
      onStoryUpdated(data.story);
      onNotice(`Marked AI script draft as ${status}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update script review status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscardScript = async () => {
    setBusyAction('discard_script');
    try {
      const res = await apiFetch(`/api/stories/${encodeURIComponent(storyId)}/script-draft`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to discard script draft.');
      onStoryUpdated(data.story);
      onNotice('Discarded AI script draft.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to discard script draft.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-amber-900">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">Human Review Gate Enforced</div>
            <p className="mt-0.5 text-[11px] leading-relaxed">
              AI Story Development and Script Planning save additive drafts inside this story using
              the verified native Gemini client. They never modify manual story sections without
              selective apply, never fabricate citations, and never bypass ADMIN approval (current
              story status: <span className="font-semibold uppercase">{workflowStatus}</span>).
            </p>
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 space-y-3">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-stone-700">Tone</span>
            <input
              type="text"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              className="w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
              placeholder="tense, reflective, urgent..."
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-stone-700">Pacing</span>
            <select
              value={pacing}
              onChange={(e) => setPacing(e.target.value as typeof pacing)}
              className="w-full rounded border border-stone-300 bg-white px-2 py-1.5 text-xs"
            >
              <option value="slow-burn">Slow Burn</option>
              <option value="balanced">Balanced</option>
              <option value="fast-hook">Fast Hook</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-stone-700">Storytelling Style</span>
            <select
              value={style}
              onChange={(e) => setStyle(e.target.value)}
              className="w-full rounded border border-stone-300 bg-white px-2 py-1.5 text-xs"
            >
              <option value="faceless-thriller">Faceless Thriller</option>
              <option value="intimate-drama">Intimate Drama</option>
              <option value="investigative-doc">Investigative Doc</option>
              <option value="campfire-suspense">Campfire Suspense</option>
              <option value="twist-noir">Twist Noir</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-stone-700">Target Script Duration (s)</span>
            <input
              type="number"
              min={15}
              max={180}
              value={targetDuration}
              onChange={(e) => setTargetDuration(Number(e.target.value) || 60)}
              className="w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
            />
          </label>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-[1fr_auto] items-end">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-stone-700">
              Creator Direction (optional)
            </span>
            <input
              type="text"
              value={creatorDirection}
              onChange={(e) => setCreatorDirection(e.target.value)}
              placeholder="Focus on emotional avoidance at midnight, keep ending grounded in research caveats..."
              className="w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 pb-2 text-[11px] text-stone-700">
            <input
              type="checkbox"
              checked={includeDialogue}
              onChange={(e) => setIncludeDialogue(e.target.checked)}
            />
            Include dialogue (non-documented_real)
          </label>
        </div>

        {patterns.length > 0 && (
          <div className="space-y-1.5 border-t border-stone-200 pt-2.5">
            <div className="text-[11px] font-medium text-stone-700">
              Apply Original Creator Intelligence Patterns (structure only — no copying)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {patterns.map((p) => {
                const active = selectedPatternIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => togglePattern(p.id)}
                    title={p.abstract_principle}
                    className={`rounded border px-2 py-1 text-[11px] transition ${
                      active
                        ? 'border-stone-900 bg-stone-900 text-white'
                        : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={!canWrite || busyAction !== null}
            onClick={() => void handleDevelopStory()}
            className="inline-flex items-center gap-1.5 rounded bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
          >
            {busyAction === 'develop' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Develop Story with AI
          </button>
          <button
            type="button"
            disabled={!canWrite || busyAction !== null}
            onClick={() => void handleGenerateScriptDraft()}
            className="inline-flex items-center gap-1.5 rounded border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-900 hover:bg-stone-100 disabled:opacity-50"
          >
            {busyAction === 'script' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            Generate Pre-Approval Script & Scenes
          </button>
        </div>
      </div>

      {/* AI Story Development Proposal */}
      <div className="rounded-lg border border-stone-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-stone-900">
              AI Story Development Proposal
            </h3>
            {aiDevelopmentDraft ? (
              <p className="text-[11px] text-stone-500">
                Model: {aiDevelopmentDraft.model} • Status:{' '}
                <span className="font-semibold uppercase text-stone-800">
                  {aiDevelopmentDraft.review_status}
                </span>{' '}
                • Originality:{' '}
                <span
                  className={
                    aiDevelopmentDraft.originality_check.is_original
                      ? 'font-medium text-emerald-700'
                      : 'font-medium text-red-700'
                  }
                >
                  {aiDevelopmentDraft.originality_check.is_original ? 'Passed' : 'Overlap Flagged'}
                </span>
              </p>
            ) : (
              <p className="text-[11px] text-stone-500">
                No AI story development proposal saved yet.
              </p>
            )}
          </div>
          {aiDevelopmentDraft && canWrite && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void handleReviewDraft(
                    aiDevelopmentDraft.review_status === 'reviewed' ? 'draft' : 'reviewed',
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-stone-300 px-2.5 py-1 text-[11px] font-medium hover:bg-stone-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                {aiDevelopmentDraft.review_status === 'reviewed' ? 'Reopen as Draft' : 'Mark Reviewed'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDiscardDraft()}
                className="inline-flex items-center gap-1 rounded border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" />
                Discard
              </button>
            </div>
          )}
        </div>

        {aiDevelopmentDraft && (
          <div className="space-y-3">
            {(aiDevelopmentDraft.flagged_items.length > 0 ||
              aiDevelopmentDraft.originality_check.flagged_overlaps.length > 0) && (
              <div className="rounded border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-800 space-y-1">
                <div className="flex items-center gap-1 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Integrity / Originality Flags
                </div>
                {aiDevelopmentDraft.flagged_items.map((item, i) => (
                  <div key={`fp-${i}`}>
                    • [{item.section}] {item.reason}: {item.text}
                  </div>
                ))}
                {aiDevelopmentDraft.originality_check.flagged_overlaps.map((ov, i) => (
                  <div key={`ow-${i}`}>
                    • Overlap ({ov.word_count} words) with {ov.creator_label}: &ldquo;{ov.matched_phrase}&rdquo;
                  </div>
                ))}
              </div>
            )}

            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded border border-stone-200 bg-stone-50 p-2.5 space-y-1">
                <div className="font-semibold text-stone-800">Proposed Brief & Hook</div>
                <div>
                  <span className="font-medium">Hook:</span>{' '}
                  {aiDevelopmentDraft.brief.opening_hook}
                </div>
                <div>
                  <span className="font-medium">Premise:</span>{' '}
                  {aiDevelopmentDraft.brief.premise}
                </div>
                <div>
                  <span className="font-medium">Conflict:</span>{' '}
                  {aiDevelopmentDraft.brief.central_conflict}
                </div>
                <div>
                  <span className="font-medium">Twist:</span>{' '}
                  {aiDevelopmentDraft.brief.major_revelations_or_twists}
                </div>
                <div>
                  <span className="font-medium">Ending:</span>{' '}
                  {aiDevelopmentDraft.brief.ending_and_payoff}
                </div>
              </div>
              <div className="rounded border border-stone-200 bg-stone-50 p-2.5 space-y-1.5">
                <div className="font-semibold text-stone-800">Proposed World & Characters</div>
                <div>
                  <div className="font-medium text-stone-800">World Description</div>
                  <p className="text-[11px] leading-relaxed text-stone-700">
                    {aiDevelopmentDraft.story_bible?.world_description?.trim() || '—'}
                  </p>
                </div>
                <div>
                  <span className="font-medium text-stone-800">Setting:</span>{' '}
                  <span className="text-stone-700">
                    {aiDevelopmentDraft.story_bible?.setting?.trim() || '—'}
                  </span>
                </div>
                <div>
                  <div className="font-medium text-stone-800">
                    World Rules &amp; Constraints
                    {Array.isArray(aiDevelopmentDraft.story_bible?.rules_and_constraints) &&
                    aiDevelopmentDraft.story_bible.rules_and_constraints.length > 0
                      ? ` (${aiDevelopmentDraft.story_bible.rules_and_constraints.length})`
                      : ''}
                  </div>
                  {Array.isArray(aiDevelopmentDraft.story_bible?.rules_and_constraints) &&
                  aiDevelopmentDraft.story_bible.rules_and_constraints.length > 0 ? (
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[11px] text-stone-700">
                      {aiDevelopmentDraft.story_bible.rules_and_constraints.map((rule, idx) => (
                        <li key={idx}>{rule}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="text-[11px] text-stone-500">—</div>
                  )}
                </div>
                <div>
                  <div className="font-medium text-stone-800">
                    Continuity Notes
                    {Array.isArray(aiDevelopmentDraft.story_bible?.continuity_notes) &&
                    aiDevelopmentDraft.story_bible.continuity_notes.length > 0
                      ? ` (${aiDevelopmentDraft.story_bible.continuity_notes.length})`
                      : ''}
                  </div>
                  {Array.isArray(aiDevelopmentDraft.story_bible?.continuity_notes) &&
                  aiDevelopmentDraft.story_bible.continuity_notes.length > 0 ? (
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[11px] text-stone-700">
                      {aiDevelopmentDraft.story_bible.continuity_notes.map((note, idx) => (
                        <li key={idx}>{note}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="text-[11px] text-stone-500">—</div>
                  )}
                </div>
                <div>
                  <span className="font-medium text-stone-800">Themes:</span>{' '}
                  <span className="text-stone-700">
                    {Array.isArray(aiDevelopmentDraft.story_bible?.themes) &&
                    aiDevelopmentDraft.story_bible.themes.length > 0
                      ? aiDevelopmentDraft.story_bible.themes.join(', ')
                      : '—'}
                  </span>
                </div>
                <div className="pt-1 font-medium text-stone-800">
                  Characters ({aiDevelopmentDraft.characters.length}):
                </div>
                {aiDevelopmentDraft.characters.length === 0 ? (
                  <div className="text-[11px] text-stone-500">—</div>
                ) : (
                  <div className="space-y-2">
                    {aiDevelopmentDraft.characters.map((ch, idx) => {
                      const traits = Array.isArray(ch.personality_traits)
                        ? ch.personality_traits.map((t) => t.trim()).filter(Boolean)
                        : [];
                      const motivations = Array.isArray(ch.motivations)
                        ? ch.motivations.map((m) => m.trim()).filter(Boolean)
                        : [];
                      const goals = Array.isArray(ch.goals)
                        ? ch.goals.map((g) => g.trim()).filter(Boolean)
                        : [];
                      const relationships = Array.isArray(ch.relationship_notes)
                        ? ch.relationship_notes.map((r) => r.trim()).filter(Boolean)
                        : [];
                      const constraints = Array.isArray(ch.continuity_constraints)
                        ? ch.continuity_constraints.map((c) => c.trim()).filter(Boolean)
                        : [];
                      const description = ch.description?.trim() || '—';
                      const visualAppearance = ch.visual_appearance?.trim() || '—';
                      const history = ch.history?.trim() || '—';

                      return (
                        <div
                          key={ch.temp_key || `${ch.name}-${idx}`}
                          className="rounded border border-stone-200 bg-white p-2.5 space-y-1.5 text-[11px]"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                            <span className="font-semibold text-stone-900">{ch.name}</span>
                            {ch.is_fictionalized && (
                              <span className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                Fictionalized
                              </span>
                            )}
                          </div>
                          <p className="leading-relaxed text-stone-700">{description}</p>

                          <div>
                            <div className="font-medium text-stone-800">Visual Appearance</div>
                            <p className="leading-relaxed text-stone-700">{visualAppearance}</p>
                          </div>

                          <div>
                            <span className="font-medium text-stone-800">Personality Traits:</span>{' '}
                            <span className="text-stone-700">
                              {traits.length > 0 ? traits.join(', ') : '—'}
                            </span>
                          </div>

                          <div>
                            <div className="font-medium text-stone-800">History</div>
                            <p className="leading-relaxed text-stone-700">{history}</p>
                          </div>

                          <div>
                            <div className="font-medium text-stone-800">
                              Motivations{motivations.length > 0 ? ` (${motivations.length})` : ''}
                            </div>
                            {motivations.length > 0 ? (
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-stone-700">
                                {motivations.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-stone-500">—</div>
                            )}
                          </div>

                          <div>
                            <div className="font-medium text-stone-800">
                              Goals{goals.length > 0 ? ` (${goals.length})` : ''}
                            </div>
                            {goals.length > 0 ? (
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-stone-700">
                                {goals.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-stone-500">—</div>
                            )}
                          </div>

                          <div>
                            <div className="font-medium text-stone-800">
                              Relationship Notes
                              {relationships.length > 0 ? ` (${relationships.length})` : ''}
                            </div>
                            {relationships.length > 0 ? (
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-stone-700">
                                {relationships.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-stone-500">—</div>
                            )}
                          </div>

                          <div>
                            <div className="font-medium text-stone-800">
                              Continuity Constraints
                              {constraints.length > 0 ? ` (${constraints.length})` : ''}
                            </div>
                            {constraints.length > 0 ? (
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-stone-700">
                                {constraints.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-stone-500">—</div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="pt-1 font-medium">
                  Episodes ({aiDevelopmentDraft.episodes.length}):
                </div>
                {aiDevelopmentDraft.episodes.map((ep, idx) => (
                  <div key={idx} className="text-[11px] text-stone-700">
                    • Ep {ep.episode_number}: <span className="font-semibold">{ep.title}</span> —{' '}
                    {ep.summary}
                  </div>
                ))}
              </div>
            </div>

            {aiDevelopmentDraft.proposed_claims.length > 0 && (
              <div className="rounded border border-stone-200 p-2.5 space-y-1.5">
                <div className="font-semibold text-stone-800">
                  Proposed Claims ({aiDevelopmentDraft.proposed_claims.length})
                </div>
                <div className="space-y-1">
                  {aiDevelopmentDraft.proposed_claims.map((c, idx) => (
                    <div key={idx} className="flex flex-wrap items-start gap-2 text-[11px]">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-medium ${
                          CLAIM_BADGE[c.claim_category] || 'bg-stone-100 text-stone-700'
                        }`}
                      >
                        {c.claim_category}
                      </span>
                      <span className="flex-1 text-stone-800">{c.claim_text}</span>
                      {c.reference_ids.length > 0 && (
                        <span className="text-stone-500">refs: {c.reference_ids.join(', ')}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {aiDevelopmentDraft.warnings.length > 0 && (
              <div className="rounded border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-700">
                <span className="font-semibold">Warnings & Caveats:</span>{' '}
                {aiDevelopmentDraft.warnings.join(' • ')}
              </div>
            )}

            {canWrite && (
              <div className="grid gap-3 md:grid-cols-2 border-t border-stone-200 pt-3">
                {/* Targeted Section Refinement */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-stone-800">Refine One Section</div>
                    <select
                      aria-label="Section to refine"
                      value={refineSection}
                      onChange={(e) => setRefineSection(e.target.value)}
                      className="rounded border border-stone-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="brief">Brief</option>
                      <option value="bible">Bible</option>
                      <option value="characters">Characters</option>
                      <option value="episodes">Episodes</option>
                      <option value="scene_outline">Scene Outline</option>
                      <option value="claims">Claims</option>
                    </select>
                  </div>
                  <textarea
                    rows={4}
                    aria-label="Refinement instructions"
                    value={refineInstructions}
                    onChange={(e) => setRefineInstructions(e.target.value)}
                    placeholder="Enter detailed refinement instructions (up to 6,000 characters)..."
                    className={`w-full rounded border bg-white px-2.5 py-1.5 text-xs leading-relaxed ${
                      refineInstructions.trim().length > MAX_REFINEMENT_INSTRUCTION_LENGTH
                        ? 'border-red-400 focus:border-red-500 focus:outline-none'
                        : 'border-stone-300'
                    }`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`text-[11px] ${
                        refineInstructions.trim().length > MAX_REFINEMENT_INSTRUCTION_LENGTH
                          ? 'font-medium text-red-700'
                          : 'text-stone-500'
                      }`}
                    >
                      {refineInstructions.trim().length.toLocaleString()} /{' '}
                      {MAX_REFINEMENT_INSTRUCTION_LENGTH.toLocaleString()} characters
                      {refineInstructions.trim().length > MAX_REFINEMENT_INSTRUCTION_LENGTH
                        ? ' — exceeds limit'
                        : ''}
                    </span>
                    <button
                      type="button"
                      disabled={
                        busyAction !== null ||
                        refineInstructions.trim().length === 0 ||
                        refineInstructions.trim().length > MAX_REFINEMENT_INSTRUCTION_LENGTH
                      }
                      onClick={() => void handleRefineSection()}
                      className="inline-flex items-center gap-1 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-stone-100 disabled:opacity-50"
                    >
                      {busyAction === 'refine' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Refine
                    </button>
                  </div>
                </div>

                {/* Selective Apply */}
                <div className="space-y-2">
                  <div className="font-semibold text-stone-800">
                    Selectively Apply to Story Record
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {APPLY_SECTION_OPTIONS.map((opt) => {
                      const eligible = isSectionEligible(opt.key);
                      const hint =
                        opt.key === 'episodes' && !eligible
                          ? ' (series only)'
                          : opt.key === 'characters' && !eligible
                            ? ' (disallowed for documented_real)'
                            : '';
                      return (
                        <label
                          key={opt.key}
                          className={`inline-flex items-center gap-1 text-[11px] ${
                            eligible ? 'text-stone-700' : 'text-stone-400 cursor-not-allowed'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={!eligible}
                            checked={eligible && applySections.includes(opt.key)}
                            onChange={() => toggleApplySection(opt.key)}
                          />
                          <span>
                            {opt.label}
                            {hint}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {aiDevelopmentDraft.review_status !== 'reviewed' && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-800">
                      <input
                        type="checkbox"
                        checked={ackDraftAi}
                        onChange={(e) => setAckDraftAi(e.target.checked)}
                      />
                      I acknowledge this AI proposal is still unreviewed draft content.
                    </label>
                  )}
                  <div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleApplyDraft()}
                      className="inline-flex items-center gap-1.5 rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {busyAction === 'apply' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5" />
                      )}
                      Apply Selected Sections
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pre-approval AI Script & Scene Planner */}
      <div className="rounded-lg border border-stone-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-stone-900">
              Pre-Approval AI Script & Scene Plan
            </h3>
            {aiScriptDraft ? (
              <p className="text-[11px] text-stone-500">
                Rev {aiScriptDraft.revision} • {aiScriptDraft.scenes.length} scene(s) •{' '}
                {aiScriptDraft.estimated_duration_seconds}s • {aiScriptDraft.word_count} words •
                Status:{' '}
                <span className="font-semibold uppercase text-stone-800">
                  {aiScriptDraft.review_status}
                </span>
              </p>
            ) : (
              <p className="text-[11px] text-stone-500">
                Generate a draft script before formal ADMIN approval. Production rendering remains
                gated on ADMIN approval.
              </p>
            )}
          </div>
          {aiScriptDraft && canWrite && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void handleReviewScript(
                    aiScriptDraft.review_status === 'reviewed' ? 'draft' : 'reviewed',
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-stone-300 px-2.5 py-1 text-[11px] font-medium hover:bg-stone-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                {aiScriptDraft.review_status === 'reviewed' ? 'Reopen Draft' : 'Mark Reviewed'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDiscardScript()}
                className="inline-flex items-center gap-1 rounded border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" />
                Discard
              </button>
            </div>
          )}
        </div>

        {aiScriptDraft && (
          <div className="space-y-2.5">
            {(aiScriptDraft.flagged_citations.length > 0 ||
              aiScriptDraft.warnings.length > 0 ||
              aiScriptDraft.originality_check.flagged_overlaps.length > 0) && (
              <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900 space-y-1">
                {aiScriptDraft.flagged_citations.map((f, i) => (
                  <div key={`fc-${i}`}>• Flagged citation: {f}</div>
                ))}
                {aiScriptDraft.warnings.map((w, i) => (
                  <div key={`sw-${i}`}>• {w}</div>
                ))}
                {aiScriptDraft.originality_check.flagged_overlaps.map((ov, i) => (
                  <div key={`sow-${i}`}>
                    • Overlap ({ov.word_count} words) with {ov.creator_label}: &ldquo;{ov.matched_phrase}&rdquo;
                  </div>
                ))}
              </div>
            )}

            <div className="rounded border border-stone-200 bg-stone-50 p-2.5 text-[11px] space-y-1">
              <div>
                <span className="font-semibold">Hook:</span> {aiScriptDraft.hook}
              </div>
              <div>
                <span className="font-semibold">Payoff:</span> {aiScriptDraft.ending_payoff}
              </div>
            </div>

            <div className="space-y-2">
              {aiScriptDraft.scenes.map((scene) => (
                <div
                  key={scene.scene_number}
                  className="rounded border border-stone-200 bg-white p-3 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-stone-900">
                      Scene {scene.scene_number}: {scene.title} ({scene.duration_seconds}s)
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-medium ${
                          CLAIM_BADGE[scene.claim_category] || 'bg-stone-100 text-stone-700'
                        }`}
                      >
                        {scene.claim_category}
                      </span>
                      {scene.source_reference_ids.length > 0 && (
                        <span className="text-stone-500">
                          refs: {scene.source_reference_ids.join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-stone-800">{scene.narration}</div>
                  {scene.dialogue.length > 0 && (
                    <div className="space-y-0.5 border-l-2 border-stone-200 pl-2 text-[11px] text-stone-700">
                      {scene.dialogue.map((d, idx) => (
                        <div key={idx}>
                          <span className="font-semibold">{d.speaker}</span> ({d.emotion}): &ldquo;
                          {d.line}&rdquo;
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="text-[11px] text-stone-500">
                    <span className="font-medium">Visual:</span> {scene.visual_prompt}
                  </div>
                  {canWrite && (
                    <div className="flex gap-2 pt-1">
                      <input
                        type="text"
                        value={sceneRefineMap[scene.scene_number] ?? ''}
                        onChange={(e) =>
                          setSceneRefineMap((prev) => ({
                            ...prev,
                            [scene.scene_number]: e.target.value,
                          }))
                        }
                        placeholder={`Refine scene ${scene.scene_number} (e.g., sharpen pacing, simplify caption)...`}
                        className="flex-1 rounded border border-stone-300 px-2 py-1 text-[11px]"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleRefineScene(scene.scene_number)}
                        className="inline-flex items-center gap-1 rounded border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-medium hover:bg-stone-100 disabled:opacity-50"
                      >
                        {busyAction === `scene-${scene.scene_number}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Refine Scene
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
