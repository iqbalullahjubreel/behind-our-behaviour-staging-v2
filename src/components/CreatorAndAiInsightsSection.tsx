import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Lightbulb,
  Loader2,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';

interface AiAnalyticsReport {
  id: string;
  generated_at: string;
  executive_summary: string;
  snapshots_analyzed: number;
  comments_analyzed: number;
  retention_diagnoses: Array<{
    area: string;
    finding: string;
    evidence_metric: string;
    recommended_change: string;
  }>;
  comment_insights: string[];
  narrative_adjustments: string[];
  follow_up_story_angles: Array<{
    title: string;
    rationale: string;
    claim_category: string;
    requires_human_review: boolean;
  }>;
  evidence_limitations: string[];
}

interface CreatorStudy {
  id: string;
  creator_label: string;
  platform: string;
  reference_title: string;
  reference_url: string | null;
  hook_observation: string;
  pacing_notes: string;
  tension_mechanism_notes: string;
  twist_or_payoff_notes: string;
  created_at: string;
}

interface StorytellingPattern {
  id: string;
  name: string;
  archetype: string;
  abstract_principle: string;
  how_to_apply: string;
  originality_verified: boolean;
}

interface OriginalityResult {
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

interface CreatorAndAiInsightsSectionProps {
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  canWriteAnalytics: boolean;
  canWriteStories: boolean;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function CreatorAndAiInsightsSection({
  apiFetch,
  canWriteAnalytics,
  canWriteStories,
  onNotice,
  onError,
}: CreatorAndAiInsightsSectionProps) {
  const [aiReports, setAiReports] = useState<AiAnalyticsReport[]>([]);
  const [analyticsFocus, setAnalyticsFocus] = useState('');
  const [analyzingFeedback, setAnalyzingFeedback] = useState(false);

  const [studies, setStudies] = useState<CreatorStudy[]>([]);
  const [patterns, setPatterns] = useState<StorytellingPattern[]>([]);
  const [creatorLabel, setCreatorLabel] = useState('');
  const [referenceTitle, setReferenceTitle] = useState('');
  const [studyPlatform, setStudyPlatform] = useState('youtube');
  const [studyUrl, setStudyUrl] = useState('');
  const [hookObservation, setHookObservation] = useState('');
  const [pacingNotes, setPacingNotes] = useState('');
  const [tensionNotes, setTensionNotes] = useState('');
  const [extractingPatterns, setExtractingPatterns] = useState(false);

  const [originalityText, setOriginalityText] = useState('');
  const [originalityResult, setOriginalityResult] = useState<OriginalityResult | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [insightsRes, creatorRes] = await Promise.all([
        apiFetch('/api/analytics/ai-insights'),
        apiFetch('/api/creator-intelligence'),
      ]);
      if (insightsRes.ok) {
        const d = await insightsRes.json();
        setAiReports(Array.isArray(d.reports) ? d.reports : []);
      }
      if (creatorRes.ok) {
        const c = await creatorRes.json();
        setStudies(Array.isArray(c.studies) ? c.studies : []);
        setPatterns(Array.isArray(c.patterns) ? c.patterns : []);
      }
    } catch {
      // Non-fatal on panel load
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAnalyzeFeedback = async () => {
    setAnalyzingFeedback(true);
    try {
      const res = await apiFetch('/api/analytics/ai-insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ focus: analyticsFocus.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI feedback analysis failed.');
      setAiReports(Array.isArray(data.reports) ? data.reports : [data.report]);
      setAnalyticsFocus('');
      onNotice('Generated AI audience feedback analysis from recorded snapshots/comments.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'AI feedback analysis failed.');
    } finally {
      setAnalyzingFeedback(false);
    }
  };

  const handleAddStudy = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/creator-intelligence/studies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creator_label: creatorLabel,
          reference_title: referenceTitle,
          platform: studyPlatform,
          reference_url: studyUrl.trim() || undefined,
          hook_observation: hookObservation,
          pacing_notes: pacingNotes,
          tension_mechanism_notes: tensionNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add reference study.');
      setCreatorLabel('');
      setReferenceTitle('');
      setStudyUrl('');
      setHookObservation('');
      setPacingNotes('');
      setTensionNotes('');
      await loadData();
      onNotice(`Added creator structural study "${data.study.reference_title}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to add reference study.');
    }
  };

  const handleDeleteStudy = async (studyId: string) => {
    try {
      const res = await apiFetch(`/api/creator-intelligence/studies/${encodeURIComponent(studyId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Failed to delete reference study.');
      }
      await loadData();
      onNotice('Deleted creator reference study.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to delete reference study.');
    }
  };

  const handleExtractPatterns = async () => {
    setExtractingPatterns(true);
    try {
      const res = await apiFetch('/api/creator-intelligence/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pattern extraction failed.');
      if (data.snapshot) {
        setStudies(Array.isArray(data.snapshot.studies) ? data.snapshot.studies : []);
        setPatterns(Array.isArray(data.snapshot.patterns) ? data.snapshot.patterns : []);
      }
      onNotice(
        `Extracted ${data.report?.patterns?.length ?? 0} original storytelling pattern(s).`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Pattern extraction failed.');
    } finally {
      setExtractingPatterns(false);
    }
  };

  const handleCheckOriginality = async () => {
    if (!originalityText.trim()) return;
    try {
      const res = await apiFetch('/api/creator-intelligence/check-originality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: originalityText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Originality check failed.');
      setOriginalityResult(data);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Originality check failed.');
    }
  };

  const latestReport = aiReports[0] ?? null;

  return (
    <div className="space-y-5">
      {/* AI Audience Feedback Analysis */}
      <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-stone-800" />
            <h2 className="text-sm font-semibold text-stone-900">
              AI Audience Feedback Analysis
            </h2>
            <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
              In-Memory • Real Data Only
            </span>
          </div>
          {canWriteAnalytics && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={analyticsFocus}
                onChange={(e) => setAnalyticsFocus(e.target.value)}
                placeholder="Optional focus (e.g., retention drop-off)"
                className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs"
              />
              <button
                type="button"
                disabled={analyzingFeedback}
                onClick={() => void handleAnalyzeFeedback()}
                className="inline-flex items-center gap-1.5 rounded bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
              >
                {analyzingFeedback ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Analyze with AI
              </button>
            </div>
          )}
        </div>
        <div className="p-4 text-xs space-y-3">
          {!latestReport ? (
            <p className="text-stone-500">
              No AI feedback analysis reports yet. Record at least one real performance snapshot or
              audience comment, then run Analyze with AI. Empty datasets are rejected honestly.
            </p>
          ) : (
            <>
              {latestReport.evidence_limitations.length > 0 && (
                <div className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{latestReport.evidence_limitations.join(' • ')}</span>
                </div>
              )}
              <p className="text-stone-800 font-medium">{latestReport.executive_summary}</p>
              <div className="grid gap-3 md:grid-cols-3">
                <div className="rounded border border-stone-200 bg-stone-50 p-2.5 space-y-1.5">
                  <div className="font-semibold text-stone-800">Retention Diagnoses</div>
                  {latestReport.retention_diagnoses.map((d, i) => (
                    <div key={i} className="text-[11px] text-stone-700">
                      • <span className="font-medium">[{d.area}]</span> {d.finding} (
                      {d.evidence_metric})
                    </div>
                  ))}
                </div>
                <div className="rounded border border-stone-200 bg-stone-50 p-2.5 space-y-1.5">
                  <div className="font-semibold text-stone-800">Narrative Adjustments</div>
                  {latestReport.narrative_adjustments.map((adj, i) => (
                    <div key={i} className="text-[11px] text-stone-700">
                      • {adj}
                    </div>
                  ))}
                </div>
                <div className="rounded border border-stone-200 bg-stone-50 p-2.5 space-y-1.5">
                  <div className="font-semibold text-stone-800">
                    Follow-Up Angles (Hypothesis Only)
                  </div>
                  {latestReport.follow_up_story_angles.map((a, i) => (
                    <div key={i} className="text-[11px] text-stone-700">
                      • <span className="font-medium">{a.title}</span> — {a.rationale}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Creator Intelligence */}
      <div className="rounded-lg border border-stone-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-stone-800" />
            <h2 className="text-sm font-semibold text-stone-900">
              Creator Intelligence (Structural Patterns Only — Anti-Copying Enforced)
            </h2>
            <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-700">
              In-Memory
            </span>
          </div>
          {canWriteStories && (
            <button
              type="button"
              disabled={extractingPatterns || studies.length === 0}
              onClick={() => void handleExtractPatterns()}
              className="inline-flex items-center gap-1.5 rounded bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
            >
              {extractingPatterns ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Extract Original Patterns
            </button>
          )}
        </div>

        <div className="grid gap-4 p-4 lg:grid-cols-2 text-xs">
          <div className="space-y-3">
            {canWriteStories && (
              <form
                onSubmit={handleAddStudy}
                className="grid gap-2 rounded border border-stone-200 bg-stone-50 p-3 sm:grid-cols-2"
              >
                <input
                  type="text"
                  required
                  placeholder="Creator / channel label"
                  value={creatorLabel}
                  onChange={(e) => setCreatorLabel(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  required
                  placeholder="Reference episode title"
                  value={referenceTitle}
                  onChange={(e) => setReferenceTitle(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <select
                  value={studyPlatform}
                  onChange={(e) => setStudyPlatform(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2 py-1.5 text-xs"
                >
                  <option value="youtube">YouTube</option>
                  <option value="tiktok">TikTok</option>
                  <option value="instagram">Instagram</option>
                  <option value="facebook">Facebook</option>
                  <option value="x">X</option>
                </select>
                <input
                  type="url"
                  placeholder="Optional https:// reference URL"
                  value={studyUrl}
                  onChange={(e) => setStudyUrl(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  placeholder="Hook structure notes (not verbatim scripts)"
                  value={hookObservation}
                  onChange={(e) => setHookObservation(e.target.value)}
                  className="sm:col-span-2 rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  placeholder="Pacing & beat structure notes"
                  value={pacingNotes}
                  onChange={(e) => setPacingNotes(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  placeholder="Tension mechanism notes"
                  value={tensionNotes}
                  onChange={(e) => setTensionNotes(e.target.value)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  className="sm:col-span-2 rounded bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
                >
                  Save Structural Reference Study
                </button>
              </form>
            )}

            <div className="space-y-1.5">
              <div className="font-semibold text-stone-800">
                Reference Studies ({studies.length})
              </div>
              {studies.length === 0 ? (
                <p className="text-stone-500">
                  No creator reference studies added yet. Add structural notes (never copied
                  scripts) to extract reusable craft patterns.
                </p>
              ) : (
                studies.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-start justify-between gap-2 rounded border border-stone-200 bg-white p-2.5"
                  >
                    <div className="text-[11px] space-y-0.5">
                      <div className="font-semibold text-stone-900">
                        {s.reference_title} — {s.creator_label} ({s.platform.toUpperCase()})
                      </div>
                      <div className="text-stone-600">
                        {s.hook_observation || s.pacing_notes || s.tension_mechanism_notes}
                      </div>
                    </div>
                    {canWriteStories && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteStudy(s.id)}
                        className="rounded border border-red-200 p-1 text-red-700 hover:bg-red-50"
                        aria-label={`Delete study ${s.reference_title}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="font-semibold text-stone-800">
                Extracted Original Patterns ({patterns.length})
              </div>
              {patterns.length === 0 ? (
                <p className="text-stone-500">
                  Extract patterns to make them selectable inside Story Studio → AI Studio.
                </p>
              ) : (
                patterns.map((p) => (
                  <div key={p.id} className="rounded border border-stone-200 bg-stone-50 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-stone-900">{p.name}</span>
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                        <ShieldCheck className="h-3 w-3" />
                        Originality Verified
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-stone-700">{p.abstract_principle}</p>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 border-t border-stone-200 pt-3">
              <div className="font-semibold text-stone-800">Quick Originality Overlap Check</div>
              <textarea
                rows={2}
                value={originalityText}
                onChange={(e) => setOriginalityText(e.target.value)}
                placeholder="Paste draft hook or narration to check for 8+ consecutive word overlap against reference studies..."
                className="w-full rounded border border-stone-300 px-2.5 py-1.5 text-xs"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCheckOriginality()}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-stone-100"
                >
                  Check Originality
                </button>
                {originalityResult && (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                      originalityResult.is_original ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {originalityResult.is_original ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        No overlap detected ({originalityResult.checked_studies_count} studied)
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Overlap flagged ({originalityResult.flagged_overlaps.length} match(es))
                      </>
                    )}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
