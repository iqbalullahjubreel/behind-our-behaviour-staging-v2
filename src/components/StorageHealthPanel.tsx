import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

interface RepositoryWriteErrorRecord {
  timestamp: string;
  context: string;
  message: string;
}

interface WriteHealthStatus {
  pendingCount: number;
  failureCount: number;
  lastFailureAt: string | null;
  lastError: string | null;
  recentErrors: RepositoryWriteErrorRecord[];
}

interface StagingEnvPresence {
  keys: Record<string, boolean>;
  configuredCount: number;
  totalCount: number;
  missingKeys: string[];
}

interface MediaStorageStatus {
  mode: 'local-fs' | 'supabase-storage';
  durable: boolean;
  configured: boolean;
  liveVerified: boolean;
  roundTripVerified: boolean;
  bucket: string | null;
  nonDurableWarning: string | null;
}

interface StorageVerificationReport {
  checkedAt: string;
  overallStatus: 'verified_durable' | 'degraded' | 'not_configured_local' | 'error';
  envPresence: StagingEnvPresence;
  database: {
    mode: 'in-memory' | 'supabase-postgres';
    configured: boolean;
    connected: boolean;
    durable: boolean;
    liveVerified: boolean;
    error: string | null;
    message: string;
  };
  media: {
    mode: 'local-fs' | 'supabase-storage';
    bucket: string | null;
    configured: boolean;
    connected: boolean;
    durable: boolean;
    liveVerified: boolean;
    roundTripVerified: boolean;
    cleanupOk: boolean;
    error: string | null;
    message: string;
  };
  writeHealth: WriteHealthStatus;
}

interface StorageStatusPayload {
  mode: 'in-memory' | 'supabase-postgres';
  durable: boolean;
  configured: boolean;
  liveVerified: boolean;
  schemaVersion: string;
  appEnv: string;
  nonDurableWarning: string | null;
  managedDomains: string[];
  lastHydratedAt: string | null;
  mediaStorage: MediaStorageStatus;
  writeHealth: WriteHealthStatus;
  envPresence: StagingEnvPresence;
  lastVerification: StorageVerificationReport | null;
}

interface StorageHealthPanelProps {
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

function StatusPill({
  ok,
  label,
  tone,
}: {
  ok?: boolean;
  label: string;
  tone?: 'emerald' | 'amber' | 'red' | 'stone';
}) {
  const resolvedTone = tone ?? (ok ? 'emerald' : 'amber');
  const styles: Record<string, string> = {
    emerald: 'border-emerald-300 bg-emerald-50 text-emerald-900',
    amber: 'border-amber-300 bg-amber-50 text-amber-900',
    red: 'border-red-300 bg-red-50 text-red-900',
    stone: 'border-stone-300 bg-stone-100 text-stone-700',
  };
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${styles[resolvedTone]}`}
    >
      {label}
    </span>
  );
}

export function StorageHealthPanel({ apiFetch }: StorageHealthPanelProps) {
  const [status, setStatus] = useState<StorageStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/storage/status');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Failed to load storage status (HTTP ${res.status}).`);
      }
      setStatus(data as StorageStatusPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load storage status.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  const runLiveVerification = useCallback(async () => {
    setVerifying(true);
    setError(null);
    try {
      const res = await apiFetch('/api/storage/verify', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Storage verification failed (HTTP ${res.status}).`);
      }
      if (data?.status) {
        setStatus(data.status as StorageStatusPayload);
      } else {
        await loadStatus();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Storage verification failed.');
    } finally {
      setVerifying(false);
    }
  }, [apiFetch, loadStatus]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const verification = status?.lastVerification ?? null;
  const dbConnected = verification?.database.connected ?? false;
  const dbVerified = status?.liveVerified || verification?.database.liveVerified || false;
  const mediaRoundTrip =
    status?.mediaStorage.roundTripVerified || verification?.media.roundTripVerified || false;

  const overallBadge = (() => {
    if (!verification) {
      if (status?.mode === 'in-memory') {
        return <StatusPill tone="amber" label="Not Verified (In-Memory)" />;
      }
      return <StatusPill tone="stone" label="Not Yet Verified" />;
    }
    switch (verification.overallStatus) {
      case 'verified_durable':
        return <StatusPill tone="emerald" label="Verified Durable" />;
      case 'not_configured_local':
        return <StatusPill tone="amber" label="Local / Non-Durable" />;
      case 'error':
        return <StatusPill tone="red" label="Verification Failed" />;
      default:
        return <StatusPill tone="amber" label="Degraded / Partial" />;
    }
  })();

  return (
    <div className="rounded-md border border-stone-200 bg-stone-50 p-4 space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Database className="h-4 w-4 text-stone-700" />
          <h3 className="text-xs font-semibold tracking-wide text-stone-900 uppercase">
            Staging Storage Health (Admin Only)
          </h3>
          {status && overallBadge}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStatus()}
            disabled={loading || verifying}
            className="inline-flex items-center gap-1 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
          <button
            type="button"
            onClick={() => void runLiveVerification()}
            disabled={verifying || loading}
            className="inline-flex items-center gap-1 rounded bg-stone-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
          >
            {verifying ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3 w-3" />
            )}
            Run Live Verification
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!status ? (
        <div className="flex items-center gap-2 text-xs text-stone-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading storage status...
        </div>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            {/* Database Card */}
            <div className="rounded border border-stone-200 bg-white p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-stone-900">
                  <Database className="h-3.5 w-3.5 text-stone-600" />
                  Database Repository
                </span>
                <StatusPill
                  tone={dbConnected && status.durable ? 'emerald' : 'amber'}
                  label={status.mode}
                />
              </div>

              <dl className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                <dt className="text-stone-500">Configured</dt>
                <dd className="text-right font-medium text-stone-800">
                  {status.configured ? 'Yes' : 'No'}
                </dd>
                <dt className="text-stone-500">Connected</dt>
                <dd className="text-right font-medium text-stone-800">
                  {verification ? (dbConnected ? 'Yes (Verified)' : 'No') : 'Not Checked'}
                </dd>
                <dt className="text-stone-500">Durable</dt>
                <dd className="text-right font-medium text-stone-800">
                  {status.durable && dbConnected ? 'Yes' : 'No'}
                </dd>
                <dt className="text-stone-500">Live Verified</dt>
                <dd className="text-right font-medium text-stone-800">
                  {dbVerified ? 'Yes' : 'No'}
                </dd>
                <dt className="text-stone-500">Target Env / Schema</dt>
                <dd className="text-right font-mono text-[10px] text-stone-700">
                  {status.appEnv} / {status.schemaVersion}
                </dd>
              </dl>

              {verification?.database.message && (
                <p className="border-t border-stone-100 pt-2 text-[11px] text-stone-600">
                  {verification.database.message}
                </p>
              )}
              {verification?.database.error && (
                <p className="rounded bg-red-50 px-2 py-1 text-[11px] text-red-800">
                  {verification.database.error}
                </p>
              )}
              {!verification && status.nonDurableWarning && (
                <p className="flex items-start gap-1.5 border-t border-stone-100 pt-2 text-[11px] text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{status.nonDurableWarning}</span>
                </p>
              )}
            </div>

            {/* Media Storage Card */}
            <div className="rounded border border-stone-200 bg-white p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-stone-900">
                  <HardDrive className="h-3.5 w-3.5 text-stone-600" />
                  Media Object Storage
                </span>
                <StatusPill
                  tone={mediaRoundTrip && status.mediaStorage.durable ? 'emerald' : 'amber'}
                  label={status.mediaStorage.mode}
                />
              </div>

              <dl className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                <dt className="text-stone-500">Bucket</dt>
                <dd className="text-right font-mono text-[10px] text-stone-800">
                  {status.mediaStorage.bucket ?? 'none (ephemeral local)'}
                </dd>
                <dt className="text-stone-500">Configured</dt>
                <dd className="text-right font-medium text-stone-800">
                  {status.mediaStorage.configured ? 'Yes' : 'No'}
                </dd>
                <dt className="text-stone-500">Connected</dt>
                <dd className="text-right font-medium text-stone-800">
                  {verification
                    ? verification.media.connected
                      ? 'Yes (Verified)'
                      : 'No'
                    : 'Not Checked'}
                </dd>
                <dt className="text-stone-500">Write/Read-Back Verified</dt>
                <dd className="text-right font-medium text-stone-800">
                  {mediaRoundTrip ? 'Yes' : 'No'}
                </dd>
                <dt className="text-stone-500">Durable</dt>
                <dd className="text-right font-medium text-stone-800">
                  {status.mediaStorage.durable && mediaRoundTrip ? 'Yes' : 'No'}
                </dd>
              </dl>

              {verification?.media.message && (
                <p className="border-t border-stone-100 pt-2 text-[11px] text-stone-600">
                  {verification.media.message}
                </p>
              )}
              {verification?.media.error && (
                <p className="rounded bg-red-50 px-2 py-1 text-[11px] text-red-800">
                  {verification.media.error}
                </p>
              )}
              {!verification && status.mediaStorage.nonDurableWarning && (
                <p className="flex items-start gap-1.5 border-t border-stone-100 pt-2 text-[11px] text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{status.mediaStorage.nonDurableWarning}</span>
                </p>
              )}
            </div>
          </div>

          {/* Staging Environment Secret Presence (booleans only, never values) */}
          <div className="rounded border border-stone-200 bg-white p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-semibold text-stone-900">
                <ShieldAlert className="h-3.5 w-3.5 text-stone-600" />
                Staging Environment Variables (Presence Only)
              </span>
              <StatusPill
                tone={
                  status.envPresence.configuredCount === status.envPresence.totalCount
                    ? 'emerald'
                    : 'amber'
                }
                label={`${status.envPresence.configuredCount} / ${status.envPresence.totalCount} present`}
              />
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3 text-[11px]">
              {Object.entries(status.envPresence.keys).map(([key, present]) => (
                <div
                  key={key}
                  className={`flex items-center justify-between rounded border px-2 py-1 ${
                    present
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-stone-200 bg-stone-50 text-stone-600'
                  }`}
                >
                  <span className="truncate font-mono text-[10px]" title={key}>
                    {key}
                  </span>
                  <span className="ml-2 shrink-0 font-semibold">
                    {present ? 'Present' : 'Unset'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Write Health */}
          <div className="rounded border border-stone-200 bg-white p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-stone-900">Repository Write Health</span>
              <div className="flex items-center gap-2 text-[11px] text-stone-600">
                <span>Pending: {status.writeHealth.pendingCount}</span>
                <span>Failures: {status.writeHealth.failureCount}</span>
                {status.writeHealth.lastFailureAt && (
                  <span>
                    Last failure: {new Date(status.writeHealth.lastFailureAt).toLocaleString()}
                  </span>
                )}
              </div>
            </div>

            {status.writeHealth.failureCount === 0 ? (
              <p className="text-[11px] text-stone-500">
                No repository write errors recorded in this server process.
              </p>
            ) : (
              <div className="space-y-1">
                {status.writeHealth.lastError && (
                  <p className="rounded bg-red-50 px-2 py-1 text-[11px] text-red-800">
                    {status.writeHealth.lastError}
                  </p>
                )}
                {status.writeHealth.recentErrors.slice(0, 5).map((entry, idx) => (
                  <div
                    key={`${entry.timestamp}-${idx}`}
                    className="flex items-start justify-between gap-2 border-t border-stone-100 pt-1 text-[10px] text-stone-600"
                  >
                    <span className="font-mono text-stone-800">{entry.context}</span>
                    <span className="flex-1 truncate text-red-700" title={entry.message}>
                      {entry.message}
                    </span>
                    <span className="shrink-0 text-stone-400">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {verification && (
              <p className="border-t border-stone-100 pt-1.5 text-[10px] text-stone-400">
                Last live check: {new Date(verification.checkedAt).toLocaleString()}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
