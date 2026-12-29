import { randomUUID } from 'node:crypto';
import {
  buildAnalyticsSummaryReport,
  listAnalyticsSnapshots,
  listAudienceComments,
} from './analytics.js';
import {
  GEMINI_NATIVE_DEFAULT_MODEL,
  GeminiClientError,
  generateGeminiJson,
  type GeminiJsonRequest,
  type GeminiJsonResponse,
} from './geminiClient.js';
import { logEvent } from './logger.js';

export interface AiRetentionDiagnosis {
  area: 'hook' | 'pacing' | 'twist_payoff' | 'ending' | 'audio_visual' | 'overall';
  finding: string;
  evidence_metric: string;
  recommended_change: string;
}

export interface AiFeedbackStoryAngle {
  title: string;
  rationale: string;
  claim_category: 'hypothesis';
  requires_human_review: true;
}

export interface AiAnalyticsInsightReport {
  id: string;
  executive_summary: string;
  snapshots_analyzed: number;
  comments_analyzed: number;
  retention_diagnoses: AiRetentionDiagnosis[];
  comment_insights: string[];
  narrative_adjustments: string[];
  follow_up_story_angles: AiFeedbackStoryAngle[];
  evidence_limitations: string[];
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

export class AnalyticsAgentError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'AnalyticsAgentError';
    this.statusCode = statusCode;
  }
}

const aiReports: AiAnalyticsInsightReport[] = [];

type GeminiCaller = <T = unknown>(request: GeminiJsonRequest<T>) => Promise<GeminiJsonResponse<T>>;
let customAnalyticsGeminiCallerForTests: GeminiCaller | null = null;

export function setAnalyticsGeminiCallerForTests(caller: GeminiCaller | null): void {
  customAnalyticsGeminiCallerForTests = caller;
}

function cleanStr(val: unknown, maxLen = 600): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

const VALID_AREAS = new Set<AiRetentionDiagnosis['area']>([
  'hook',
  'pacing',
  'twist_payoff',
  'ending',
  'audio_visual',
  'overall',
]);

export function listAiAnalyticsReports(): AiAnalyticsInsightReport[] {
  return aiReports.map((r) => structuredClone(r));
}

export async function analyzeAudienceFeedbackWithAi(input?: {
  focus?: string;
  actor?: { userId: string; role: string } | null;
  env?: NodeJS.ProcessEnv;
}): Promise<AiAnalyticsInsightReport> {
  const snaps = listAnalyticsSnapshots();
  const cmts = listAudienceComments();

  if (snaps.length === 0 && cmts.length === 0) {
    throw new AnalyticsAgentError(
      'No real analytics snapshots or audience comments have been recorded yet. Import performance data before running AI feedback analysis.',
      400,
    );
  }

  const summary = buildAnalyticsSummaryReport();
  const caller = customAnalyticsGeminiCallerForTests ?? generateGeminiJson;
  const focus = cleanStr(input?.focus, 300) || 'retention, hook clarity, pacing, and story follow-ups';

  const systemInstruction = [
    'You are the audience feedback & retention analyst for Behind Our Behaviour.',
    'Analyze ONLY the real recorded metrics and audience comments supplied. Never fabricate metrics, counts, or viewer quotes.',
    'Flag small sample sizes honestly in evidence_limitations.',
    'Tag all follow-up story ideas strictly as creative hypotheses requiring human review.',
    'Return strict JSON with keys: executive_summary (string), retention_diagnoses (array of { area, finding, evidence_metric, recommended_change }), comment_insights (string[]), narrative_adjustments (string[]), follow_up_story_angles (array of { title, rationale }), evidence_limitations (string[]).',
    'Allowed area values: hook, pacing, twist_payoff, ending, audio_visual, overall.',
  ].join(' ');

  const prompt = JSON.stringify({
    focus,
    summary: {
      total_snapshots: summary.total_snapshots,
      total_views: summary.total_views,
      average_completion_rate: summary.average_completion_rate,
      average_engagement_rate: summary.average_engagement_rate,
      by_platform: summary.by_platform,
      by_genre: summary.by_genre,
      sentiment_breakdown: summary.sentiment_breakdown,
      top_themes: summary.top_themes,
    },
    snapshots: snaps.slice(0, 25).map((s) => ({
      story_title: s.story_title,
      story_genre: s.story_genre,
      platform: s.platform,
      views: s.views,
      likes: s.likes,
      shares: s.shares,
      saves: s.saves,
      completion_rate: s.completion_rate,
      engagement_rate: s.engagement_rate,
      avg_view_duration_seconds: s.avg_view_duration_seconds,
      retention_points: s.retention_points.slice(0, 20),
    })),
    comments: cmts.slice(0, 40).map((c) => ({
      platform: c.platform,
      sentiment: c.sentiment,
      themes: c.themes,
      text: c.text.slice(0, 280),
    })),
  });

  let response: GeminiJsonResponse<Record<string, unknown>>;
  try {
    response = await caller({
      systemInstruction,
      prompt,
      temperature: 0.2,
      timeoutMs: 60_000,
      env: input?.env,
      validate: (raw) => {
        if (!raw || typeof raw !== 'object') {
          throw new Error('Expected JSON object response.');
        }
        return raw as Record<string, unknown>;
      },
    });
  } catch (err) {
    if (err instanceof GeminiClientError) {
      throw new AnalyticsAgentError(err.message, err.statusCode);
    }
    throw new AnalyticsAgentError(
      err instanceof Error ? err.message : 'AI analytics analysis failed.',
      502,
    );
  }

  const data = response.data;
  const retentionDiagnoses: AiRetentionDiagnosis[] = Array.isArray(data.retention_diagnoses)
    ? data.retention_diagnoses
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .slice(0, 10)
        .map((d) => {
          const areaRaw = typeof d.area === 'string' ? d.area.trim() : 'overall';
          return {
            area: VALID_AREAS.has(areaRaw as AiRetentionDiagnosis['area'])
              ? (areaRaw as AiRetentionDiagnosis['area'])
              : 'overall',
            finding: cleanStr(d.finding, 400),
            evidence_metric: cleanStr(d.evidence_metric, 220),
            recommended_change: cleanStr(d.recommended_change, 400),
          };
        })
        .filter((d) => Boolean(d.finding))
    : [];

  const followUpAngles: AiFeedbackStoryAngle[] = Array.isArray(data.follow_up_story_angles)
    ? data.follow_up_story_angles
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .slice(0, 6)
        .map((a) => ({
          title: cleanStr(a.title, 160),
          rationale: cleanStr(a.rationale, 400),
          claim_category: 'hypothesis' as const,
          requires_human_review: true as const,
        }))
        .filter((a) => Boolean(a.title))
    : [];

  const limitations = Array.isArray(data.evidence_limitations)
    ? data.evidence_limitations.map((x) => cleanStr(x, 300)).filter(Boolean).slice(0, 8)
    : [];
  if (snaps.length < 5) {
    limitations.unshift(
      `Small sample size (${snaps.length} snapshot(s), ${cmts.length} comment(s)). Treat patterns as directional hypotheses.`,
    );
  }

  const report: AiAnalyticsInsightReport = {
    id: `anai-${randomUUID().slice(0, 10)}`,
    executive_summary:
      cleanStr(data.executive_summary, 1200) ||
      `Analyzed ${snaps.length} snapshot(s) and ${cmts.length} comment(s).`,
    snapshots_analyzed: snaps.length,
    comments_analyzed: cmts.length,
    retention_diagnoses: retentionDiagnoses,
    comment_insights: Array.isArray(data.comment_insights)
      ? data.comment_insights.map((x) => cleanStr(x, 320)).filter(Boolean).slice(0, 10)
      : [],
    narrative_adjustments: Array.isArray(data.narrative_adjustments)
      ? data.narrative_adjustments.map((x) => cleanStr(x, 320)).filter(Boolean).slice(0, 10)
      : [],
    follow_up_story_angles: followUpAngles,
    evidence_limitations: limitations,
    model: response.model || GEMINI_NATIVE_DEFAULT_MODEL,
    provider: 'google-gemini-native-rest',
    generated_at: new Date().toISOString(),
    usage: {
      prompt_tokens: response.usageMetadata.promptTokenCount,
      output_tokens: response.usageMetadata.candidatesTokenCount,
      total_tokens: response.usageMetadata.totalTokenCount,
      latency_ms: response.latencyMs,
    },
  };

  aiReports.unshift(structuredClone(report));
  if (aiReports.length > 20) aiReports.length = 20;

  logEvent({
    category: 'analytics',
    message: `Generated AI audience feedback report (${report.snapshots_analyzed} snapshots, ${report.comments_analyzed} comments) via ${report.model}.`,
    actor: input?.actor ?? null,
  });

  return structuredClone(report);
}

export function resetAnalyticsAgentForTests(): void {
  aiReports.length = 0;
  customAnalyticsGeminiCallerForTests = null;
}
