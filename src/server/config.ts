export type AppEnv = 'staging' | 'development' | 'test' | 'production';

export interface ServerConfig {
  appEnv: AppEnv;
  nodeEnv: string;
  port: number;
  host: string;
  defaultContentId: string;
  supabaseUrl: string;
  supabaseSecretKey: string;
  supabaseConfigured: boolean;
  stagingMediaBucket: string;
}

const VALID_APP_ENVS: ReadonlySet<string> = new Set([
  'staging',
  'development',
  'test',
  'production',
]);

const REMOTE_SUPABASE_HOST_PATTERN = /(^|\.)(supabase\.co|supabase\.in|supabase\.net)$/i;
const PRODUCTION_HOST_LABEL_PATTERN = /(^|[.-])(prod|production|live)([.-]|$)/i;
const PRODUCTION_BUCKET_LABEL_PATTERN = /(^|[._-])(prod|production|live)([._-]|$)/i;
const VALID_BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const LOCAL_DEV_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);

export function validateStagingMediaBucketName(rawBucket: string): string {
  const bucket = rawBucket.trim();
  if (!bucket) {
    throw new Error('STAGING_MEDIA_BUCKET is required when configuring staging object storage.');
  }
  if (!VALID_BUCKET_NAME_PATTERN.test(bucket)) {
    throw new Error(
      `Invalid STAGING_MEDIA_BUCKET "${bucket}". Expected 2-63 lowercase letters, numbers, dots, underscores, or hyphens.`,
    );
  }
  if (PRODUCTION_BUCKET_LABEL_PATTERN.test(bucket)) {
    throw new Error(
      `Staging safety guard rejected production-labeled media bucket "${bucket}" while APP_ENV=staging.`,
    );
  }
  return bucket;
}

function parseAppEnv(raw: string | undefined): AppEnv {
  const normalized = raw?.trim().toLowerCase() || 'staging';
  if (!VALID_APP_ENVS.has(normalized)) {
    throw new Error(
      `Invalid APP_ENV "${normalized}". Expected one of: staging, development, test, production.`,
    );
  }
  return normalized as AppEnv;
}

function parseSupabaseUrl(rawUrl: string): { hostname: string; projectRef: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Invalid URL protocol.');
    }
    const hostname = parsed.hostname.toLowerCase();
    const projectRef = REMOTE_SUPABASE_HOST_PATTERN.test(hostname)
      ? hostname.split('.')[0] || ''
      : '';
    return { hostname, projectRef };
  } catch {
    throw new Error('SUPABASE_URL is not a valid HTTP(S) URL.');
  }
}

function assertStagingSupabaseSafe(
  env: NodeJS.ProcessEnv,
  supabaseUrl: string,
  supabaseSecretKey: string,
): void {
  const extraSupabaseEnvKeys = Object.keys(env).filter(
    (key) =>
      key.startsWith('SUPABASE_') &&
      key !== 'SUPABASE_URL' &&
      key !== 'SUPABASE_SECRET_KEY' &&
      Boolean(env[key]?.trim()),
  );

  const hasAnySupabaseConfig =
    Boolean(supabaseUrl) || Boolean(supabaseSecretKey) || extraSupabaseEnvKeys.length > 0;

  if (!hasAnySupabaseConfig) {
    return;
  }

  if (!supabaseUrl || !supabaseSecretKey) {
    throw new Error(
      'Staging safety guard blocked startup: Incomplete Supabase configuration detected while APP_ENV=staging.',
    );
  }

  const { hostname, projectRef } = parseSupabaseUrl(supabaseUrl);

  // Explicit production rejection rules (cannot be bypassed by matching allowedHost alone)
  const blockedProdHosts = new Set<string>();
  const blockedProdRefs = new Set<string>();

  if (env.PRODUCTION_SUPABASE_URL?.trim()) {
    const prodParsed = parseSupabaseUrl(env.PRODUCTION_SUPABASE_URL.trim());
    blockedProdHosts.add(prodParsed.hostname);
    if (prodParsed.projectRef) blockedProdRefs.add(prodParsed.projectRef);
  }
  if (env.PRODUCTION_SUPABASE_HOST?.trim()) {
    blockedProdHosts.add(env.PRODUCTION_SUPABASE_HOST.trim().toLowerCase());
  }
  if (env.PRODUCTION_SUPABASE_PROJECT_REF?.trim()) {
    blockedProdRefs.add(env.PRODUCTION_SUPABASE_PROJECT_REF.trim().toLowerCase());
  }

  if (blockedProdHosts.has(hostname) || (projectRef && blockedProdRefs.has(projectRef))) {
    throw new Error(
      `Staging safety guard rejected production Supabase target "${hostname}" while APP_ENV=staging.`,
    );
  }

  if (PRODUCTION_HOST_LABEL_PATTERN.test(hostname)) {
    throw new Error(
      `Staging safety guard rejected production-labeled Supabase hostname "${hostname}" while APP_ENV=staging.`,
    );
  }

  // Hostname matching alone is never sufficient to authorize a Supabase connection in staging.
  const verifiedFlag = env.STAGING_SUPABASE_VERIFIED?.trim().toLowerCase() === 'true';
  const targetEnvAttestation = env.STAGING_SUPABASE_TARGET_ENV?.trim().toLowerCase() === 'staging';
  const allowedHost = env.STAGING_SUPABASE_ALLOWED_HOST?.trim().toLowerCase() || '';

  if (!verifiedFlag || !targetEnvAttestation || !allowedHost || allowedHost === '*') {
    throw new Error(
      'Staging safety guard blocked startup: Supabase connection requires STAGING_SUPABASE_VERIFIED=true, STAGING_SUPABASE_TARGET_ENV=staging, and an explicit non-wildcard STAGING_SUPABASE_ALLOWED_HOST.',
    );
  }

  if (hostname !== allowedHost) {
    throw new Error(
      `Staging safety guard blocked startup: Supabase hostname "${hostname}" does not match STAGING_SUPABASE_ALLOWED_HOST.`,
    );
  }

  // Hosted Supabase project URLs (*.supabase.co / .in / .net) are rejected unless explicitly isolated as a verified staging project ref.
  if (REMOTE_SUPABASE_HOST_PATTERN.test(hostname) && !LOCAL_DEV_HOSTS.has(hostname)) {
    const allowRemote = env.STAGING_ALLOW_REMOTE_SUPABASE?.trim().toLowerCase() === 'true';
    const declaredStagingRef = env.STAGING_SUPABASE_PROJECT_REF?.trim().toLowerCase() || '';

    if (!allowRemote || !declaredStagingRef) {
      throw new Error(
        `Staging safety guard rejected hosted Supabase project URL "${hostname}": remote Supabase projects require explicit STAGING_ALLOW_REMOTE_SUPABASE=true and matching STAGING_SUPABASE_PROJECT_REF.`,
      );
    }

    if (!projectRef || projectRef !== declaredStagingRef) {
      throw new Error(
        'Staging safety guard rejected Supabase project URL: project ref does not match STAGING_SUPABASE_PROJECT_REF.',
      );
    }

    if (blockedProdRefs.has(declaredStagingRef)) {
      throw new Error(
        'Staging safety guard rejected Supabase project URL: STAGING_SUPABASE_PROJECT_REF matches blocked production ref.',
      );
    }
  }
}

function assertStagingDatabaseUrlsSafe(env: NodeJS.ProcessEnv): void {
  const candidates = [
    'DATABASE_URL',
    'DIRECT_URL',
    'POSTGRES_URL',
    'STAGING_DATABASE_URL',
  ] as const;

  const blockedHosts = new Set<string>();
  const blockedRefs = new Set<string>();
  if (env.PRODUCTION_DATABASE_URL?.trim()) {
    try {
      const parsed = new URL(env.PRODUCTION_DATABASE_URL.trim());
      if (parsed.hostname) blockedHosts.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore malformed reference URL; still enforce host label check
    }
  }
  if (env.PRODUCTION_SUPABASE_URL?.trim()) {
    try {
      const parsed = parseSupabaseUrl(env.PRODUCTION_SUPABASE_URL.trim());
      blockedHosts.add(parsed.hostname);
      if (parsed.projectRef) blockedRefs.add(parsed.projectRef);
    } catch {
      // handled in assertStagingSupabaseSafe when Supabase is configured
    }
  }
  if (env.PRODUCTION_SUPABASE_HOST?.trim()) {
    blockedHosts.add(env.PRODUCTION_SUPABASE_HOST.trim().toLowerCase());
  }
  if (env.PRODUCTION_SUPABASE_PROJECT_REF?.trim()) {
    blockedRefs.add(env.PRODUCTION_SUPABASE_PROJECT_REF.trim().toLowerCase());
  }

  for (const key of candidates) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`Staging safety guard rejected invalid ${key} format while APP_ENV=staging.`);
    }
    const hostname = parsed.hostname.toLowerCase();
    const projectRef = REMOTE_SUPABASE_HOST_PATTERN.test(hostname)
      ? hostname.split('.')[0] || ''
      : '';
    if (blockedHosts.has(hostname) || (projectRef && blockedRefs.has(projectRef))) {
      throw new Error(
        `Staging safety guard rejected production database target "${hostname}" in ${key} while APP_ENV=staging.`,
      );
    }
    if (PRODUCTION_HOST_LABEL_PATTERN.test(hostname)) {
      throw new Error(
        `Staging safety guard rejected production-labeled database hostname "${hostname}" in ${key} while APP_ENV=staging.`,
      );
    }
  }
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const appEnv = parseAppEnv(env.APP_ENV);
  const nodeEnv = env.NODE_ENV?.trim() || 'development';
  const defaultContentId =
    env.RESEARCH_CONTENT_ID?.trim() || 'cc8c1312-3167-4af1-a4d5-e833ccce701b';

  const supabaseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '') || '';
  const supabaseSecretKey = env.SUPABASE_SECRET_KEY?.trim() || '';
  const rawStagingMediaBucket = env.STAGING_MEDIA_BUCKET?.trim() || '';

  if (appEnv === 'staging') {
    assertStagingSupabaseSafe(env, supabaseUrl, supabaseSecretKey);
    assertStagingDatabaseUrlsSafe(env);
    if (rawStagingMediaBucket) {
      validateStagingMediaBucketName(rawStagingMediaBucket);
    }
  }

  const parsedServerPort = env.SERVER_PORT ? Number(env.SERVER_PORT) : 3000;
  const port =
    Number.isInteger(parsedServerPort) && parsedServerPort > 0 && parsedServerPort <= 65535
      ? parsedServerPort
      : 3000;

  return {
    appEnv,
    nodeEnv,
    port,
    host: '0.0.0.0',
    defaultContentId,
    supabaseUrl,
    supabaseSecretKey,
    supabaseConfigured: Boolean(supabaseUrl && supabaseSecretKey),
    stagingMediaBucket: rawStagingMediaBucket,
  };
}

let cachedConfig: ServerConfig | null = null;

export function getServerConfig(): ServerConfig {
  if (!cachedConfig) {
    cachedConfig = loadServerConfig();
  }
  return cachedConfig;
}

export function assertSafeEnvironmentConfig(): ServerConfig {
  cachedConfig = loadServerConfig();
  return cachedConfig;
}

export function isServerlessRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  const vercelFlag = env.VERCEL?.trim().toLowerCase();
  return vercelFlag === '1' || vercelFlag === 'true';
}

export const STAGING_ENV_KEYS = [
  'APP_ENV',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
  'STAGING_SUPABASE_VERIFIED',
  'STAGING_SUPABASE_TARGET_ENV',
  'STAGING_SUPABASE_ALLOWED_HOST',
  'STAGING_ALLOW_REMOTE_SUPABASE',
  'STAGING_SUPABASE_PROJECT_REF',
  'STAGING_MEDIA_BUCKET',
] as const;

export type StagingEnvKey = (typeof STAGING_ENV_KEYS)[number];

export interface StagingEnvPresence {
  keys: Record<StagingEnvKey, boolean>;
  configuredCount: number;
  totalCount: number;
  missingKeys: StagingEnvKey[];
}

/**
 * Returns boolean presence only for staging environment variables.
 * Never returns, logs, or exposes variable values or lengths.
 */
export function getStagingEnvPresence(env: NodeJS.ProcessEnv = process.env): StagingEnvPresence {
  const keys = {} as Record<StagingEnvKey, boolean>;
  const missingKeys: StagingEnvKey[] = [];
  let configuredCount = 0;

  for (const key of STAGING_ENV_KEYS) {
    const present = Boolean(env[key]?.trim());
    keys[key] = present;
    if (present) {
      configuredCount += 1;
    } else {
      missingKeys.push(key);
    }
  }

  return {
    keys,
    configuredCount,
    totalCount: STAGING_ENV_KEYS.length,
    missingKeys,
  };
}

export type SupabaseKeyKind =
  | 'missing'
  | 'sb_secret'
  | 'sb_publishable'
  | 'jwt_service_role'
  | 'jwt_anon'
  | 'jwt_authenticated'
  | 'jwt_other'
  | 'unknown';

export type SupabaseAuthHeaderMode = 'none' | 'apikey_only' | 'apikey_and_bearer_jwt';

export interface SupabaseKeyClassification {
  keyKind: SupabaseKeyKind;
  effectiveRoleClaim: string | null;
  jwtProjectRef: string | null;
  authHeaderMode: SupabaseAuthHeaderMode;
}

export interface SupabaseConnectionDiagnostics {
  configured: boolean;
  appEnv: AppEnv;
  hostname: string | null;
  projectRef: string | null;
  declaredStagingProjectRef: string | null;
  projectRefMatchesDeclared: boolean | null;
  keyKind: SupabaseKeyKind;
  effectiveRoleClaim: string | null;
  jwtProjectRef: string | null;
  jwtProjectRefMatchesUrl: boolean | null;
  authHeaderMode: SupabaseAuthHeaderMode;
  warnings: string[];
}

const SAFE_ROLE_CLAIM_PATTERN = /^[a-z0-9_]{1,40}$/;
const SAFE_PROJECT_REF_PATTERN = /^[a-z0-9-]{1,64}$/;
const JWT_SHAPE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Classifies a Supabase API key without ever returning, logging, or exposing
 * the raw secret, substrings, or key length.
 */
export function classifySupabaseKey(rawKey: string | undefined): SupabaseKeyClassification {
  const key = rawKey?.trim() || '';
  if (!key) {
    return {
      keyKind: 'missing',
      effectiveRoleClaim: null,
      jwtProjectRef: null,
      authHeaderMode: 'none',
    };
  }
  if (key.startsWith('sb_secret_')) {
    return {
      keyKind: 'sb_secret',
      effectiveRoleClaim: 'service_role',
      jwtProjectRef: null,
      authHeaderMode: 'apikey_only',
    };
  }
  if (key.startsWith('sb_publishable_')) {
    return {
      keyKind: 'sb_publishable',
      effectiveRoleClaim: 'publishable',
      jwtProjectRef: null,
      authHeaderMode: 'apikey_only',
    };
  }
  if (JWT_SHAPE_PATTERN.test(key)) {
    let role: string | null = null;
    let ref: string | null = null;
    try {
      const payloadSegment = key.split('.')[1] || '';
      const decoded = Buffer.from(payloadSegment, 'base64url').toString('utf8');
      const parsed = JSON.parse(decoded) as Record<string, unknown>;
      if (typeof parsed.role === 'string') {
        const candidate = parsed.role.trim().toLowerCase();
        if (SAFE_ROLE_CLAIM_PATTERN.test(candidate)) {
          role = candidate;
        }
      }
      if (typeof parsed.ref === 'string') {
        const candidateRef = parsed.ref.trim().toLowerCase();
        if (SAFE_PROJECT_REF_PATTERN.test(candidateRef)) {
          ref = candidateRef;
        }
      }
    } catch {
      // Malformed JWT payload; keep safe null claims.
    }

    let keyKind: SupabaseKeyKind = 'jwt_other';
    if (role === 'service_role') keyKind = 'jwt_service_role';
    else if (role === 'anon') keyKind = 'jwt_anon';
    else if (role === 'authenticated') keyKind = 'jwt_authenticated';

    return {
      keyKind,
      effectiveRoleClaim: role,
      jwtProjectRef: ref,
      authHeaderMode: 'apikey_and_bearer_jwt',
    };
  }

  return {
    keyKind: 'unknown',
    effectiveRoleClaim: null,
    jwtProjectRef: null,
    authHeaderMode: 'apikey_only',
  };
}

/**
 * Builds Supabase REST/Storage authentication headers safely:
 * - Opaque keys (sb_secret_..., sb_publishable_..., non-JWT tokens) are sent
 *   strictly in the `apikey` header (NOT in `Authorization: Bearer`), avoiding
 *   PostgREST/gateway JWT parsing failures and 403 Permission Denied responses.
 * - Legacy JWT keys (3-segment base64url JWTs) send both `apikey` and
 *   `Authorization: Bearer <jwt>`.
 */
export function buildSupabaseAuthHeaders(
  secretKey: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const key = secretKey.trim();
  const classification = classifySupabaseKey(key);
  const headers: Record<string, string> = {
    apikey: key,
    ...extra,
  };
  if (classification.authHeaderMode === 'apikey_and_bearer_jwt') {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

/**
 * Returns credential-free diagnostics identifying the target Supabase project
 * host/ref, declared staging ref match, API key kind, effective role claim, and
 * auth header mode. Never includes raw credentials, substrings, or key length.
 */
export function getSupabaseConnectionDiagnostics(
  env: NodeJS.ProcessEnv = process.env,
): SupabaseConnectionDiagnostics {
  let appEnv: AppEnv = 'staging';
  try {
    appEnv = parseAppEnv(env.APP_ENV);
  } catch {
    appEnv = 'staging';
  }

  const rawUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '') || '';
  const rawKey = env.SUPABASE_SECRET_KEY?.trim() || '';
  const declaredStagingProjectRef =
    env.STAGING_SUPABASE_PROJECT_REF?.trim().toLowerCase() || null;

  let hostname: string | null = null;
  let projectRef: string | null = null;
  const warnings: string[] = [];

  if (rawUrl) {
    try {
      const parsed = parseSupabaseUrl(rawUrl);
      hostname = parsed.hostname;
      projectRef = parsed.projectRef || null;
    } catch {
      warnings.push('SUPABASE_URL is not a valid HTTP(S) URL.');
    }
  }

  const keyInfo = classifySupabaseKey(rawKey);

  const projectRefMatchesDeclared =
    projectRef && declaredStagingProjectRef
      ? projectRef === declaredStagingProjectRef
      : null;

  const jwtProjectRefMatchesUrl =
    projectRef && keyInfo.jwtProjectRef
      ? projectRef === keyInfo.jwtProjectRef
      : null;

  if (rawKey && keyInfo.keyKind === 'sb_publishable') {
    warnings.push(
      'SUPABASE_SECRET_KEY uses a publishable key prefix (sb_publishable_) instead of a server secret key (sb_secret_ or legacy service_role JWT).',
    );
  } else if (
    rawKey &&
    (keyInfo.keyKind === 'jwt_anon' ||
      keyInfo.keyKind === 'jwt_authenticated' ||
      (keyInfo.keyKind === 'jwt_other' && keyInfo.effectiveRoleClaim !== 'service_role'))
  ) {
    warnings.push(
      `SUPABASE_SECRET_KEY JWT role claim is "${keyInfo.effectiveRoleClaim ?? 'missing'}" instead of "service_role".`,
    );
  } else if (rawKey && keyInfo.keyKind === 'unknown') {
    warnings.push(
      'SUPABASE_SECRET_KEY format is unrecognized (expected sb_secret_... or a legacy service_role JWT).',
    );
  }

  if (jwtProjectRefMatchesUrl === false) {
    warnings.push(
      `SUPABASE_SECRET_KEY JWT project ref "${keyInfo.jwtProjectRef}" does not match SUPABASE_URL project ref "${projectRef}".`,
    );
  }

  if (projectRefMatchesDeclared === false) {
    warnings.push(
      `SUPABASE_URL project ref "${projectRef}" does not match STAGING_SUPABASE_PROJECT_REF "${declaredStagingProjectRef}".`,
    );
  }

  return {
    configured: Boolean(rawUrl && rawKey),
    appEnv,
    hostname,
    projectRef,
    declaredStagingProjectRef,
    projectRefMatchesDeclared,
    keyKind: keyInfo.keyKind,
    effectiveRoleClaim: keyInfo.effectiveRoleClaim,
    jwtProjectRef: keyInfo.jwtProjectRef,
    jwtProjectRefMatchesUrl,
    authHeaderMode: keyInfo.authHeaderMode,
    warnings,
  };
}

export function formatSupabaseDiagnosticTag(
  diagnostics: SupabaseConnectionDiagnostics = getSupabaseConnectionDiagnostics(),
): string {
  const parts = [
    `project=${diagnostics.projectRef ?? 'none'}`,
    `host=${diagnostics.hostname ?? 'none'}`,
    `keyKind=${diagnostics.keyKind}`,
    `role=${diagnostics.effectiveRoleClaim ?? 'unknown'}`,
    `auth=${diagnostics.authHeaderMode}`,
  ];
  if (diagnostics.jwtProjectRef) {
    parts.push(`jwtRef=${diagnostics.jwtProjectRef}`);
  }
  if (diagnostics.jwtProjectRefMatchesUrl === false) {
    parts.push('jwtRefMismatch=true');
  }
  if (diagnostics.projectRefMatchesDeclared === false) {
    parts.push('stagingRefMismatch=true');
  }
  return `[${parts.join(' ')}]`;
}
