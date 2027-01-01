import type { FormEvent } from 'react';
import { Loader2, Plus } from 'lucide-react';

export interface TopicProfileOption {
  id: string;
  displayName: string;
  searchPhrases: string[];
}

export interface ResolvedQueueProfileSelection<T extends TopicProfileOption = TopicProfileOption> {
  profileId: string;
  matchedProfile: T | null;
  isUnknownProfile: boolean;
  searchPhrasesText: string;
}

export interface RequestSequenceGuard {
  next: () => number;
  isLatest: (requestId: number) => boolean;
  invalidate: () => void;
}

export function createRequestSequenceGuard(): RequestSequenceGuard {
  let latestId = 0;
  return {
    next: () => {
      latestId += 1;
      return latestId;
    },
    isLatest: (requestId: number) => requestId === latestId,
    invalidate: () => {
      latestId += 1;
    },
  };
}

export function resolveQueueItemProfileSelection<T extends TopicProfileOption>(
  itemProfileId: string | undefined | null,
  defaultTopicProfileId: string | undefined | null,
  profiles: T[] | undefined | null,
): ResolvedQueueProfileSelection<T> {
  const fallbackId = defaultTopicProfileId?.trim() || 'procrastination';
  const rawId = typeof itemProfileId === 'string' ? itemProfileId.trim() : '';
  const profileId = rawId || fallbackId;
  const availableProfiles = Array.isArray(profiles) ? profiles : [];
  const matchedProfile = availableProfiles.find((p) => p.id === profileId) ?? null;
  const isUnknownProfile = availableProfiles.length > 0 && !matchedProfile;

  return {
    profileId,
    matchedProfile,
    isUnknownProfile,
    searchPhrasesText: matchedProfile ? matchedProfile.searchPhrases.join('\n') : '',
  };
}

export function getProfileDisplayLabel(
  profileId: string,
  matchedProfile: TopicProfileOption | null,
  isUnknownProfile: boolean,
): string {
  if (matchedProfile) return matchedProfile.displayName;
  if (isUnknownProfile && profileId) return `Unknown profile (${profileId})`;
  return profileId || 'Procrastination';
}

interface QueueTopicFormProps {
  newTopic: string;
  onNewTopicChange: (value: string) => void;
  newTopicProfileId: string;
  onNewTopicProfileIdChange: (value: string) => void;
  topicProfiles: TopicProfileOption[];
  canWriteResearch: boolean;
  addingTopic: boolean;
  onSubmit: (e: FormEvent) => void;
}

export function QueueTopicForm({
  newTopic,
  onNewTopicChange,
  newTopicProfileId,
  onNewTopicProfileIdChange,
  topicProfiles,
  canWriteResearch,
  addingTopic,
  onSubmit,
}: QueueTopicFormProps) {
  return (
    <form
      onSubmit={onSubmit}
      className="flex w-full max-w-2xl flex-col gap-2 sm:flex-row sm:items-center"
    >
      <input
        type="text"
        value={newTopic}
        onChange={(e) => onNewTopicChange(e.target.value)}
        placeholder="Queue new research topic..."
        disabled={!canWriteResearch}
        className="min-w-0 flex-1 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-700 focus:outline-none disabled:bg-stone-100"
      />
      <select
        id="new-topic-profile-select"
        aria-label="New topic profile"
        value={newTopicProfileId}
        onChange={(e) => onNewTopicProfileIdChange(e.target.value)}
        disabled={!canWriteResearch || topicProfiles.length === 0}
        className="w-full shrink-0 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-900 focus:border-stone-700 focus:outline-none disabled:bg-stone-100 sm:w-52"
      >
        {topicProfiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.displayName}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={!canWriteResearch || addingTopic || !newTopic.trim()}
        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-stone-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {addingTopic ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Plus className="h-4 w-4" />
        )}
        Queue Topic
      </button>
    </form>
  );
}

interface TopicProfileSelectProps {
  selectedProfileId: string;
  topicProfiles: TopicProfileOption[];
  isUnknownProfile: boolean;
  disabled: boolean;
  onChange: (nextProfileId: string) => void;
}

export function TopicProfileSelect({
  selectedProfileId,
  topicProfiles,
  isUnknownProfile,
  disabled,
  onChange,
}: TopicProfileSelectProps) {
  return (
    <div className="w-full sm:w-56">
      <label
        htmlFor="profile-select"
        className="block text-xs font-semibold tracking-wide text-stone-500 uppercase"
      >
        Topic Evaluation Profile
      </label>
      <select
        id="profile-select"
        value={selectedProfileId}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={`mt-1.5 w-full rounded-md border bg-white px-3 py-2 text-sm font-medium focus:outline-none disabled:bg-stone-100 ${
          isUnknownProfile
            ? 'border-amber-400 text-amber-900 focus:border-amber-600'
            : 'border-stone-300 text-stone-900 focus:border-stone-700'
        }`}
      >
        {isUnknownProfile && (
          <option value={selectedProfileId}>
            Unknown profile ({selectedProfileId})
          </option>
        )}
        {topicProfiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.displayName}
          </option>
        ))}
      </select>
      {isUnknownProfile && (
        <p className="mt-1 text-xs text-amber-800">
          Stored profile <span className="font-mono">{selectedProfileId}</span> is not registered.
          Search phrases were cleared.
        </p>
      )}
    </div>
  );
}
