import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  QueueTopicForm,
  TopicProfileSelect,
  createRequestSequenceGuard,
  getProfileDisplayLabel,
  resolveQueueItemProfileSelection,
} from '../src/components/QueueProfileControls.js';
import { listTopicProfiles } from '../src/server/topicProfiles.js';

const PROFILES = listTopicProfiles();

describe('QueueProfileControls', () => {
  it('restores the matching registered profile and its search phrases when selecting a queue item', () => {
    const historical = PROFILES.find((p) => p.id === 'historical-research')!;
    const resolved = resolveQueueItemProfileSelection(
      'historical-research',
      'procrastination',
      PROFILES,
    );

    expect(resolved.profileId).toBe('historical-research');
    expect(resolved.matchedProfile?.id).toBe('historical-research');
    expect(resolved.isUnknownProfile).toBe(false);
    expect(resolved.searchPhrasesText).toBe(historical.searchPhrases.join('\n'));
    expect(
      getProfileDisplayLabel(resolved.profileId, resolved.matchedProfile, resolved.isUnknownProfile),
    ).toBe('Historical Research');
  });

  it('preserves unknown profile IDs, clears search phrases, and never falls back to Procrastination', () => {
    const resolved = resolveQueueItemProfileSelection(
      'legacy-unregistered-profile',
      'procrastination',
      PROFILES,
    );

    expect(resolved.profileId).toBe('legacy-unregistered-profile');
    expect(resolved.matchedProfile).toBeNull();
    expect(resolved.isUnknownProfile).toBe(true);
    expect(resolved.searchPhrasesText).toBe('');
    expect(
      getProfileDisplayLabel(resolved.profileId, resolved.matchedProfile, resolved.isUnknownProfile),
    ).toBe('Unknown profile (legacy-unregistered-profile)');

    const html = renderToStaticMarkup(
      createElement(TopicProfileSelect, {
        selectedProfileId: resolved.profileId,
        topicProfiles: PROFILES,
        isUnknownProfile: resolved.isUnknownProfile,
        disabled: false,
        onChange: () => {},
      }),
    );

    expect(html).toContain('value="legacy-unregistered-profile" selected=""');
    expect(html).toContain('Unknown profile (legacy-unregistered-profile)');
    expect(html).toContain('is not registered.');
    expect(html).toContain('Search phrases were cleared.');
    expect(html).not.toContain('value="procrastination" selected=""');
  });

  it('renders an explicit profile selector for new topics independent of the viewed item profile', () => {
    const htmlWithDefaultNewTopic = renderToStaticMarkup(
      createElement(QueueTopicForm, {
        newTopic: 'New Historical Inquiry',
        onNewTopicChange: () => {},
        newTopicProfileId: 'procrastination',
        onNewTopicProfileIdChange: () => {},
        topicProfiles: PROFILES,
        canWriteResearch: true,
        addingTopic: false,
        onSubmit: () => {},
      }),
    );

    expect(htmlWithDefaultNewTopic).toContain('id="new-topic-profile-select"');
    expect(htmlWithDefaultNewTopic).toContain('value="procrastination" selected=""');
    expect(htmlWithDefaultNewTopic).toContain('value="historical-research"');
    expect(htmlWithDefaultNewTopic).toContain('Historical Research');

    const htmlWithHistoricalNewTopic = renderToStaticMarkup(
      createElement(QueueTopicForm, {
        newTopic: 'Archival Case Study',
        onNewTopicChange: () => {},
        newTopicProfileId: 'historical-research',
        onNewTopicProfileIdChange: () => {},
        topicProfiles: PROFILES,
        canWriteResearch: true,
        addingTopic: false,
        onSubmit: () => {},
      }),
    );

    expect(htmlWithHistoricalNewTopic).toContain('value="historical-research" selected=""');
    expect(htmlWithHistoricalNewTopic).not.toContain('value="procrastination" selected=""');
  });

  it('ignores older delayed loadState responses when a newer Historical Research selection settles first', async () => {
    const guard = createRequestSequenceGuard();
    const queue = [
      { id: 'topic-oldest', topic: 'Old Procrastination Topic', topic_profile_id: 'procrastination' },
      { id: 'topic-apollo-13', topic: 'Apollo 13 Mission History', topic_profile_id: 'historical-research' },
    ];

    let activeContentId = queue[0].id;
    let activeProfileId = 'procrastination';
    let searchPhrases = '';

    const resolvers = new Map<string, (data: { activeContentId: string; queue: typeof queue }) => void>();
    const fetchState = (contentId?: string) =>
      new Promise<{ activeContentId: string; queue: typeof queue }>((resolvePromise) => {
        const resolvedId = contentId ?? queue[0].id;
        resolvers.set(contentId ?? '__unparameterized__', (data) =>
          resolvePromise({ ...data, activeContentId: resolvedId }),
        );
      });

    const loadState = async (contentId?: string) => {
      const requestId = guard.next();
      const data = await fetchState(contentId);
      if (!guard.isLatest(requestId)) return;
      activeContentId = data.activeContentId;
      const item = data.queue.find((q) => q.id === data.activeContentId);
      const resolved = resolveQueueItemProfileSelection(
        item?.topic_profile_id,
        'procrastination',
        PROFILES,
      );
      activeProfileId = resolved.profileId;
      searchPhrases = resolved.searchPhrasesText;
    };

    // Older unparameterized or previous-topic request starts first, then Apollo 13 starts
    const slowOldRequest = loadState(undefined);
    const fastHistoricalRequest = loadState('topic-apollo-13');

    // Newer Historical Research response resolves first
    resolvers.get('topic-apollo-13')?.({ activeContentId: 'topic-apollo-13', queue });
    await fastHistoricalRequest;

    // Older Procrastination response settles later and must be ignored
    resolvers.get('__unparameterized__')?.({ activeContentId: 'topic-oldest', queue });
    await slowOldRequest;

    expect(activeContentId).toBe('topic-apollo-13');
    expect(activeProfileId).toBe('historical-research');
    expect(searchPhrases).toBe(
      PROFILES.find((p) => p.id === 'historical-research')!.searchPhrases.join('\n'),
    );

    // Invalidating on logout also prevents any in-flight loadState from committing
    const inFlightBeforeLogout = loadState('topic-oldest');
    guard.invalidate();
    resolvers.get('topic-oldest')?.({ activeContentId: 'topic-oldest', queue });
    await inFlightBeforeLogout;

    expect(activeContentId).toBe('topic-apollo-13');
    expect(activeProfileId).toBe('historical-research');
  });

  it('keeps loadJobs independent of selectedContentId and guards loadState against stale overwrites in App.tsx', () => {
    const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

    // loadJobs must read selectedContentIdRef.current and omit selectedContentId from its deps
    const loadJobsBlockMatch = appSource.match(/const loadJobs = useCallback\(([\s\S]*?)\n  \);/);
    expect(loadJobsBlockMatch).not.toBeNull();
    const loadJobsBlock = loadJobsBlockMatch![1];
    expect(loadJobsBlock).toContain('selectedContentIdRef.current');
    expect(loadJobsBlock).toContain('[apiFetch, loadState],');
    expect(loadJobsBlock).not.toContain('[apiFetch, loadState, selectedContentId]');

    // loadState must sequence requests via stateRequestGuardRef
    const loadStateBlockMatch = appSource.match(/const loadState = useCallback\(([\s\S]*?)\n  \);/);
    expect(loadStateBlockMatch).not.toBeNull();
    const loadStateBlock = loadStateBlockMatch![1];
    expect(loadStateBlock).toContain('stateRequestGuardRef.current.next()');
    expect(loadStateBlock).toContain('stateRequestGuardRef.current.isLatest(requestId)');

    // clearAuthenticatedSession must invalidate pending state requests and reset the ref
    const clearSessionMatch = appSource.match(
      /const clearAuthenticatedSession = useCallback\(([\s\S]*?)\n  \}, \[\]\);/,
    );
    expect(clearSessionMatch).not.toBeNull();
    expect(clearSessionMatch![1]).toContain('stateRequestGuardRef.current.invalidate()');
    expect(clearSessionMatch![1]).toContain("selectedContentIdRef.current = ''");

    // Selecting a topic or creating a new topic must sync the ref and pass explicit topic ID to loadState
    const addTopicMatch = appSource.match(/async function handleAddTopic\(([\s\S]*?)\n  \}/);
    expect(addTopicMatch).not.toBeNull();
    expect(addTopicMatch![1]).toContain('selectedContentIdRef.current = data.id');
    expect(addTopicMatch![1]).toContain('handleProfileChange(data.topic_profile_id || newTopicProfileId)');
    expect(addTopicMatch![1]).toContain('await loadState(data.id)');

    const topicSelectOnChangeMatch = appSource.match(
      /id="topic-select"[\s\S]*?onChange=\{\(e\) => \{([\s\S]*?)\}\}/,
    );
    expect(topicSelectOnChangeMatch).not.toBeNull();
    expect(topicSelectOnChangeMatch![1]).toContain('selectedContentIdRef.current = id');
    expect(topicSelectOnChangeMatch![1]).toContain('void loadState(id)');
  });
});
