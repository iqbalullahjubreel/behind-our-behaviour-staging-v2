import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  QueueTopicForm,
  TopicProfileSelect,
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
});
