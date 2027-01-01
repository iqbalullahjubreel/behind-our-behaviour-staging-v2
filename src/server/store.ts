import { createHash, randomUUID } from 'node:crypto';
import {
  buildSupabaseAuthHeaders,
  formatSupabaseDiagnosticTag,
  getServerConfig,
} from './config.js';
import {
  DossierReviewHistoryEntry,
  createHistoryId,
  getInMemoryStorageRepository,
  getStorageRepository,
} from './repository.js';
import { cleanNullableText, normalizeDoi, normalizeTitle, redactSecret } from './textUtils.js';
import type { DossierActor, DossierReviewStatus, ResearchDossier } from './dossier.js';
import type { StoryProject } from './stories.js';

export interface ContentQueueItem {
  id: string;
  topic: string;
  topic_profile_id?: string;
  status: 'queued' | 'researching' | 'completed' | 'failed';
  research_notes: string | null;
  error_message: string | null;
  created_at: string;
}

export interface ResearchSource {
  id: string;
  content_id: string;
  source_provider: 'openalex' | 'crossref';
  source_type: string;
  title: string;
  authors: string[];
  publication_year: number | null;
  publication_name: string | null;
  doi: string | null;
  source_url: string;
  evidence_note: string;
  source_metadata: Record<string, unknown>;
  created_at: string;
}

export interface ResearchPaper {
  id: string;
  content_id: string;
  title: string;
  doi: string | null;
  abstract: string | null;
  authors: string[];
  publication_year: number | null;
  publication_name: string | null;
  source_url: string | null;
  metadata: Record<string, unknown>;
}

export type ScreeningStatus = 'pending' | 'relevant' | 'uncertain' | 'irrelevant';

export interface ResearchEvaluation {
  paper_id: string;
  screening_status: ScreeningStatus;
  relevance_score: number | null;
  screening_reason: string | null;
  evaluator_version: string | null;
  evaluated_at: string | null;
}

export interface SourceToPaperBackfillResult {
  contentId: string | null;
  sourcesScanned: number;
  papersCreated: number;
  papersUpdated: number;
  papersMatched: number;
  evaluationsEnsured: number;
}

/**
 * Computes a deterministic, idempotent primary key for a research paper within
 * a content item using normalized DOI (primary) or normalized title (fallback).
 * Matches the SQL backfill in 202612280002_stage2a3_research_papers_sync_and_backfill.sql.
 */
export function buildCanonicalPaperId(
  contentId: string,
  title: string,
  doi: string | null | undefined,
): string {
  const normDoi = normalizeDoi(doi);
  if (normDoi) {
    const hash = createHash('sha256')
      .update(`doi:${contentId}:${normDoi}`, 'utf8')
      .digest('hex')
      .slice(0, 24);
    return `paper-doi-${hash}`;
  }
  const normTitle = normalizeTitle(title);
  const hash = createHash('sha256')
    .update(`title:${contentId}:${normTitle || title.trim().toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `paper-title-${hash}`;
}

function extractSourceAbstract(
  sourceMetadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!sourceMetadata || typeof sourceMetadata !== 'object') return null;
  return typeof sourceMetadata.abstract === 'string'
    ? cleanNullableText(sourceMetadata.abstract)
    : null;
}

function findMatchingPaper(
  papers: ResearchPaper[],
  contentId: string,
  title: string,
  doi: string | null | undefined,
): ResearchPaper | null {
  const normDoi = normalizeDoi(doi);
  if (normDoi) {
    const byDoi = papers.find(
      (p) => p.content_id === contentId && normalizeDoi(p.doi) === normDoi,
    );
    if (byDoi) return byDoi;
  }

  const normTitle = normalizeTitle(title);
  if (!normTitle) return null;

  return (
    papers.find((p) => {
      if (p.content_id !== contentId) return false;
      // Do not merge two papers that carry different explicit DOIs.
      if (normDoi && normalizeDoi(p.doi)) return false;
      return normalizeTitle(p.title) === normTitle;
    }) ?? null
  );
}

function buildPaperInsertFromSource(
  paperId: string,
  record: Omit<ResearchSource, 'id' | 'created_at'>,
): ResearchPaper {
  const normDoi = normalizeDoi(record.doi);
  return {
    id: paperId,
    content_id: record.content_id,
    title: record.title,
    doi: normDoi || null,
    abstract: extractSourceAbstract(record.source_metadata),
    authors: Array.isArray(record.authors) ? record.authors : [],
    publication_year: record.publication_year ?? null,
    publication_name: record.publication_name ?? null,
    source_url: record.source_url || null,
    metadata: {
      ...(record.source_metadata && typeof record.source_metadata === 'object'
        ? record.source_metadata
        : {}),
      provider: record.source_provider,
      providers: [record.source_provider],
    },
  };
}

function buildMissingPaperUpdates(
  existing: ResearchPaper,
  record: Omit<ResearchSource, 'id' | 'created_at'>,
): Partial<ResearchPaper> | null {
  const updates: Partial<ResearchPaper> = {};
  const incomingDoi = normalizeDoi(record.doi);
  const incomingAbstract = extractSourceAbstract(record.source_metadata);

  if (!normalizeDoi(existing.doi) && incomingDoi) {
    updates.doi = incomingDoi;
  }
  if (!cleanNullableText(existing.abstract) && incomingAbstract) {
    updates.abstract = incomingAbstract;
  }
  if (
    (!Array.isArray(existing.authors) || existing.authors.length === 0) &&
    Array.isArray(record.authors) &&
    record.authors.length > 0
  ) {
    updates.authors = record.authors;
  }
  if (!existing.publication_year && record.publication_year) {
    updates.publication_year = record.publication_year;
  }
  if (!existing.publication_name && record.publication_name) {
    updates.publication_name = record.publication_name;
  }
  if (!existing.source_url && record.source_url) {
    updates.source_url = record.source_url;
  }

  const currentMeta =
    existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
      ? existing.metadata
      : {};
  const currentProviders = new Set<string>();
  if (typeof currentMeta.provider === 'string' && currentMeta.provider.trim()) {
    currentProviders.add(currentMeta.provider.trim());
  }
  if (Array.isArray(currentMeta.providers)) {
    for (const p of currentMeta.providers) {
      if (typeof p === 'string' && p.trim()) currentProviders.add(p.trim());
    }
  }
  if (!currentProviders.has(record.source_provider)) {
    currentProviders.add(record.source_provider);
    updates.metadata = {
      ...currentMeta,
      provider:
        typeof currentMeta.provider === 'string' && currentMeta.provider.trim()
          ? currentMeta.provider
          : record.source_provider,
      providers: Array.from(currentProviders),
    };
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

function buildPendingEvaluation(paperId: string): ResearchEvaluation {
  return {
    paper_id: paperId,
    screening_status: 'pending',
    relevance_score: null,
    screening_reason: null,
    evaluator_version: null,
    evaluated_at: null,
  };
}

async function syncSourceToPaperInSupabase(
  record: Omit<ResearchSource, 'id' | 'created_at'>,
  existingPapersCache?: ResearchPaper[],
): Promise<{
  paperId: string;
  created: boolean;
  updated: boolean;
}> {
  const existingPapers =
    existingPapersCache ??
    (await supabaseRequest<ResearchPaper[]>('GET', 'research_papers', {
      select:
        'id,content_id,title,doi,abstract,authors,publication_year,publication_name,source_url,metadata',
      content_id: `eq.${record.content_id}`,
      order: 'title.asc',
      limit: '1000',
    })) ??
    [];

  const matched = findMatchingPaper(existingPapers, record.content_id, record.title, record.doi);
  let paperId: string;
  let created = false;
  let updated = false;

  if (matched) {
    paperId = matched.id;
    const updates = buildMissingPaperUpdates(matched, record);
    if (updates) {
      await supabaseRequest(
        'PATCH',
        'research_papers',
        { id: `eq.${paperId}` },
        updates,
        { Prefer: 'return=minimal' },
      );
      Object.assign(matched, updates);
      updated = true;
    }
  } else {
    paperId = buildCanonicalPaperId(record.content_id, record.title, record.doi);
    const paperRow = buildPaperInsertFromSource(paperId, record);
    await supabaseRequest(
      'POST',
      'research_papers',
      { on_conflict: 'id' },
      paperRow,
      { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    );
    existingPapers.push(paperRow);
    created = true;
  }

  await supabaseRequest(
    'POST',
    'research_evaluations',
    { on_conflict: 'paper_id' },
    buildPendingEvaluation(paperId),
    { Prefer: 'resolution=ignore-duplicates,return=minimal' },
  );

  return { paperId, created, updated };
}

export const DEFAULT_CONTENT_ID = getServerConfig().defaultContentId;

export function isSupabaseConfigured(): boolean {
  return getServerConfig().supabaseConfigured;
}

function supabaseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const { supabaseSecretKey } = getServerConfig();
  return buildSupabaseAuthHeaders(supabaseSecretKey, {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...extra,
  });
}

async function supabaseRequest<T>(
  method: 'GET' | 'POST' | 'PATCH',
  table: string,
  params?: Record<string, string>,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const { supabaseUrl, supabaseSecretKey } = getServerConfig();
  const qs = params ? `?${new URLSearchParams(params).toString()}` : '';
  const url = `${supabaseUrl}/rest/v1/${table}${qs}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: supabaseHeaders(extraHeaders),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    throw new Error(`Supabase request failed: ${redactSecret(msg, supabaseSecretKey)}`);
  }

  const text = await response.text();
  if (!response.ok) {
    const safeBody = redactSecret(text, supabaseSecretKey).slice(0, 300);
    const diag =
      response.status === 401 || response.status === 403
        ? ` ${formatSupabaseDiagnosticTag()}`
        : '';
    throw new Error(`Supabase request failed (${response.status}): ${safeBody}${diag}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

function createInitialMockQueue(): ContentQueueItem[] {
  return [
    {
      id: DEFAULT_CONTENT_ID,
      topic: 'Procrastination, Emotion Regulation & Temporal Motivation',
      topic_profile_id: 'procrastination',
      status: 'queued',
      research_notes: null,
      error_message: null,
      created_at: new Date().toISOString(),
    },
  ];
}

function createInitialMockPapers(): ResearchPaper[] {
  return [
    {
      id: 'paper-steel-2007',
      content_id: DEFAULT_CONTENT_ID,
      title: 'The nature of procrastination: A meta-analytic and theoretical review of quintessential self-regulatory failure.',
      doi: '10.1037/0033-2909.133.1.65',
      abstract: null,
      authors: ['Piers Steel'],
      publication_year: 2007,
      publication_name: 'Psychological Bulletin',
      source_url: 'https://doi.org/10.1037/0033-2909.133.1.65',
      metadata: { seeded: true },
    },
    {
      id: 'paper-sirois-pychyl-2013',
      content_id: DEFAULT_CONTENT_ID,
      title: 'Procrastination and the Priority of Short-Term Mood Regulation: Consequences for Future Self',
      doi: '10.1111/spc3.12011',
      abstract: null,
      authors: ['Fuschia M. Sirois', 'Timothy A. Pychyl'],
      publication_year: 2013,
      publication_name: 'Social and Personality Psychology Compass',
      source_url: 'https://doi.org/10.1111/spc3.12011',
      metadata: { seeded: true },
    },
    {
      id: 'paper-tice-baumeister-1997',
      content_id: DEFAULT_CONTENT_ID,
      title: 'Longitudinal Study of Procrastination, Performance, Stress, and Health: The Costs and Benefits of Dawdling',
      doi: '10.1111/j.1467-9280.1997.tb00460.x',
      abstract:
        'College students who procrastinate experience lower stress and less illness early in the semester but higher stress, higher illness, and lower grades overall. Procrastination reflects self-regulation failure with short-term emotional relief.',
      authors: ['Dianne M. Tice', 'Roy F. Baumeister'],
      publication_year: 1997,
      publication_name: 'Psychological Science',
      source_url: 'https://doi.org/10.1111/j.1467-9280.1997.tb00460.x',
      metadata: { seeded: true },
    },
    {
      id: 'paper-eckert-2016',
      content_id: DEFAULT_CONTENT_ID,
      title: 'Overcoming procrastination: Enhancing emotion regulation skills reduces procrastination',
      doi: '10.1016/j.lindif.2016.10.001',
      abstract: null,
      authors: ['Marcus Eckert', 'David D. Ebert', 'Dirk Lehr', 'Bernhard Sieland', 'Matthias Berking'],
      publication_year: 2016,
      publication_name: 'Learning and Individual Differences',
      source_url: 'https://doi.org/10.1016/j.lindif.2016.10.001',
      metadata: { seeded: true },
    },
  ];
}

function createInitialMockEvaluations(papers: ResearchPaper[]): Map<string, ResearchEvaluation> {
  return new Map(
    papers.map((p) => [
      p.id,
      {
        paper_id: p.id,
        screening_status: 'pending',
        relevance_score: null,
        screening_reason: null,
        evaluator_version: null,
        evaluated_at: null,
      },
    ]),
  );
}

// In-memory research store used when Supabase env vars are not provided
const mockQueue: ContentQueueItem[] = createInitialMockQueue();
const mockSources: ResearchSource[] = [];
const mockPapers: ResearchPaper[] = createInitialMockPapers();
const mockEvaluations = createInitialMockEvaluations(mockPapers);

export function resetMockStoreForTests(): void {
  mockQueue.splice(0, mockQueue.length, ...createInitialMockQueue());
  mockSources.splice(0, mockSources.length);
  mockPapers.splice(0, mockPapers.length, ...createInitialMockPapers());
  mockEvaluations.clear();
  for (const [key, val] of createInitialMockEvaluations(mockPapers)) {
    mockEvaluations.set(key, val);
  }
  // Clear only dossiers and stories in the in-memory repository so domain-specific tests stay isolated
  const mem = getInMemoryStorageRepository();
  const snap = mem.exportSnapshot();
  mem.importSnapshot({
    ...snap,
    dossiers: [],
    dossierReviews: [],
    stories: [],
  });
}

export const store = {
  async listQueue(): Promise<ContentQueueItem[]> {
    if (isSupabaseConfigured()) {
      const rows = await supabaseRequest<ContentQueueItem[]>('GET', 'content_queue', {
        select: 'id,topic,topic_profile_id,status,research_notes,error_message,created_at',
        order: 'created_at.asc',
        limit: '50',
      });
      return rows.map((row) => ({
        ...row,
        topic_profile_id: row.topic_profile_id || 'procrastination',
      }));
    }
    return [...mockQueue];
  },

  async createQueueTopic(topic: string, topicProfileId?: string): Promise<ContentQueueItem> {
    const clean = topic.trim();
    const resolvedProfileId = topicProfileId?.trim() || 'procrastination';
    if (isSupabaseConfigured()) {
      const created = await supabaseRequest<ContentQueueItem[]>(
        'POST',
        'content_queue',
        undefined,
        { topic: clean, topic_profile_id: resolvedProfileId, status: 'queued' },
        { Prefer: 'return=representation' },
      );
      return {
        ...created[0],
        topic_profile_id: created[0].topic_profile_id || resolvedProfileId,
      };
    }
    const item: ContentQueueItem = {
      id: randomUUID(),
      topic: clean,
      topic_profile_id: resolvedProfileId,
      status: 'queued',
      research_notes: null,
      error_message: null,
      created_at: new Date().toISOString(),
    };
    mockQueue.push(item);
    return item;
  },

  async getNextTopic(contentId?: string): Promise<ContentQueueItem | null> {
    if (isSupabaseConfigured()) {
      const params: Record<string, string> = {
        select: 'id,topic,topic_profile_id,status,research_notes,error_message,created_at',
        limit: '1',
      };
      if (contentId) {
        params.id = `eq.${contentId}`;
      } else {
        params.status = 'eq.queued';
        params.topic = 'not.ilike.BUILD 01 GitHub Actions connection test*';
        params.order = 'created_at.asc';
      }
      const rows = await supabaseRequest<ContentQueueItem[]>('GET', 'content_queue', params);
      const row = rows[0];
      return row
        ? { ...row, topic_profile_id: row.topic_profile_id || 'procrastination' }
        : null;
    }

    if (contentId) {
      return mockQueue.find((item) => item.id === contentId) ?? null;
    }
    return (
      mockQueue.find(
        (item) =>
          item.status === 'queued' &&
          !item.topic.toLowerCase().startsWith('build 01 github actions connection test'),
      ) ?? null
    );
  },

  async updateTopic(topicId: string, updates: Partial<ContentQueueItem>): Promise<void> {
    if (isSupabaseConfigured()) {
      await supabaseRequest('PATCH', 'content_queue', { id: `eq.${topicId}` }, updates);
      return;
    }
    const idx = mockQueue.findIndex((q) => q.id === topicId);
    if (idx !== -1) {
      mockQueue[idx] = { ...mockQueue[idx], ...updates };
    }
  },

  async saveSource(
    record: Omit<ResearchSource, 'id' | 'created_at'>,
  ): Promise<boolean> {
    if (isSupabaseConfigured()) {
      await supabaseRequest(
        'POST',
        'research_sources',
        { on_conflict: 'content_id,source_provider,source_url' },
        record,
        { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      );
      await syncSourceToPaperInSupabase(record);
      return true;
    }

    const exists = mockSources.some(
      (s) =>
        s.content_id === record.content_id &&
        s.source_provider === record.source_provider &&
        s.source_url === record.source_url,
    );

    if (!exists) {
      const source: ResearchSource = {
        ...record,
        id: randomUUID(),
        created_at: new Date().toISOString(),
      };
      mockSources.push(source);
    }

    // Mirror into mockPapers (idempotently by normalized DOI primary, normalized title fallback)
    // so both Supabase and in-memory modes share the exact same deduplication contract.
    const matched = findMatchingPaper(mockPapers, record.content_id, record.title, record.doi);
    if (matched) {
      const updates = buildMissingPaperUpdates(matched, record);
      if (updates) {
        Object.assign(matched, updates);
      }
      if (!mockEvaluations.has(matched.id)) {
        mockEvaluations.set(matched.id, buildPendingEvaluation(matched.id));
      }
    } else {
      const paperId = buildCanonicalPaperId(record.content_id, record.title, record.doi);
      mockPapers.push(buildPaperInsertFromSource(paperId, record));
      if (!mockEvaluations.has(paperId)) {
        mockEvaluations.set(paperId, buildPendingEvaluation(paperId));
      }
    }

    return !exists;
  },

  async backfillPapersFromSources(
    contentId?: string,
  ): Promise<SourceToPaperBackfillResult> {
    const sources = await this.listSources(contentId);
    let papersCreated = 0;
    let papersUpdated = 0;
    let papersMatched = 0;
    let evaluationsEnsured = 0;

    if (isSupabaseConfigured()) {
      const papersByContentId = new Map<string, ResearchPaper[]>();
      for (const source of sources) {
        let existingPapers = papersByContentId.get(source.content_id);
        if (!existingPapers) {
          existingPapers =
            (await supabaseRequest<ResearchPaper[]>('GET', 'research_papers', {
              select:
                'id,content_id,title,doi,abstract,authors,publication_year,publication_name,source_url,metadata',
              content_id: `eq.${source.content_id}`,
              order: 'title.asc',
              limit: '1000',
            })) ?? [];
          papersByContentId.set(source.content_id, existingPapers);
        }

        const synced = await syncSourceToPaperInSupabase(source, existingPapers);
        if (synced.created) {
          papersCreated += 1;
        } else {
          papersMatched += 1;
          if (synced.updated) papersUpdated += 1;
        }
        evaluationsEnsured += 1;
      }

      return {
        contentId: contentId ?? null,
        sourcesScanned: sources.length,
        papersCreated,
        papersUpdated,
        papersMatched,
        evaluationsEnsured,
      };
    }

    for (const source of sources) {
      const matched = findMatchingPaper(mockPapers, source.content_id, source.title, source.doi);
      if (matched) {
        papersMatched += 1;
        const updates = buildMissingPaperUpdates(matched, source);
        if (updates) {
          Object.assign(matched, updates);
          papersUpdated += 1;
        }
        if (!mockEvaluations.has(matched.id)) {
          mockEvaluations.set(matched.id, buildPendingEvaluation(matched.id));
          evaluationsEnsured += 1;
        }
      } else {
        const paperId = buildCanonicalPaperId(source.content_id, source.title, source.doi);
        mockPapers.push(buildPaperInsertFromSource(paperId, source));
        papersCreated += 1;
        if (!mockEvaluations.has(paperId)) {
          mockEvaluations.set(paperId, buildPendingEvaluation(paperId));
          evaluationsEnsured += 1;
        }
      }
    }

    return {
      contentId: contentId ?? null,
      sourcesScanned: sources.length,
      papersCreated,
      papersUpdated,
      papersMatched,
      evaluationsEnsured,
    };
  },

  async listSources(contentId?: string): Promise<ResearchSource[]> {
    if (isSupabaseConfigured()) {
      const params: Record<string, string> = {
        select: '*',
        order: 'created_at.asc',
        limit: '1000',
      };
      if (contentId) params.content_id = `eq.${contentId}`;
      return supabaseRequest<ResearchSource[]>('GET', 'research_sources', params);
    }
    return contentId
      ? mockSources.filter((s) => s.content_id === contentId)
      : [...mockSources];
  },

  async listPapers(contentId: string): Promise<ResearchPaper[]> {
    if (isSupabaseConfigured()) {
      return supabaseRequest<ResearchPaper[]>('GET', 'research_papers', {
        select:
          'id,content_id,title,doi,abstract,authors,publication_year,publication_name,source_url,metadata',
        content_id: `eq.${contentId}`,
        order: 'title.asc',
        limit: '1000',
      });
    }
    return mockPapers
      .filter((p) => p.content_id === contentId)
      .sort((a, b) => a.title.localeCompare(b.title));
  },

  async updatePaper(paperId: string, updates: Partial<ResearchPaper>): Promise<void> {
    if (isSupabaseConfigured()) {
      await supabaseRequest(
        'PATCH',
        'research_papers',
        { id: `eq.${paperId}` },
        updates,
        { Prefer: 'return=minimal' },
      );
      return;
    }
    const idx = mockPapers.findIndex((p) => p.id === paperId);
    if (idx !== -1) {
      mockPapers[idx] = { ...mockPapers[idx], ...updates };
    }
  },

  async listEvaluations(): Promise<ResearchEvaluation[]> {
    if (isSupabaseConfigured()) {
      return supabaseRequest<ResearchEvaluation[]>('GET', 'research_evaluations', {
        select: 'paper_id,screening_status,relevance_score,screening_reason,evaluator_version,evaluated_at',
        limit: '1000',
      });
    }
    return Array.from(mockEvaluations.values());
  },

  async saveEvaluations(results: ResearchEvaluation[]): Promise<void> {
    if (results.length === 0) return;

    if (isSupabaseConfigured()) {
      await supabaseRequest(
        'POST',
        'research_evaluations',
        { on_conflict: 'paper_id' },
        results,
        { Prefer: 'resolution=merge-duplicates,return=minimal' },
      );
      return;
    }

    for (const item of results) {
      mockEvaluations.set(item.paper_id, item);
    }
  },

  async listDossiers(contentId?: string): Promise<ResearchDossier[]> {
    return getStorageRepository().listDossiers(contentId);
  },

  async getDossier(dossierId: string): Promise<ResearchDossier | null> {
    return getStorageRepository().getDossier(dossierId);
  },

  async saveDossier(dossier: ResearchDossier): Promise<ResearchDossier> {
    const repo = getStorageRepository();
    const saved = await repo.saveDossier(dossier);
    if (dossier.created_by) {
      await repo.appendDossierReview({
        id: createHistoryId('drev'),
        dossier_id: dossier.id,
        from_status: null,
        to_status: dossier.review_status,
        review_notes: dossier.review_notes,
        actor: dossier.created_by,
        created_at: dossier.created_at,
      });
    }
    return saved;
  },

  async updateDossierReview(
    dossierId: string,
    updates: {
      review_status: DossierReviewStatus;
      review_notes: string | null;
      reviewed_by: DossierActor | null;
      reviewed_at: string | null;
      updated_at: string;
    },
    actor?: DossierActor,
  ): Promise<ResearchDossier | null> {
    const repo = getStorageRepository();
    const existing = await repo.getDossier(dossierId);
    if (!existing) return null;
    const historyEntry: DossierReviewHistoryEntry = {
      id: createHistoryId('drev'),
      dossier_id: dossierId,
      from_status: existing.review_status,
      to_status: updates.review_status,
      review_notes: updates.review_notes,
      actor: actor ?? updates.reviewed_by ?? { userId: 'system', role: 'SYSTEM' },
      created_at: updates.updated_at,
    };
    await repo.appendDossierReview(historyEntry);
    const updatedHistory = await repo.listDossierReviewHistory(dossierId);
    const updated: ResearchDossier = {
      ...existing,
      ...updates,
      review_history: updatedHistory,
    };
    return repo.saveDossier(updated);
  },

  async saveDossierAiBrief(
    dossierId: string,
    aiBrief: NonNullable<ResearchDossier['ai_research_brief']>,
    actor?: DossierActor,
  ): Promise<ResearchDossier | null> {
    const repo = getStorageRepository();
    const existing = await repo.getDossier(dossierId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: ResearchDossier = {
      ...existing,
      ai_research_brief: aiBrief,
      updated_at: now,
    };
    const saved = await repo.saveDossier(updated);
    if (actor) {
      await repo.appendDossierReview({
        id: createHistoryId('drev'),
        dossier_id: dossierId,
        from_status: existing.review_status,
        to_status: existing.review_status,
        review_notes: `AI research brief (${aiBrief.model}) status: ${aiBrief.review_status}.`,
        actor,
        created_at: now,
      });
    }
    return saved;
  },

  async listDossierReviewHistory(dossierId: string): Promise<DossierReviewHistoryEntry[]> {
    return getStorageRepository().listDossierReviewHistory(dossierId);
  },

  async listStories(): Promise<StoryProject[]> {
    return getStorageRepository().listStories();
  },

  async getStory(storyId: string): Promise<StoryProject | null> {
    return getStorageRepository().getStory(storyId);
  },

  async saveStory(story: StoryProject): Promise<StoryProject> {
    return getStorageRepository().saveStory(story);
  },

  async deleteStory(storyId: string): Promise<boolean> {
    return getStorageRepository().deleteStory(storyId);
  },
};
