import { redactSecretFromText } from './creativeEngine.js';

export const GEMINI_NATIVE_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_NATIVE_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_DEFAULT_TEMPERATURE = 0.15;
export const GEMINI_DEFAULT_TIMEOUT_MS = 60_000;
export const GEMINI_DEFAULT_MAX_RETRIES = 2;
export const GEMINI_BASE_BACKOFF_MS = 750;
export const GEMINI_MAX_BACKOFF_MS = 8_000;

export interface GeminiUsageMetadata {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
  serviceTier?: string;
}

export interface GeminiJsonRequest<T = unknown> {
  prompt: string;
  systemInstruction?: string;
  model?: string;
  baseUrl?: string;
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  env?: NodeJS.ProcessEnv;
  validate?: (value: unknown) => T;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface GeminiJsonResponse<T = unknown> {
  data: T;
  model: string;
  modelVersion: string | null;
  finishReason: string | null;
  usageMetadata: GeminiUsageMetadata;
  latencyMs: number;
  attempts: number;
}

export type GeminiClientErrorCode =
  | 'GEMINI_NOT_CONFIGURED'
  | 'GEMINI_INVALID_ENDPOINT'
  | 'GEMINI_HTTP_ERROR'
  | 'GEMINI_TIMEOUT'
  | 'GEMINI_NETWORK_ERROR'
  | 'GEMINI_EMPTY_RESPONSE'
  | 'GEMINI_INVALID_JSON'
  | 'GEMINI_SCHEMA_ERROR';

export class GeminiClientError extends Error {
  readonly code: GeminiClientErrorCode;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly httpStatus: number | null;

  constructor(
    message: string,
    options: {
      code: GeminiClientErrorCode;
      statusCode?: number;
      retryable?: boolean;
      httpStatus?: number | null;
    },
  ) {
    super(message);
    this.name = 'GeminiClientError';
    this.code = options.code;
    this.statusCode = options.statusCode ?? 502;
    this.retryable = Boolean(options.retryable);
    this.httpStatus = options.httpStatus ?? null;
  }
}

const PRIVATE_OR_LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\./,
  /^\[?::1\]?$/,
  /\.local$/i,
];

export function validateGeminiBaseUrl(
  rawValue: string | undefined,
  fallbackUrl: string = GEMINI_NATIVE_DEFAULT_BASE_URL,
): string {
  const candidate = (rawValue?.trim() || fallbackUrl).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new GeminiClientError('Gemini API base URL is invalid.', {
      code: 'GEMINI_INVALID_ENDPOINT',
      statusCode: 500,
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new GeminiClientError('Gemini API base URL must use HTTPS.', {
      code: 'GEMINI_INVALID_ENDPOINT',
      statusCode: 500,
    });
  }
  if (PRIVATE_OR_LOCAL_HOST_PATTERNS.some((p) => p.test(parsed.hostname))) {
    throw new GeminiClientError('Gemini API base URL cannot target private or loopback hosts.', {
      code: 'GEMINI_INVALID_ENDPOINT',
      statusCode: 500,
    });
  }
  return candidate;
}

export function resolveGeminiModel(
  explicitModel?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const chosen =
    explicitModel?.trim() ||
    env.GEMINI_RESEARCH_MODEL?.trim() ||
    GEMINI_NATIVE_DEFAULT_MODEL;
  return chosen;
}

export function getNativeGeminiStatus(env: NodeJS.ProcessEnv = process.env): {
  configured: boolean;
  model: string;
  baseUrl: string;
} {
  const configured = Boolean(env.GEMINI_API_KEY?.trim());
  const model = resolveGeminiModel(undefined, env);
  let baseUrl = GEMINI_NATIVE_DEFAULT_BASE_URL;
  try {
    baseUrl = validateGeminiBaseUrl(env.GEMINI_API_BASE_URL);
  } catch {
    baseUrl = GEMINI_NATIVE_DEFAULT_BASE_URL;
  }
  return { configured, model, baseUrl };
}

export function parseGeminiJsonText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new GeminiClientError('Gemini returned empty JSON text.', {
      code: 'GEMINI_EMPTY_RESPONSE',
      statusCode: 502,
      retryable: true,
    });
  }
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    throw new GeminiClientError('Gemini returned invalid JSON content.', {
      code: 'GEMINI_INVALID_JSON',
      statusCode: 502,
      retryable: false,
    });
  }
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function computeBackoffMs(attemptIndex: number, baseMs: number): number {
  const exp = Math.min(GEMINI_MAX_BACKOFF_MS, baseMs * 2 ** attemptIndex);
  const jitter = Math.floor(Math.random() * Math.max(100, Math.floor(exp * 0.2)));
  return Math.min(GEMINI_MAX_BACKOFF_MS, exp + jitter);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractUsageMetadata(raw: unknown): GeminiUsageMetadata {
  if (!raw || typeof raw !== 'object') {
    return { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 };
  }
  const rec = raw as Record<string, unknown>;
  const promptTokenCount = Math.max(0, Number(rec.promptTokenCount) || 0);
  const candidatesTokenCount = Math.max(0, Number(rec.candidatesTokenCount) || 0);
  const totalTokenCount = Math.max(
    promptTokenCount + candidatesTokenCount,
    Number(rec.totalTokenCount) || 0,
  );
  const serviceTier = typeof rec.serviceTier === 'string' ? rec.serviceTier : undefined;
  return {
    promptTokenCount,
    candidatesTokenCount,
    totalTokenCount,
    ...(serviceTier ? { serviceTier } : {}),
  };
}

function extractSafeErrorMessage(rawBody: string, apiKey: string): string {
  try {
    const parsed = JSON.parse(rawBody) as { error?: { message?: string; status?: string } };
    const msg = parsed?.error?.message;
    const status = parsed?.error?.status;
    if (typeof msg === 'string' && msg.trim()) {
      const combined = status ? `${status}: ${msg.trim()}` : msg.trim();
      return redactSecretFromText(combined, apiKey).slice(0, 260);
    }
  } catch {
    // Non-JSON error body
  }
  return redactSecretFromText(rawBody, apiKey).slice(0, 260);
}

/**
 * Calls Google's native REST generateContent endpoint with JSON response mode,
 * server-side x-goog-api-key auth, timeout, bounded exponential backoff, and secret redaction.
 */
export async function generateGeminiJson<T = unknown>(
  request: GeminiJsonRequest<T>,
): Promise<GeminiJsonResponse<T>> {
  const env = request.env ?? process.env;
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiClientError(
      'GEMINI_API_KEY is not configured on the server.',
      {
        code: 'GEMINI_NOT_CONFIGURED',
        statusCode: 503,
        retryable: false,
      },
    );
  }

  const baseUrl = validateGeminiBaseUrl(request.baseUrl ?? env.GEMINI_API_BASE_URL);
  const model = resolveGeminiModel(request.model, env);
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) {
    throw new GeminiClientError('Gemini model identifier contains invalid characters.', {
      code: 'GEMINI_INVALID_ENDPOINT',
      statusCode: 400,
      retryable: false,
    });
  }

  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const timeoutMs = Math.max(5_000, Math.min(120_000, request.timeoutMs ?? GEMINI_DEFAULT_TIMEOUT_MS));
  const maxRetries = Math.max(0, Math.min(4, request.maxRetries ?? GEMINI_DEFAULT_MAX_RETRIES));
  const baseBackoffMs = Math.max(50, request.baseBackoffMs ?? GEMINI_BASE_BACKOFF_MS);
  const temperature =
    typeof request.temperature === 'number'
      ? Math.max(0, Math.min(2, request.temperature))
      : GEMINI_DEFAULT_TEMPERATURE;
  const fetchFn = request.fetchImpl ?? fetch;
  const sleepFn = request.sleepImpl ?? defaultSleep;

  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
    temperature,
  };
  if (request.responseSchema) {
    generationConfig.responseSchema = request.responseSchema;
  }
  if (typeof request.maxOutputTokens === 'number' && request.maxOutputTokens > 0) {
    generationConfig.maxOutputTokens = Math.floor(request.maxOutputTokens);
  }

  const bodyPayload: Record<string, unknown> = {
    contents: [
      {
        role: 'user',
        parts: [{ text: request.prompt }],
      },
    ],
    generationConfig,
  };
  if (request.systemInstruction?.trim()) {
    bodyPayload.systemInstruction = {
      parts: [{ text: request.systemInstruction.trim() }],
    };
  }

  const startedAt = Date.now();
  let lastError: GeminiClientError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const rawErr = await res.text().catch(() => '');
        const safeMsg = extractSafeErrorMessage(rawErr, apiKey);
        const retryable = isRetryableHttpStatus(res.status);
        lastError = new GeminiClientError(
          `Gemini API returned HTTP ${res.status}${safeMsg ? `: ${safeMsg}` : '.'}`,
          {
            code: 'GEMINI_HTTP_ERROR',
            statusCode: res.status === 429 ? 429 : 502,
            retryable,
            httpStatus: res.status,
          },
        );
        if (retryable && attempt < maxRetries) {
          await sleepFn(computeBackoffMs(attempt, baseBackoffMs));
          continue;
        }
        throw lastError;
      }

      const envelope = (await res.json()) as {
        modelVersion?: string;
        usageMetadata?: unknown;
        candidates?: Array<{
          finishReason?: string;
          content?: {
            parts?: Array<{ text?: string }>;
          };
        }>;
      };

      const candidate = envelope?.candidates?.[0];
      const text =
        candidate?.content?.parts
          ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .join('') ?? '';

      if (!text.trim()) {
        const finishReason = candidate?.finishReason ? ` (finishReason: ${candidate.finishReason})` : '';
        lastError = new GeminiClientError(
          `Gemini returned an empty completion${finishReason}.`,
          {
            code: 'GEMINI_EMPTY_RESPONSE',
            statusCode: 502,
            retryable: true,
          },
        );
        if (attempt < maxRetries) {
          await sleepFn(computeBackoffMs(attempt, baseBackoffMs));
          continue;
        }
        throw lastError;
      }

      const parsed = parseGeminiJsonText(text);
      let validated: T;
      if (request.validate) {
        try {
          validated = request.validate(parsed);
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Schema validation failed.';
          throw new GeminiClientError(
            `Gemini structured output failed schema validation: ${redactSecretFromText(reason, apiKey).slice(0, 240)}`,
            {
              code: 'GEMINI_SCHEMA_ERROR',
              statusCode: 502,
              retryable: false,
            },
          );
        }
      } else {
        validated = parsed as T;
      }

      return {
        data: validated,
        model,
        modelVersion: typeof envelope.modelVersion === 'string' ? envelope.modelVersion : null,
        finishReason: typeof candidate?.finishReason === 'string' ? candidate.finishReason : null,
        usageMetadata: extractUsageMetadata(envelope.usageMetadata),
        latencyMs: Date.now() - startedAt,
        attempts: attempt + 1,
      };
    } catch (err) {
      if (err instanceof GeminiClientError) {
        lastError = err;
        if (err.retryable && attempt < maxRetries) {
          // Only retry if we didn't already sleep for HTTP error above
          await sleepFn(computeBackoffMs(attempt, baseBackoffMs));
          continue;
        }
        throw err;
      }

      const rawMsg = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && err.name === 'TimeoutError') ||
        /aborted due to timeout|timed out|timeout/i.test(rawMsg);
      const safeMsg = redactSecretFromText(rawMsg, apiKey).slice(0, 240);

      lastError = new GeminiClientError(
        isTimeout
          ? `Gemini request timed out after ${timeoutMs}ms.`
          : `Gemini request failed: ${safeMsg}`,
        {
          code: isTimeout ? 'GEMINI_TIMEOUT' : 'GEMINI_NETWORK_ERROR',
          statusCode: isTimeout ? 504 : 502,
          retryable: true,
        },
      );
      if (attempt < maxRetries) {
        await sleepFn(computeBackoffMs(attempt, baseBackoffMs));
        continue;
      }
      throw lastError;
    }
  }

  throw (
    lastError ??
    new GeminiClientError('Gemini request failed after retries.', {
      code: 'GEMINI_NETWORK_ERROR',
      statusCode: 502,
      retryable: false,
    })
  );
}
