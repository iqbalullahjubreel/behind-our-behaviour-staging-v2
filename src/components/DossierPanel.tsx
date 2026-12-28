import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  Clapperboard,
  ClipboardList,
  ExternalLink,
  FileText,
  HelpCircle,
  Lightbulb,
  Loader2,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';

type DossierReviewStatus = 'draft' | 'reviewed';
type EvidenceQualityRating = 'insufficient' | 'preliminary_abstract_only' | 'limited_mixed';
type VerificationStatus =
  | 'verified_source_excerpt'
  | 'human_review_required'
  | 'title_only'
  | 'flagged_unsupported';
type EvidenceScope = 'abstract_excerpt' | 'title_only';
type ExcerptCategory =
  | 'result_candidate'
  | 'background_or_context'
  | 'objective_or_aim'
  | 'methodology'
  | 'unclassified'
  | 'title_only';

interface DossierActor {
  userId: string;
  role: string;
}

interface DossierReference {
  reference_id: string;
  paper_id: string;
  title: string;
  authors: string[];
  publication_year: number | null;
  publication_name: string | null;
  doi: string | null;
  source_url: string | null;
  screening_status: 'pending' | 'relevant' | 'uncertain' | 'irrelevant';
  relevance_score: number | null;
  evaluator_version: string | null;
  has_abstract: boolean;
  abstract_length: number;
  evidence_level: 'abstract_available' | 'short_abstract' | 'missing_abstract';
  provider: string | null;
  citation_label: string;
}

interface DossierFinding {
  id: string;
  claim_type: 'reported_finding' | 'unclassified_abstract_excerpt' | 'title_only_evidence';
  excerpt_category: ExcerptCategory;
  classification_reason: string;
  verification_status: VerificationStatus;
  source_scope: EvidenceScope;
  statement: string;
  excerpt: string;
  matched_concepts: string[];
  supporting_paper_ids: string[];
  reference_ids: string[];
  note: string;
}

interface DossierInterpretation {
  id: string;
  claim_type: 'interpretation';
  verification_status: 'human_review_required';
  concept_key: string;
  statement: string;
  supporting_paper_ids: string[];
  reference_ids: string[];
  caveat: string;
}

interface DossierMethodEntry {
  id: string;
  paper_id: string;
  reference_id: string;
  source_scope: EvidenceScope;
  method_labels: string[];
  documented_excerpt: string;
  caveat: string;
}

interface DossierLimitationEntry {
  id: string;
  paper_id: string;
  reference_id: string;
  source_scope: EvidenceScope;
  limitation_signals: string[];
  documented_excerpt: string;
  note: string;
}

interface DossierAgreementGroup {
  id: string;
  concept_key: string;
  summary: string;
  supporting_paper_ids: string[];
  reference_ids: string[];
  caveat: string;
}

interface DossierDisagreementEntry {
  id: string;
  kind: 'explicit_tension_in_abstract' | 'cross_study_contrast' | 'evidence_asymmetry';
  summary: string;
  concept_keys: string[];
  supporting_paper_ids: string[];
  reference_ids: string[];
  excerpts: Array<{ paper_id: string; reference_id: string; text: string }>;
  requires_full_text_check: true;
}

interface DossierStoryAngle {
  id: string;
  claim_type: 'story_hypothesis';
  title: string;
  hook_question: string;
  rationale: string;
  evidence_strength: 'moderate_abstract' | 'limited_abstract' | 'insufficient';
  established_fact: false;
  requires_investigation: true;
  supporting_paper_ids: string[];
  reference_ids: string[];
  caveat: string;
}

interface DossierEvidenceGap {
  id: string;
  gap_type: string;
  severity: 'info' | 'warning' | 'high';
  message: string;
  affected_paper_ids: string[];
  reference_ids: string[];
}

interface UnsupportedClaimFlag {
  id: string;
  claim_text: string;
  cited_paper_ids: string[];
  status: 'flagged_unsupported';
  check_method: 'preliminary_lexical_screening';
  scientifically_verified: false;
  requires_human_verification: true;
  reason: string;
}

interface ClaimValidationResult {
  id: string;
  claim_text: string;
  cited_paper_ids: string[];
  status: 'flagged_unsupported' | 'preliminary_lexical_match_requires_human_review';
  check_method: 'preliminary_lexical_screening';
  scientifically_verified: false;
  requires_human_verification: true;
  matched_terms: string[];
  reason: string;
}

interface DossierTraceabilitySummary {
  total_claims_checked: number;
  verified_claims: number;
  human_review_required_claims: number;
  title_only_claims: number;
  preliminary_lexical_matches: number;
  flagged_unsupported_claims: number;
  validation_method: 'preliminary_lexical_screening_not_semantic_verification';
  all_supported_claims_have_references: boolean;
}

interface DossierCounts {
  papers_considered: number;
  screened_relevant: number;
  screened_uncertain: number;
  screened_irrelevant: number;
  screened_pending: number;
  papers_with_abstract: number;
  papers_missing_abstract: number;
  papers_short_abstract: number;
  findings_count: number;
  unclassified_excerpts_count: number;
  title_only_records_count: number;
  methods_documented_count: number;
  limitations_documented_count: number;
  agreements_count: number;
  disagreements_count: number;
  story_angles_count: number;
  evidence_gaps_count: number;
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
  provider: string;
  model: string;
  model_version: string | null;
  is_ai_generated: true;
  evidence_scope: 'title_and_abstract_only';
  disclaimer: string;
  generated_at: string;
  created_by: DossierActor | null;
  review_status: DossierReviewStatus;
  review_notes: string | null;
  reviewed_by: DossierActor | null;
  reviewed_at: string | null;
  validation_status: 'validated' | 'validated_with_warnings' | 'flagged_weak_corpus';
  validation_summary: {
    total_claims_checked: number;
    valid_cited_claims: number;
    rejected_or_flagged_claims: number;
    invalid_reference_ids_removed: string[];
    corpus_warnings: string[];
  };
  usage: {
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    call_count: number;
    batch_count: number;
    total_latency_ms: number;
  };
  corpus_assessment: {
    status: 'aligned' | 'mixed' | 'mismatched' | 'insufficient';
    total_papers: number;
    relevant_count: number;
    borderline_count: number;
    off_topic_count: number;
    title_only_count: number;
    mismatch_ratio: number;
    warnings: string[];
  };
  executive_summary: string;
  supported_findings: Array<{
    id: string;
    claim_category: 'supported_finding' | 'interpretation';
    statement: string;
    reference_ids: string[];
    confidence: number;
    caveat: string;
  }>;
  interpretations: Array<{
    id: string;
    claim_category: 'supported_finding' | 'interpretation';
    statement: string;
    reference_ids: string[];
    confidence: number;
    caveat: string;
  }>;
  paper_appraisals: Array<{
    reference_id: string;
    paper_id: string;
    title: string;
    evidence_scope: 'abstract_only' | 'title_only';
    relevance_score: number;
    relevance_verdict: 'relevant' | 'borderline' | 'off_topic';
    relevance_rationale: string;
    research_design: string;
    population: string;
    key_findings: string[];
    evidence_strength: 'moderate_abstract' | 'limited_abstract' | 'title_only' | 'weak';
    limitations: string[];
    mechanisms: string[];
    confidence: number;
  }>;
  mechanisms_and_patterns: Array<{
    id: string;
    name: string;
    description: string;
    claim_category: 'supported_finding' | 'interpretation' | 'hypothesis';
    reference_ids: string[];
    confidence: number;
    caveat: string;
  }>;
  synthesis: {
    agreements: Array<{
      id: string;
      theme: string;
      summary: string;
      claim_category: 'supported_finding' | 'interpretation';
      reference_ids: string[];
      confidence: number;
    }>;
    contradictions: Array<{
      id: string;
      issue: string;
      summary: string;
      claim_category: 'supported_finding' | 'interpretation';
      reference_ids: string[];
      possible_reason: string;
    }>;
    research_gaps: Array<{
      id: string;
      gap: string;
      why_it_matters: string;
      severity: 'high' | 'medium' | 'low';
      reference_ids: string[];
    }>;
  };
  story_angles: Array<{
    id: string;
    claim_category: 'hypothesis' | 'creative_addition';
    title: string;
    hook: string;
    central_tension: string;
    psychological_mechanisms: string[];
    evidence_caveats: string;
    reference_ids: string[];
    evidence_strength: 'moderate_abstract' | 'limited_abstract' | 'title_only' | 'weak';
  }>;
  flagged_claims: Array<{
    section: string;
    claim_text: string;
    reason: string;
    invalid_reference_ids: string[];
  }>;
}

export interface ResearchDossier {
  id: string;
  content_id: string;
  topic: string;
  canonical_topic?: string;
  queue_topic?: string;
  topic_identity_source?: 'research_profile' | 'queue_topic';
  topic_mismatch_detected?: boolean;
  topic_profile_id: string;
  topic_profile_display_name: string;
  extractor_version: string;
  is_ai_generated: false;
  extraction_disclaimer: string;
  evidence_scope: 'title_and_abstract_only';
  evidence_quality_rating: EvidenceQualityRating;
  review_status: DossierReviewStatus;
  review_notes: string | null;
  created_by: DossierActor | null;
  reviewed_by: DossierActor | null;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  counts: DossierCounts;
  references: DossierReference[];
  findings: DossierFinding[];
  interpretations: DossierInterpretation[];
  methods: DossierMethodEntry[];
  limitations: DossierLimitationEntry[];
  agreements: DossierAgreementGroup[];
  disagreements: DossierDisagreementEntry[];
  story_angles: DossierStoryAngle[];
  evidence_gaps: DossierEvidenceGap[];
  unsupported_claims: UnsupportedClaimFlag[];
  claim_validation_results?: ClaimValidationResult[];
  traceability: DossierTraceabilitySummary;
  ai_research_brief?: AiResearchBrief | null;
}

type DossierTab =
  | 'ai_brief'
  | 'findings'
  | 'interpretations'
  | 'methods'
  | 'consensus'
  | 'angles'
  | 'gaps'
  | 'references';

interface DossierPanelProps {
  contentId: string;
  profileId: string;
  canWrite: boolean;
  canCreateStory?: boolean;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onNotice: (message: string, tone?: 'success' | 'warning') => void;
  onError: (message: string) => void;
  onStoryCreated?: (story: { id: string; title: string }) => void;
}

export function DossierPanel({
  contentId,
  profileId,
  canWrite,
  canCreateStory = false,
  apiFetch,
  onNotice,
  onError,
  onStoryCreated,
}: DossierPanelProps) {
  const [dossiers, setDossiers] = useState<ResearchDossier[]>([]);
  const [selectedDossierId, setSelectedDossierId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [savingReview, setSavingReview] = useState(false);
  const [savingAiReview, setSavingAiReview] = useState(false);
  const [activeTab, setActiveTab] = useState<DossierTab>('findings');
  const [highlightedRefId, setHighlightedRefId] = useState<string | null>(null);
  const [reviewNotesDraft, setReviewNotesDraft] = useState('');
  const [aiReviewNotesDraft, setAiReviewNotesDraft] = useState('');
  const [previewAngleId, setPreviewAngleId] = useState<string | null>(null);
  const [acknowledgeDraftBrief, setAcknowledgeDraftBrief] = useState(false);
  const [creatingStory, setCreatingStory] = useState(false);
  const [createStoryError, setCreateStoryError] = useState<string | null>(null);

  const loadDossiers = useCallback(
    async (preferredId?: string) => {
      if (!contentId) {
        setDossiers([]);
        setSelectedDossierId('');
        return;
      }
      setLoading(true);
      try {
        const res = await apiFetch(`/api/dossiers?contentId=${encodeURIComponent(contentId)}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Unable to load research dossiers.');
        }
        const list: ResearchDossier[] = Array.isArray(data.dossiers) ? data.dossiers : [];
        setDossiers(list);
        setSelectedDossierId((prev) => {
          if (preferredId && list.some((d) => d.id === preferredId)) return preferredId;
          if (prev && list.some((d) => d.id === prev)) return prev;
          return list[0]?.id ?? '';
        });
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Unable to load research dossiers.');
      } finally {
        setLoading(false);
      }
    },
    [apiFetch, contentId, onError],
  );

  useEffect(() => {
    void loadDossiers();
  }, [loadDossiers]);

  const activeDossier = useMemo(
    () => dossiers.find((d) => d.id === selectedDossierId) ?? dossiers[0] ?? null,
    [dossiers, selectedDossierId],
  );

  useEffect(() => {
    setReviewNotesDraft(activeDossier?.review_notes ?? '');
    setAiReviewNotesDraft(activeDossier?.ai_research_brief?.review_notes ?? '');
    setHighlightedRefId(null);
  }, [activeDossier?.id, activeDossier?.review_notes, activeDossier?.ai_research_brief?.review_notes]);

  const referenceMap = useMemo(() => {
    const map = new Map<string, DossierReference>();
    for (const ref of activeDossier?.references ?? []) {
      map.set(ref.reference_id, ref);
    }
    return map;
  }, [activeDossier]);

  async function handleGenerateDossier() {
    if (!contentId || !canWrite) return;
    setGenerating(true);
    try {
      const res = await apiFetch('/api/dossiers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentId,
          profileId: profileId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate research dossier.');
      }
      const created = data as ResearchDossier;
      setDossiers((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      setSelectedDossierId(created.id);
      setActiveTab('findings');
      onNotice(
        `Generated draft research dossier #${created.id.slice(0, 8)} (${created.counts.papers_considered} papers, ${created.counts.findings_count} findings, ${created.counts.story_angles_count} story hypotheses).`,
        created.evidence_quality_rating === 'insufficient' ? 'warning' : 'success',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to generate research dossier.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleUpdateReview(nextStatus: DossierReviewStatus) {
    if (!activeDossier || !canWrite) return;
    setSavingReview(true);
    try {
      const res = await apiFetch(`/api/dossiers/${encodeURIComponent(activeDossier.id)}/review`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          reviewNotes: reviewNotesDraft.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update dossier review status.');
      }
      const updated = data as ResearchDossier;
      setDossiers((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      onNotice(
        nextStatus === 'reviewed'
          ? `Marked dossier #${updated.id.slice(0, 8)} as reviewed.`
          : `Returned dossier #${updated.id.slice(0, 8)} to draft.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update dossier review status.');
    } finally {
      setSavingReview(false);
    }
  }

  async function handleRunAiAnalysis() {
    if (!activeDossier || !canWrite || analyzingAi) return;
    setAnalyzingAi(true);
    try {
      const res = await apiFetch(
        `/api/dossiers/${encodeURIComponent(activeDossier.id)}/analyze`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        const suffix = data.deterministicDossierPreserved
          ? ' Your deterministic dossier was preserved unchanged.'
          : '';
        throw new Error(`${data.error || 'AI research analysis failed.'}${suffix}`);
      }
      const updated = data as ResearchDossier;
      setDossiers((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      setActiveTab('ai_brief');
      const brief = updated.ai_research_brief;
      if (brief) {
        onNotice(
          `AI research brief generated via ${brief.model} (${brief.paper_appraisals.length} papers appraised, ${brief.story_angles.length} story angles, status: ${brief.validation_status.replace(/_/g, ' ')}).`,
          brief.validation_status === 'validated' ? 'success' : 'warning',
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'AI research analysis failed.');
    } finally {
      setAnalyzingAi(false);
    }
  }

  async function handleUpdateAiBriefReview(nextStatus: DossierReviewStatus) {
    if (!activeDossier?.ai_research_brief || !canWrite) return;
    setSavingAiReview(true);
    try {
      const res = await apiFetch(
        `/api/dossiers/${encodeURIComponent(activeDossier.id)}/ai-brief/review`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: nextStatus,
            reviewNotes: aiReviewNotesDraft.trim() || undefined,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update AI brief review status.');
      }
      const updated = data as ResearchDossier;
      setDossiers((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      onNotice(
        nextStatus === 'reviewed'
          ? `Marked AI research brief on #${updated.id.slice(0, 8)} as reviewed.`
          : `Returned AI research brief on #${updated.id.slice(0, 8)} to draft.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update AI brief review status.');
    } finally {
      setSavingAiReview(false);
    }
  }

  function openStoryPreview(angleId: string) {
    setPreviewAngleId(angleId);
    setAcknowledgeDraftBrief(false);
    setCreateStoryError(null);
  }

  function closeStoryPreview() {
    if (creatingStory) return;
    setPreviewAngleId(null);
    setAcknowledgeDraftBrief(false);
    setCreateStoryError(null);
  }

  async function handleCreateStoryDraft() {
    if (!activeDossier?.ai_research_brief || !previewAngleId || !canCreateStory || creatingStory) {
      return;
    }
    const brief = activeDossier.ai_research_brief;
    if (brief.review_status === 'draft' && !acknowledgeDraftBrief) {
      setCreateStoryError(
        'Please explicitly acknowledge that this AI Research Brief is still in draft (unreviewed) status before creating the story draft.',
      );
      return;
    }
    setCreatingStory(true);
    setCreateStoryError(null);
    try {
      const res = await apiFetch('/api/stories/from-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dossierId: activeDossier.id,
          angleId: previewAngleId,
          acknowledgeDraftBrief: brief.review_status === 'draft' ? acknowledgeDraftBrief : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to create story draft from research angle.');
      }
      const createdId = typeof data.id === 'string' ? data.id : '';
      const createdTitle = typeof data.title === 'string' ? data.title : 'Story Draft';
      setPreviewAngleId(null);
      setAcknowledgeDraftBrief(false);
      setCreateStoryError(null);
      onNotice(
        `Created Story Studio draft "${createdTitle}" (inspired_by_real_events, draft) from AI brief ${brief.id.slice(0, 8)} (${brief.review_status}).`,
        brief.review_status === 'draft' ? 'warning' : 'success',
      );
      if (onStoryCreated && createdId) {
        onStoryCreated({ id: createdId, title: createdTitle });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create story draft.';
      setCreateStoryError(msg);
      onError(msg);
    } finally {
      setCreatingStory(false);
    }
  }

  function jumpToReference(refId: string) {
    setHighlightedRefId(refId);
    setActiveTab('references');
  }

  function renderRefBadges(refIds: string[]) {
    if (!refIds.length) {
      return <span className="text-[11px] italic text-stone-400">No linked reference</span>;
    }
    return (
      <div className="flex flex-wrap items-center gap-1">
        {refIds.map((refId) => {
          const ref = referenceMap.get(refId);
          return (
            <button
              key={refId}
              type="button"
              title={ref ? `${ref.citation_label}: ${ref.title}` : refId}
              onClick={() => jumpToReference(refId)}
              className="rounded border border-stone-300 bg-stone-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-700 hover:border-stone-500 hover:bg-stone-200"
            >
              [{refId}]
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <section className="rounded-lg border border-stone-200 bg-white">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-stone-200 px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList className="h-4 w-4 text-stone-700" />
          <h2 className="text-sm font-semibold text-stone-900">Research Dossier</h2>
          <span className="rounded border border-stone-300 bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
            Deterministic Extraction (Not AI)
          </span>
          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
            Title &amp; Abstract Only
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDossiers()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-stone-300 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleGenerateDossier()}
            disabled={!canWrite || !contentId || generating}
            className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            Generate Draft Dossier
          </button>
          {activeDossier && (
            <button
              type="button"
              onClick={() => void handleRunAiAnalysis()}
              disabled={!canWrite || analyzingAi || activeDossier.references.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-700 bg-indigo-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {analyzingAi ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {analyzingAi
                ? 'Analyzing Abstracts...'
                : activeDossier.ai_research_brief
                  ? 'Re-run AI Analysis'
                  : 'Run AI Analysis'}
            </button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {!activeDossier ? (
        <div className="px-4 py-8 text-center text-xs text-stone-500">
          {loading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading research dossiers...
            </span>
          ) : canWrite ? (
            'No dossier generated for this topic yet. Click “Generate Draft Dossier” to compile source-traceable findings, methods, limitations, tensions, evidence gaps, and story hypotheses.'
          ) : (
            'No dossier generated for this topic yet. Read-only viewers cannot generate new dossiers.'
          )}
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {/* Disclaimer Banner */}
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs leading-relaxed text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <span className="font-semibold">Epistemic Scope Notice: </span>
              {activeDossier.extraction_disclaimer}
            </div>
          </div>

          {/* Selector + Status Metadata */}
          <div className="flex flex-col gap-3 rounded-md border border-stone-200 bg-stone-50/70 p-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {dossiers.length > 1 && (
                <select
                  aria-label="Select research dossier"
                  value={activeDossier.id}
                  onChange={(e) => setSelectedDossierId(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800"
                >
                  {dossiers.map((d) => (
                    <option key={d.id} value={d.id}>
                      #{d.id.slice(0, 8)} • {d.review_status} •{' '}
                      {new Date(d.created_at).toLocaleString()}
                    </option>
                  ))}
                </select>
              )}
              <span className="rounded bg-stone-200 px-1.5 py-0.5 font-mono text-[10px] font-medium text-stone-700">
                #{activeDossier.id.slice(0, 8)}
              </span>
              <ReviewStatusBadge status={activeDossier.review_status} />
              <EvidenceQualityBadge rating={activeDossier.evidence_quality_rating} />
              <span className="text-xs text-stone-600">
                Canonical Topic:{' '}
                <strong className="text-stone-900">
                  {activeDossier.canonical_topic || activeDossier.topic_profile_display_name}
                </strong>{' '}
                <span className="font-mono text-[10px] text-stone-500">
                  ({activeDossier.topic_profile_id})
                </span>
              </span>
              <span className="font-mono text-[10px] text-stone-500">
                {activeDossier.extractor_version}
              </span>
            </div>

            <div className="text-[11px] text-stone-500">
              Created {new Date(activeDossier.created_at).toLocaleString()}
              {activeDossier.created_by && (
                <span>
                  {' '}
                  by {activeDossier.created_by.userId} ({activeDossier.created_by.role})
                </span>
              )}
            </div>
          </div>

          {/* Preserved Queue Title Mismatch Notice */}
          {(() => {
            const canonicalLabel =
              activeDossier.canonical_topic || activeDossier.topic_profile_display_name;
            const queueLabel = activeDossier.queue_topic || activeDossier.topic;
            const showNotice =
              Boolean(activeDossier.topic_mismatch_detected) ||
              Boolean(activeDossier.ai_research_brief?.topic_identity_mismatch) ||
              (queueLabel.trim().toLowerCase() !== canonicalLabel.trim().toLowerCase() &&
                !queueLabel.toLowerCase().includes(canonicalLabel.toLowerCase()));
            if (!showNotice) return null;
            return (
              <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs text-blue-950">
                <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
                <div>
                  <span className="font-semibold">Topic Identity Audit Note: </span>
                  Canonical research topic is <strong>{canonicalLabel}</strong> (profile:{' '}
                  <span className="font-mono text-[11px]">{activeDossier.topic_profile_id}</span>).
                  The preserved historical queue record label is “{queueLabel}”. AI relevance
                  checks evaluate papers strictly against <strong>{canonicalLabel}</strong>.
                </div>
              </div>
            );
          })()}

          {/* Summary Metrics */}
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
            <MiniStat label="Considered" value={activeDossier.counts.papers_considered} />
            <MiniStat
              label="With Abstract"
              value={activeDossier.counts.papers_with_abstract}
              tone="emerald"
            />
            <MiniStat
              label="Missing Abs"
              value={activeDossier.counts.papers_missing_abstract}
              tone="amber"
            />
            <MiniStat label="Findings" value={activeDossier.counts.findings_count} />
            <MiniStat label="Methods" value={activeDossier.counts.methods_documented_count} />
            <MiniStat
              label="Limitations"
              value={activeDossier.counts.limitations_documented_count}
            />
            <MiniStat
              label="Disagreements"
              value={activeDossier.counts.disagreements_count}
              tone={activeDossier.counts.disagreements_count > 0 ? 'amber' : 'default'}
            />
            <MiniStat label="Story Angles" value={activeDossier.counts.story_angles_count} />
            <MiniStat
              label="Gaps"
              value={activeDossier.counts.evidence_gaps_count}
              tone={activeDossier.counts.evidence_gaps_count > 0 ? 'amber' : 'default'}
            />
          </div>

          {/* Section Tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-stone-200 pb-3">
            {(
              [
                [
                  'ai_brief',
                  activeDossier.ai_research_brief
                    ? `AI Research Brief (${activeDossier.ai_research_brief.review_status})`
                    : 'AI Research Brief',
                  Sparkles,
                ],
                [
                  'findings',
                  `Findings & Excerpts (${activeDossier.counts.findings_count} / ${activeDossier.findings.length})`,
                  FileText,
                ],
                [
                  'interpretations',
                  `Interpretations (${activeDossier.interpretations.length})`,
                  HelpCircle,
                ],
                [
                  'methods',
                  `Methods & Limitations (${activeDossier.methods.length + activeDossier.limitations.length})`,
                  BookMarked,
                ],
                [
                  'consensus',
                  `Agreements & Tensions (${activeDossier.agreements.length + activeDossier.disagreements.length})`,
                  Scale,
                ],
                [
                  'angles',
                  `Story Angles (${activeDossier.story_angles.length})`,
                  Lightbulb,
                ],
                [
                  'gaps',
                  `Gaps & Flags (${activeDossier.evidence_gaps.length + activeDossier.unsupported_claims.length})`,
                  ShieldAlert,
                ],
                [
                  'references',
                  `References (${activeDossier.references.length})`,
                  ClipboardList,
                ],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  activeTab === key
                    ? 'bg-stone-900 text-white'
                    : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {/* Tab Content */}
          <div className="min-h-[140px]">
            {activeTab === 'ai_brief' && (
              <AiResearchBriefView
                dossier={activeDossier}
                brief={activeDossier.ai_research_brief ?? null}
                canWrite={canWrite}
                canCreateStory={canCreateStory}
                analyzing={analyzingAi}
                savingReview={savingAiReview}
                reviewNotesDraft={aiReviewNotesDraft}
                previewAngleId={previewAngleId}
                acknowledgeDraftBrief={acknowledgeDraftBrief}
                creatingStory={creatingStory}
                createStoryError={createStoryError}
                onReviewNotesChange={setAiReviewNotesDraft}
                onRunAnalysis={() => void handleRunAiAnalysis()}
                onUpdateReview={(status) => void handleUpdateAiBriefReview(status)}
                onOpenStoryPreview={openStoryPreview}
                onCloseStoryPreview={closeStoryPreview}
                onAcknowledgeDraftChange={(checked) => {
                  setAcknowledgeDraftBrief(checked);
                  if (checked) setCreateStoryError(null);
                }}
                onConfirmCreateStory={() => void handleCreateStoryDraft()}
                renderRefBadges={renderRefBadges}
              />
            )}

            {activeTab === 'findings' && (
              <div className="space-y-3">
                {activeDossier.findings.length === 0 ? (
                  <p className="text-xs italic text-stone-500">
                    No findings extracted because no eligible papers were available for this topic.
                  </p>
                ) : (
                  activeDossier.findings.map((finding) => (
                    <div
                      key={finding.id}
                      className="rounded-md border border-stone-200 bg-stone-50/60 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <VerificationBadge status={finding.verification_status} />
                          <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                            {finding.claim_type === 'reported_finding'
                              ? 'Result Candidate (Abstract)'
                              : finding.claim_type === 'title_only_evidence'
                                ? 'Title-Only Evidence (Not a Finding)'
                                : `Unclassified Excerpt: ${finding.excerpt_category.replace(/_/g, ' ')}`}
                          </span>
                        </div>
                        {renderRefBadges(finding.reference_ids)}
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-stone-900">
                        {finding.statement}
                      </p>
                      {finding.classification_reason && (
                        <p className="mt-1 text-[11px] text-stone-600">
                          Classification basis: {finding.classification_reason}
                        </p>
                      )}
                      {finding.matched_concepts.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {finding.matched_concepts.map((concept) => (
                            <span
                              key={concept}
                              className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-stone-600 border border-stone-200"
                            >
                              {concept}
                            </span>
                          ))}
                        </div>
                      )}
                      <p className="mt-1.5 text-[11px] text-stone-500">{finding.note}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'interpretations' && (
              <div className="space-y-3">
                <p className="text-xs text-stone-600">
                  Tentative, non-causal observations derived deterministically from abstract concept
                  matches. Require human review before editorial use.
                </p>
                {activeDossier.interpretations.length === 0 ? (
                  <p className="text-xs italic text-stone-500">
                    No abstract-backed interpretations generated (insufficient abstract coverage).
                  </p>
                ) : (
                  activeDossier.interpretations.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-md border border-stone-200 bg-stone-50/60 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <VerificationBadge status={item.verification_status} />
                          <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-900">
                            Tentative Interpretation
                          </span>
                          <span className="font-mono text-[10px] text-stone-500">
                            {item.concept_key}
                          </span>
                        </div>
                        {renderRefBadges(item.reference_ids)}
                      </div>
                      <p className="mt-2 text-xs text-stone-900">{item.statement}</p>
                      <p className="mt-1.5 text-[11px] text-stone-500">{item.caveat}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'methods' && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
                    Documented Research Methods
                  </h3>
                  {activeDossier.methods.length === 0 ? (
                    <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
                      No research methods were explicitly described in the available titles or
                      abstracts. Nothing has been inferred or fabricated.
                    </div>
                  ) : (
                    activeDossier.methods.map((method) => (
                      <div
                        key={method.id}
                        className="rounded-md border border-stone-200 bg-stone-50/60 p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1">
                            {method.method_labels.map((label) => (
                              <span
                                key={label}
                                className="rounded bg-stone-800 px-1.5 py-0.5 text-[10px] font-medium text-white"
                              >
                                {label}
                              </span>
                            ))}
                            <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] text-stone-700">
                              {method.source_scope === 'title_only' ? 'title only' : 'abstract'}
                            </span>
                          </div>
                          {renderRefBadges([method.reference_id])}
                        </div>
                        <p className="mt-2 text-stone-800">“{method.documented_excerpt}”</p>
                        <p className="mt-1 text-[11px] text-stone-500">{method.caveat}</p>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
                    Documented Study Limitations
                  </h3>
                  {activeDossier.limitations.length === 0 ? (
                    <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
                      No study limitations were explicitly documented in the available titles or
                      abstracts. Full-text review is required to assess methodological limits.
                    </div>
                  ) : (
                    activeDossier.limitations.map((limitation) => (
                      <div
                        key={limitation.id}
                        className="rounded-md border border-stone-200 bg-stone-50/60 p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1">
                            {limitation.limitation_signals.map((sig) => (
                              <span
                                key={sig}
                                className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                              >
                                {sig}
                              </span>
                            ))}
                          </div>
                          {renderRefBadges([limitation.reference_id])}
                        </div>
                        <p className="mt-2 text-stone-800">“{limitation.documented_excerpt}”</p>
                        <p className="mt-1 text-[11px] text-stone-500">{limitation.note}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {activeTab === 'consensus' && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
                    Areas of Agreement Across Abstracts
                  </h3>
                  {activeDossier.agreements.length === 0 ? (
                    <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
                      Fewer than two abstracts shared overlapping concepts, so cross-study agreement
                      could not be established.
                    </div>
                  ) : (
                    activeDossier.agreements.map((group) => (
                      <div
                        key={group.id}
                        className="rounded-md border border-emerald-200 bg-emerald-50/50 p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] font-semibold text-emerald-900">
                            {group.concept_key}
                          </span>
                          {renderRefBadges(group.reference_ids)}
                        </div>
                        <p className="mt-1.5 text-stone-900">{group.summary}</p>
                        <p className="mt-1 text-[11px] text-stone-500">{group.caveat}</p>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
                    Disagreements, Tensions &amp; Asymmetries
                  </h3>
                  {activeDossier.disagreements.length === 0 ? (
                    <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
                      No directional tensions or contrasts detected in available abstract text.
                    </div>
                  ) : (
                    activeDossier.disagreements.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950">
                              {entry.kind.replace(/_/g, ' ')}
                            </span>
                            <span className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[10px] text-amber-900">
                              Full-text check required
                            </span>
                          </div>
                          {renderRefBadges(entry.reference_ids)}
                        </div>
                        <p className="mt-2 text-stone-900">{entry.summary}</p>
                        <div className="mt-2 space-y-1">
                          {entry.excerpts.map((ex, idx) => (
                            <div
                              key={`${entry.id}-${idx}`}
                              className="rounded border border-amber-200/80 bg-white px-2.5 py-1.5 text-[11px] text-stone-700"
                            >
                              <button
                                type="button"
                                onClick={() => jumpToReference(ex.reference_id)}
                                className="mr-1.5 font-mono font-semibold text-stone-900 underline"
                              >
                                [{ex.reference_id}]
                              </button>
                              “{ex.text}”
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {activeTab === 'angles' && (
              <div className="space-y-3">
                <p className="text-xs text-stone-600">
                  Every story angle below is a <strong>hypothesis requiring investigation</strong>,
                  never an established scientific fact or finished script.
                </p>
                {activeDossier.story_angles.length === 0 ? (
                  <div className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
                    No story hypotheses generated because available evidence is insufficient (no
                    usable abstracts). Recover abstracts or collect more literature first.
                  </div>
                ) : (
                  activeDossier.story_angles.map((angle) => (
                    <div
                      key={angle.id}
                      className="rounded-md border border-stone-200 bg-stone-50/60 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950">
                            Hypothesis — Not Established Fact
                          </span>
                          <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                            Strength: {angle.evidence_strength.replace(/_/g, ' ')}
                          </span>
                        </div>
                        {renderRefBadges(angle.reference_ids)}
                      </div>
                      <h4 className="mt-2 text-sm font-semibold text-stone-900">{angle.title}</h4>
                      <p className="mt-1 text-xs font-medium text-stone-800">
                        Hook question: {angle.hook_question}
                      </p>
                      <p className="mt-1 text-xs text-stone-700">{angle.rationale}</p>
                      <p className="mt-1.5 text-[11px] text-stone-500">{angle.caveat}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'gaps' && (
              <div className="space-y-3">
                {activeDossier.unsupported_claims.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-red-700">
                      Flagged Unsupported Claims ({activeDossier.unsupported_claims.length})
                    </h3>
                    {activeDossier.unsupported_claims.map((flag) => (
                      <div
                        key={flag.id}
                        className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900"
                      >
                        <div className="font-semibold">Flagged Unsupported</div>
                        <p className="mt-1">“{flag.claim_text || '(empty claim)'}”</p>
                        <p className="mt-1 text-[11px] text-red-800">{flag.reason}</p>
                      </div>
                    ))}
                  </div>
                )}

                {Array.isArray(activeDossier.claim_validation_results) &&
                  activeDossier.claim_validation_results.some(
                    (r) => r.status === 'preliminary_lexical_match_requires_human_review',
                  ) && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-800">
                        Preliminary Lexical Matches (Not Scientifically Verified)
                      </h3>
                      {activeDossier.claim_validation_results
                        .filter(
                          (r) => r.status === 'preliminary_lexical_match_requires_human_review',
                        )
                        .map((item) => (
                          <div
                            key={item.id}
                            className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
                          >
                            <div className="font-semibold">
                              Preliminary Keyword Overlap — Human Review Required
                            </div>
                            <p className="mt-1">“{item.claim_text}”</p>
                            <p className="mt-1 text-[11px] text-amber-900">{item.reason}</p>
                            {item.matched_terms.length > 0 && (
                              <p className="mt-1 font-mono text-[10px] text-amber-800">
                                Matched terms: {item.matched_terms.join(', ')}
                              </p>
                            )}
                          </div>
                        ))}
                    </div>
                  )}

                <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
                  Evidence Gaps ({activeDossier.evidence_gaps.length})
                </h3>
                {activeDossier.evidence_gaps.length === 0 ? (
                  <p className="text-xs italic text-stone-500">No evidence gaps flagged.</p>
                ) : (
                  <div className="space-y-2">
                    {activeDossier.evidence_gaps.map((gap) => (
                      <div
                        key={gap.id}
                        className={`rounded-md border p-3 text-xs ${
                          gap.severity === 'high'
                            ? 'border-red-200 bg-red-50/70 text-red-950'
                            : gap.severity === 'warning'
                              ? 'border-amber-200 bg-amber-50/70 text-amber-950'
                              : 'border-stone-200 bg-stone-50 text-stone-800'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border border-stone-200">
                              {gap.severity}
                            </span>
                            <span className="font-mono text-[10px] text-stone-600">
                              {gap.gap_type}
                            </span>
                          </div>
                          {gap.reference_ids.length > 0 && renderRefBadges(gap.reference_ids)}
                        </div>
                        <p className="mt-1.5">{gap.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'references' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-700">
                  <span>
                    <strong>Traceability:</strong>{' '}
                    {activeDossier.traceability.all_supported_claims_have_references
                      ? 'All supported claims linked to references'
                      : 'Unlinked claims detected'}
                  </span>
                  <span>Checked: {activeDossier.traceability.total_claims_checked}</span>
                  <span>Result excerpts: {activeDossier.traceability.verified_claims}</span>
                  <span>
                    Human review required:{' '}
                    {activeDossier.traceability.human_review_required_claims}
                  </span>
                  <span>Title-only: {activeDossier.traceability.title_only_claims}</span>
                  <span>
                    Lexical matches (unverified):{' '}
                    {activeDossier.traceability.preliminary_lexical_matches}
                  </span>
                  <span>
                    Flagged unsupported: {activeDossier.traceability.flagged_unsupported_claims}
                  </span>
                </div>

                {activeDossier.references.length === 0 ? (
                  <p className="text-xs italic text-stone-500">No source references available.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 text-stone-500 uppercase">
                          <th className="py-2 pr-3 font-semibold">Ref</th>
                          <th className="py-2 pr-3 font-semibold">Paper</th>
                          <th className="py-2 pr-3 font-semibold">Evidence Level</th>
                          <th className="py-2 pr-3 font-semibold">Screening</th>
                          <th className="py-2 font-semibold">Identifier</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {activeDossier.references.map((ref) => {
                          const isHighlighted = highlightedRefId === ref.reference_id;
                          return (
                            <tr
                              key={ref.reference_id}
                              className={isHighlighted ? 'bg-amber-50' : ''}
                            >
                              <td className="py-2.5 pr-3 align-top font-mono font-semibold text-stone-900">
                                [{ref.reference_id}]
                              </td>
                              <td className="py-2.5 pr-3 align-top">
                                <div className="font-medium text-stone-900">{ref.title}</div>
                                <div className="mt-0.5 text-[11px] text-stone-600">
                                  {ref.authors.slice(0, 4).join(', ')}
                                  {ref.authors.length > 4
                                    ? ` +${ref.authors.length - 4} more`
                                    : ''}
                                  {ref.publication_year ? ` (${ref.publication_year})` : ''}
                                  {ref.publication_name ? ` • ${ref.publication_name}` : ''}
                                </div>
                              </td>
                              <td className="py-2.5 pr-3 align-top">
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    ref.evidence_level === 'abstract_available'
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : ref.evidence_level === 'short_abstract'
                                        ? 'bg-amber-100 text-amber-900'
                                        : 'bg-stone-200 text-stone-700'
                                  }`}
                                >
                                  {ref.evidence_level.replace(/_/g, ' ')}
                                </span>
                                {ref.abstract_length > 0 && (
                                  <div className="mt-0.5 font-mono text-[10px] text-stone-500">
                                    {ref.abstract_length} chars
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 align-top">
                                <div className="font-medium capitalize text-stone-800">
                                  {ref.screening_status}
                                  {ref.relevance_score !== null
                                    ? ` (${ref.relevance_score}/100)`
                                    : ''}
                                </div>
                                {ref.evaluator_version && (
                                  <div className="font-mono text-[10px] text-stone-500">
                                    {ref.evaluator_version}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 align-top font-mono text-[10px] text-stone-600">
                                {ref.doi && <div>DOI: {ref.doi}</div>}
                                {ref.source_url && (
                                  <a
                                    href={ref.source_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="mt-0.5 inline-flex items-center gap-1 font-sans text-[11px] font-medium text-stone-800 underline hover:text-stone-600"
                                  >
                                    Open Source
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Human Review Controls */}
          <div className="rounded-md border border-stone-200 bg-stone-50 p-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex-1 space-y-2">
                <label
                  htmlFor={`dossier-review-notes-${activeDossier.id}`}
                  className="block text-xs font-semibold uppercase tracking-wide text-stone-600"
                >
                  Human Review Notes
                </label>
                <textarea
                  id={`dossier-review-notes-${activeDossier.id}`}
                  rows={2}
                  value={reviewNotesDraft}
                  onChange={(e) => setReviewNotesDraft(e.target.value)}
                  disabled={!canWrite || savingReview}
                  placeholder="Record verification caveats, full-text papers to check, or editorial notes..."
                  className="w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-stone-600 focus:outline-none disabled:bg-stone-100"
                />
                {activeDossier.reviewed_by && activeDossier.reviewed_at && (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      Last reviewed by <strong>{activeDossier.reviewed_by.userId}</strong> (
                      {activeDossier.reviewed_by.role}) on{' '}
                      {new Date(activeDossier.reviewed_at).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-6">
                {activeDossier.review_status === 'reviewed' ? (
                  <button
                    type="button"
                    disabled={!canWrite || savingReview}
                    onClick={() => void handleUpdateReview('draft')}
                    className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingReview && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Return to Draft
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!canWrite || savingReview}
                    onClick={() => void handleUpdateReview('reviewed')}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingReview ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Mark as Reviewed
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function MiniStat({
  label,
  value,
  tone = 'default',
}: {
  label: string;
  value: number;
  tone?: 'default' | 'emerald' | 'amber';
}) {
  const colors = {
    default: 'text-stone-900',
    emerald: 'text-emerald-700',
    amber: 'text-amber-700',
  };
  return (
    <div className="rounded border border-stone-200 bg-stone-50 px-2 py-1.5 text-center">
      <div className={`text-sm font-semibold ${colors[tone]}`}>{value}</div>
      <div className="text-[10px] font-medium text-stone-500">{label}</div>
    </div>
  );
}

function ReviewStatusBadge({ status }: { status: DossierReviewStatus }) {
  if (status === 'reviewed') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
        <CheckCircle2 className="h-3 w-3" />
        Reviewed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
      Draft
    </span>
  );
}

function EvidenceQualityBadge({ rating }: { rating: EvidenceQualityRating }) {
  const map: Record<EvidenceQualityRating, { label: string; style: string }> = {
    insufficient: {
      label: 'Evidence: Insufficient',
      style: 'bg-red-100 text-red-900 border border-red-200',
    },
    limited_mixed: {
      label: 'Evidence: Limited / Mixed',
      style: 'bg-amber-100 text-amber-900 border border-amber-200',
    },
    preliminary_abstract_only: {
      label: 'Evidence: Preliminary (Abstract Only)',
      style: 'bg-blue-100 text-blue-900 border border-blue-200',
    },
  };
  const info = map[rating];
  return (
    <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${info.style}`}>
      {info.label}
    </span>
  );
}

function VerificationBadge({ status }: { status: VerificationStatus }) {
  if (status === 'verified_source_excerpt') {
    return (
      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-900">
        Verified Source Excerpt
      </span>
    );
  }
  if (status === 'human_review_required') {
    return (
      <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-900">
        Human Review Required
      </span>
    );
  }
  if (status === 'title_only') {
    return (
      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
        Title Only (No Abstract)
      </span>
    );
  }
  return (
    <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-900">
      Flagged Unsupported
    </span>
  );
}

function AiResearchBriefView({
  dossier,
  brief,
  canWrite,
  canCreateStory,
  analyzing,
  savingReview,
  reviewNotesDraft,
  previewAngleId,
  acknowledgeDraftBrief,
  creatingStory,
  createStoryError,
  onReviewNotesChange,
  onRunAnalysis,
  onUpdateReview,
  onOpenStoryPreview,
  onCloseStoryPreview,
  onAcknowledgeDraftChange,
  onConfirmCreateStory,
  renderRefBadges,
}: {
  dossier: ResearchDossier;
  brief: AiResearchBrief | null;
  canWrite: boolean;
  canCreateStory: boolean;
  analyzing: boolean;
  savingReview: boolean;
  reviewNotesDraft: string;
  previewAngleId: string | null;
  acknowledgeDraftBrief: boolean;
  creatingStory: boolean;
  createStoryError: string | null;
  onReviewNotesChange: (next: string) => void;
  onRunAnalysis: () => void;
  onUpdateReview: (status: DossierReviewStatus) => void;
  onOpenStoryPreview: (angleId: string) => void;
  onCloseStoryPreview: () => void;
  onAcknowledgeDraftChange: (checked: boolean) => void;
  onConfirmCreateStory: () => void;
  renderRefBadges: (refIds: string[]) => ReactNode;
}) {
  if (!brief) {
    return (
      <div className="rounded-md border border-dashed border-stone-300 bg-stone-50/70 px-4 py-8 text-center">
        <Sparkles className="mx-auto h-5 w-5 text-indigo-700" />
        <p className="mt-2 text-xs font-medium text-stone-800">
          No AI Research Intelligence Brief has been generated for this dossier yet.
        </p>
        <p className="mt-1 text-[11px] text-stone-600">
          Running AI analysis appraises each paper in batches, checks topic alignment, synthesizes
          mechanisms, agreements, contradictions, gaps, and story angles from titles and abstracts
          only. Your deterministic dossier stays completely unchanged.
        </p>
        {canWrite && (
          <button
            type="button"
            disabled={analyzing}
            onClick={onRunAnalysis}
            className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-indigo-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {analyzing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {analyzing ? 'Analyzing Abstracts...' : 'Run AI Analysis'}
          </button>
        )}
      </div>
    );
  }

  const validationBadge =
    brief.validation_status === 'validated'
      ? { label: 'Validated', style: 'bg-emerald-100 text-emerald-900 border-emerald-200' }
      : brief.validation_status === 'flagged_weak_corpus'
        ? { label: 'Weak / Mismatched Corpus', style: 'bg-red-100 text-red-900 border-red-200' }
        : { label: 'Validated w/ Warnings', style: 'bg-amber-100 text-amber-900 border-amber-200' };

  return (
    <div className="space-y-4">
      {/* AI Disclaimer & Badges */}
      <div className="rounded-md border border-indigo-200 bg-indigo-50/70 p-3 text-xs text-indigo-950">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded bg-indigo-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            <Sparkles className="h-3 w-3" />
            AI-Generated ({brief.model})
          </span>
          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-950">
            Abstract-Only (Not Full Text)
          </span>
          <ReviewStatusBadge status={brief.review_status} />
          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${validationBadge.style}`}>
            {validationBadge.label}
          </span>
        </div>
        <p className="mt-2 leading-relaxed">{brief.disclaimer}</p>
        <div className="mt-2 flex flex-wrap gap-3 font-mono text-[10px] text-indigo-900/80">
          <span>Generated: {new Date(brief.generated_at).toLocaleString()}</span>
          <span>Batches: {brief.usage.batch_count}</span>
          <span>Tokens: {brief.usage.total_tokens}</span>
          <span>Latency: {(brief.usage.total_latency_ms / 1000).toFixed(1)}s</span>
          <span>Valid cited: {brief.validation_summary.valid_cited_claims}</span>
          <span>Flagged/rejected: {brief.validation_summary.rejected_or_flagged_claims}</span>
          {brief.validation_summary.invalid_reference_ids_removed.length > 0 && (
            <span>
              Invalid IDs removed: {brief.validation_summary.invalid_reference_ids_removed.join(', ')}
            </span>
          )}
        </div>
      </div>

      {/* Topic Identity Audit Note inside AI Brief */}
      {brief.topic_identity_warning && (
        <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950">
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
          <div>
            <span className="font-semibold">Canonical Topic Evaluated: </span>
            <strong>{brief.canonical_topic || brief.topic}</strong>. {brief.topic_identity_warning}
          </div>
        </div>
      )}

      {/* Corpus Quality Warning Banner */}
      {brief.corpus_assessment.warnings.length > 0 && (
        <div
          className={`flex items-start gap-2 rounded-md border px-3 py-2.5 text-xs ${
            brief.corpus_assessment.status === 'mismatched' ||
            brief.corpus_assessment.status === 'insufficient'
              ? 'border-red-300 bg-red-50 text-red-950'
              : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <div className="font-semibold uppercase tracking-wide text-[10px]">
              Corpus Alignment: {brief.corpus_assessment.status} (
              {brief.corpus_assessment.relevant_count} relevant,{' '}
              {brief.corpus_assessment.borderline_count} borderline,{' '}
              {brief.corpus_assessment.off_topic_count} off-topic,{' '}
              {brief.corpus_assessment.title_only_count} title-only)
            </div>
            {brief.corpus_assessment.warnings.map((w, idx) => (
              <p key={idx}>{w}</p>
            ))}
          </div>
        </div>
      )}

      {/* Executive Summary */}
      <div className="rounded-md border border-stone-200 bg-white p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
          Executive Summary
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-stone-900">{brief.executive_summary}</p>
      </div>

      {/* Supported Findings vs Interpretations */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
            Supported Findings (Abstract-Based) ({brief.supported_findings.length})
          </h3>
          {brief.supported_findings.length === 0 ? (
            <p className="rounded border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
              No supported findings retained after citation validation.
            </p>
          ) : (
            brief.supported_findings.map((item) => (
              <div key={item.id} className="rounded-md border border-emerald-200 bg-emerald-50/50 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-900">
                    Supported Finding • {Math.round(item.confidence * 100)}% conf
                  </span>
                  {renderRefBadges(item.reference_ids)}
                </div>
                <p className="mt-2 text-stone-900">{item.statement}</p>
                <p className="mt-1 text-[11px] text-stone-600">{item.caveat}</p>
              </div>
            ))
          )}
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-blue-800">
            Tentative Interpretations ({brief.interpretations.length})
          </h3>
          {brief.interpretations.length === 0 ? (
            <p className="rounded border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
              No tentative interpretations retained.
            </p>
          ) : (
            brief.interpretations.map((item) => (
              <div key={item.id} className="rounded-md border border-blue-200 bg-blue-50/50 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-900">
                    Interpretation • {Math.round(item.confidence * 100)}% conf
                  </span>
                  {renderRefBadges(item.reference_ids)}
                </div>
                <p className="mt-2 text-stone-900">{item.statement}</p>
                <p className="mt-1 text-[11px] text-stone-600">{item.caveat}</p>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Mechanisms & Behavioural Patterns */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
          Psychological Mechanisms &amp; Behavioural Patterns ({brief.mechanisms_and_patterns.length})
        </h3>
        {brief.mechanisms_and_patterns.length === 0 ? (
          <p className="rounded border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
            No mechanisms synthesized from the aligned corpus.
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {brief.mechanisms_and_patterns.map((m) => (
              <div key={m.id} className="rounded-md border border-stone-200 bg-stone-50/60 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-semibold text-stone-800">
                    {m.claim_category.replace(/_/g, ' ')}
                  </span>
                  {renderRefBadges(m.reference_ids)}
                </div>
                <h4 className="mt-1.5 text-sm font-semibold text-stone-900">{m.name}</h4>
                <p className="mt-1 text-stone-800">{m.description}</p>
                <p className="mt-1 text-[11px] text-stone-500">{m.caveat}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Cross-Study Synthesis */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
            Agreements ({brief.synthesis.agreements.length})
          </h3>
          {brief.synthesis.agreements.map((a) => (
            <div key={a.id} className="rounded-md border border-emerald-200 bg-emerald-50/40 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-semibold text-emerald-950">{a.theme}</span>
                {renderRefBadges(a.reference_ids)}
              </div>
              <p className="mt-1 text-stone-800">{a.summary}</p>
            </div>
          ))}
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-800">
            Contradictions ({brief.synthesis.contradictions.length})
          </h3>
          {brief.synthesis.contradictions.map((c) => (
            <div key={c.id} className="rounded-md border border-amber-200 bg-amber-50/50 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-semibold text-amber-950">{c.issue}</span>
                {renderRefBadges(c.reference_ids)}
              </div>
              <p className="mt-1 text-stone-800">{c.summary}</p>
              <p className="mt-1 text-[11px] text-amber-900">Possible reason: {c.possible_reason}</p>
            </div>
          ))}
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-700">
            Research Gaps ({brief.synthesis.research_gaps.length})
          </h3>
          {brief.synthesis.research_gaps.map((g) => (
            <div key={g.id} className="rounded-md border border-stone-200 bg-stone-50 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase border border-stone-200">
                  {g.severity}
                </span>
                {renderRefBadges(g.reference_ids)}
              </div>
              <p className="mt-1 font-medium text-stone-900">{g.gap}</p>
              <p className="mt-0.5 text-[11px] text-stone-600">{g.why_it_matters}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Story Angles */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
          AI Story Angles ({brief.story_angles.length}) — Hypotheses Requiring Human Review
        </h3>
        {brief.story_angles.length === 0 ? (
          <p className="rounded border border-stone-200 bg-stone-50 p-3 text-xs italic text-stone-500">
            No story angles generated.
          </p>
        ) : (
          <div className="space-y-2.5">
            {brief.story_angles.map((angle) => {
              const isPreviewOpen = previewAngleId === angle.id;
              const isDraftBrief = brief.review_status === 'draft';
              const canonicalLabel =
                dossier.canonical_topic || dossier.topic_profile_display_name;
              const validRefSet = new Set(dossier.references.map((r) => r.reference_id));
              const validAngleRefs = angle.reference_ids.filter((rid) => validRefSet.has(rid));
              return (
                <div key={angle.id} className="rounded-md border border-indigo-200 bg-white p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-900">
                        {angle.claim_category === 'creative_addition'
                          ? 'Creative Addition'
                          : 'Research Hypothesis'}
                      </span>
                      <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                        {angle.evidence_strength.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {renderRefBadges(angle.reference_ids)}
                      <button
                        type="button"
                        disabled={!canCreateStory || creatingStory}
                        title={
                          canCreateStory
                            ? 'Preview and create a Story Studio draft from this angle'
                            : 'Requires stories:write permission to create a story draft'
                        }
                        onClick={() =>
                          isPreviewOpen ? onCloseStoryPreview() : onOpenStoryPreview(angle.id)
                        }
                        className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Clapperboard className="h-3 w-3" />
                        {isPreviewOpen ? 'Close Preview' : 'Create Story Draft'}
                      </button>
                    </div>
                  </div>
                  <h4 className="mt-2 text-sm font-semibold text-stone-900">{angle.title}</h4>
                  <p className="mt-1 font-medium text-stone-800">Hook: {angle.hook}</p>
                  {angle.central_tension && (
                    <p className="mt-1 text-stone-700">Central tension: {angle.central_tension}</p>
                  )}
                  {angle.psychological_mechanisms.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {angle.psychological_mechanisms.map((mech) => (
                        <span
                          key={mech}
                          className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-700"
                        >
                          {mech}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="mt-1.5 text-[11px] text-amber-900">Caveat: {angle.evidence_caveats}</p>

                  {isPreviewOpen && (
                    <div className="mt-3 space-y-2.5 rounded-md border border-indigo-300 bg-indigo-50/60 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-indigo-950">
                          Preview Story Draft Import
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                            inspired_by_real_events
                          </span>
                          <span className="rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
                            workflow: draft
                          </span>
                          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-950">
                            title_and_abstract_only
                          </span>
                          <ReviewStatusBadge status={brief.review_status} />
                        </div>
                      </div>

                      <div className="grid gap-1.5 text-[11px] text-stone-800 sm:grid-cols-2">
                        <div>
                          <strong>Canonical Topic:</strong> {canonicalLabel} (
                          <span className="font-mono">{dossier.topic_profile_id}</span>)
                        </div>
                        <div>
                          <strong>Source Dossier / Brief:</strong>{' '}
                          <span className="font-mono">
                            #{dossier.id.slice(0, 8)} / {brief.id.slice(0, 8)}
                          </span>
                        </div>
                        <div className="sm:col-span-2">
                          <strong>Angle Title:</strong> {angle.title}
                        </div>
                        <div className="sm:col-span-2">
                          <strong>Validated Supporting References ({validAngleRefs.length}):</strong>{' '}
                          <span className="font-mono">
                            {validAngleRefs.length > 0 ? validAngleRefs.join(', ') : 'none'}
                          </span>
                        </div>
                        <div className="sm:col-span-2">
                          <strong>Imported Evidence Categories:</strong> Supported findings with valid
                          references as <span className="font-mono">documented_fact</span>,
                          interpretations as <span className="font-mono">interpretation</span>, and
                          this angle as{' '}
                          <span className="font-mono">{angle.claim_category}</span>. Human
                          verification stays required.
                        </div>
                        <div className="sm:col-span-2 text-amber-950">
                          <strong>Caveats &amp; Limitations:</strong> {angle.evidence_caveats} —
                          derived strictly from titles and abstracts only, not full-text studies.
                        </div>
                      </div>

                      {isDraftBrief && (
                        <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                          <div className="flex items-start gap-1.5 font-semibold">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                            <span>
                              Unreviewed AI Brief Warning: This AI Research Brief is still in draft
                              status. Verify every citation and caveat against the underlying papers
                              before approving any story draft.
                            </span>
                          </div>
                          <label className="flex cursor-pointer items-start gap-2">
                            <input
                              type="checkbox"
                              checked={acknowledgeDraftBrief}
                              onChange={(e) => onAcknowledgeDraftChange(e.target.checked)}
                              disabled={creatingStory}
                              className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 text-stone-900 focus:ring-stone-700"
                            />
                            <span>
                              I acknowledge this AI brief is an unreviewed draft based on titles and
                              abstracts only, and this story will start as{' '}
                              <strong>inspired_by_real_events</strong> in <strong>draft</strong>{' '}
                              status requiring human review.
                            </span>
                          </label>
                        </div>
                      )}

                      {createStoryError && (
                        <div className="rounded border border-red-300 bg-red-50 px-2.5 py-2 text-[11px] text-red-900">
                          {createStoryError}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={creatingStory}
                          onClick={onCloseStoryPreview}
                          className="rounded border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={
                            creatingStory || (isDraftBrief && !acknowledgeDraftBrief)
                          }
                          onClick={onConfirmCreateStory}
                          className="inline-flex items-center gap-1.5 rounded bg-indigo-700 px-3 py-1 text-[11px] font-medium text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {creatingStory ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Clapperboard className="h-3 w-3" />
                          )}
                          {creatingStory ? 'Creating Story Draft...' : 'Confirm & Create Draft'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Per-Paper Appraisals */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-600">
          Per-Paper Semantic Appraisals ({brief.paper_appraisals.length})
        </h3>
        <div className="overflow-x-auto rounded-md border border-stone-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-stone-50 text-[10px] uppercase text-stone-500">
              <tr className="border-b border-stone-200">
                <th className="px-2.5 py-2">Ref</th>
                <th className="px-2.5 py-2">Relevance</th>
                <th className="px-2.5 py-2">Design &amp; Population</th>
                <th className="px-2.5 py-2">Strength / Scope</th>
                <th className="px-2.5 py-2">Key Findings &amp; Limits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {brief.paper_appraisals.map((a) => (
                <tr key={a.reference_id}>
                  <td className="px-2.5 py-2 align-top font-mono font-semibold text-stone-900">
                    {renderRefBadges([a.reference_id])}
                  </td>
                  <td className="px-2.5 py-2 align-top">
                    <span
                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        a.relevance_verdict === 'relevant'
                          ? 'bg-emerald-100 text-emerald-900'
                          : a.relevance_verdict === 'off_topic'
                            ? 'bg-red-100 text-red-900'
                            : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {a.relevance_verdict.replace(/_/g, ' ')} ({a.relevance_score}/100)
                    </span>
                    <div className="mt-1 text-[11px] text-stone-600">{a.relevance_rationale}</div>
                  </td>
                  <td className="px-2.5 py-2 align-top text-[11px] text-stone-700">
                    <div>
                      <strong>Design:</strong> {a.research_design}
                    </div>
                    <div className="mt-0.5">
                      <strong>Pop:</strong> {a.population}
                    </div>
                  </td>
                  <td className="px-2.5 py-2 align-top text-[11px]">
                    <div className="font-medium text-stone-800">
                      {a.evidence_strength.replace(/_/g, ' ')}
                    </div>
                    <div className="text-stone-500">{a.evidence_scope.replace(/_/g, ' ')}</div>
                    <div className="font-mono text-[10px] text-stone-500">
                      conf: {Math.round(a.confidence * 100)}%
                    </div>
                  </td>
                  <td className="px-2.5 py-2 align-top text-[11px] text-stone-700">
                    {a.key_findings.length > 0 ? (
                      <ul className="list-disc space-y-0.5 pl-4">
                        {a.key_findings.slice(0, 2).map((kf, idx) => (
                          <li key={idx}>{kf}</li>
                        ))}
                      </ul>
                    ) : (
                      <span className="italic text-stone-400">No findings extracted</span>
                    )}
                    {a.limitations.length > 0 && (
                      <div className="mt-1 text-amber-900">
                        Limits: {a.limitations.slice(0, 2).join('; ')}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Flagged / Rejected Claims */}
      {brief.flagged_claims.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-red-700">
            Citation &amp; Safety Flags ({brief.flagged_claims.length})
          </h3>
          {brief.flagged_claims.map((flag, idx) => (
            <div key={idx} className="rounded-md border border-red-200 bg-red-50/70 p-2.5 text-xs text-red-950">
              <div className="font-semibold">
                [{flag.section}] {flag.reason}
              </div>
              <p className="mt-0.5 text-[11px]">“{flag.claim_text}”</p>
              {flag.invalid_reference_ids.length > 0 && (
                <div className="mt-0.5 font-mono text-[10px] text-red-800">
                  Removed IDs: {flag.invalid_reference_ids.join(', ')}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Independent AI Brief Human Review */}
      <div className="rounded-md border border-indigo-200 bg-indigo-50/40 p-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex-1 space-y-2">
            <label
              htmlFor={`ai-brief-review-notes-${brief.id}`}
              className="block text-xs font-semibold uppercase tracking-wide text-indigo-900"
            >
              AI Brief Human Review Notes
            </label>
            <textarea
              id={`ai-brief-review-notes-${brief.id}`}
              rows={2}
              value={reviewNotesDraft}
              onChange={(e) => onReviewNotesChange(e.target.value)}
              disabled={!canWrite || savingReview}
              placeholder="Confirm citation checks, corpus caveats, or which story angles are approved for Story Studio..."
              className="w-full rounded border border-indigo-200 bg-white px-2.5 py-1.5 text-xs text-stone-800 focus:border-indigo-500 focus:outline-none disabled:bg-stone-100"
            />
            {brief.reviewed_by && brief.reviewed_at && (
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  AI brief reviewed by <strong>{brief.reviewed_by.userId}</strong> (
                  {brief.reviewed_by.role}) on {new Date(brief.reviewed_at).toLocaleString()}
                </span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:pt-6">
            {brief.review_status === 'reviewed' ? (
              <button
                type="button"
                disabled={!canWrite || savingReview}
                onClick={() => onUpdateReview('draft')}
                className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
              >
                {savingReview && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Return AI Brief to Draft
              </button>
            ) : (
              <button
                type="button"
                disabled={!canWrite || savingReview}
                onClick={() => onUpdateReview('reviewed')}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {savingReview ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Mark AI Brief Reviewed
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
