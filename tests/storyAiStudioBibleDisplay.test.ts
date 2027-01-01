import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StoryAiStudioTab } from '../src/components/StoryAiStudioTab.js';

function makeDraft(storyBibleOverride?: Record<string, unknown>) {
  return {
    id: 'sdev-ui-test-1',
    review_status: 'draft' as const,
    review_notes: null,
    tone: 'tense',
    pacing: 'balanced',
    style: 'faceless-thriller',
    model: 'gemini-3.5-flash-lite',
    originality_check: {
      is_original: true,
      flagged_overlaps: [],
      checked_studies_count: 0,
      note: 'Original.',
    },
    flagged_items: [],
    warnings: [],
    brief: {
      premise: 'Elena receives a delayed voice note from her missing brother.',
      audience_promise: 'A grounded mystery thriller.',
      opening_hook: 'Three years after he vanished, her phone lit up.',
      central_conflict: 'Trust vs betrayal.',
      stakes: 'Family truth and safety.',
      escalation: 'Clues narrow to one trusted partner.',
      major_revelations_or_twists: 'Her brother is alive and hiding.',
      ending_and_payoff: 'Evidence exposes the embezzlement.',
      unresolved_questions_or_cliffhangers: 'Will she confront him alone?',
    },
    story_bible: (storyBibleOverride ?? {
      world_description:
        'A grounded modern urban noir environment shaped by corporate pressure and isolation.',
      setting: 'A dimly lit city apartment at 2:00 AM and the former startup office.',
      rules_and_constraints: [
        'No supernatural elements; all twists remain realistic.',
        'Character knowledge is strictly limited to witnessed facts.',
      ],
      continuity_notes: [
        'Preserve the strict three-year disappearance timeline.',
        'Keep the delayed voice note audio cue consistent.',
      ],
      themes: ['Trust and betrayal', 'Family loyalty', 'Accountability'],
    }) as {
      world_description?: string;
      setting?: string;
      rules_and_constraints?: string[];
      themes?: string[];
      continuity_notes?: string[];
    },
    characters: [
      {
        temp_key: 'char-1',
        name: 'Elena Vance',
        description: 'Analytical protagonist searching for her brother.',
        is_fictionalized: true,
      },
    ],
    episodes: [],
    scene_outline: [],
    proposed_claims: [],
    generated_at: '2026-12-31T00:00:00.000Z',
    updated_at: '2026-12-31T00:00:00.000Z',
  };
}

function renderTab(draft: ReturnType<typeof makeDraft>) {
  return renderToStaticMarkup(
    createElement(StoryAiStudioTab, {
      storyId: 'story-test-ui',
      storyClassification: 'fictional',
      workflowStatus: 'draft',
      canWrite: true,
      aiDevelopmentDraft: draft,
      aiScriptDraft: null,
      apiFetch: async () => new Response('{}', { status: 200 }),
      onStoryUpdated: () => {},
      onNotice: () => {},
      onError: () => {},
    }),
  );
}

describe('StoryAiStudioTab — Story Bible proposal display', () => {
  it('displays all five Story Bible fields including readable lists for rules and continuity notes', () => {
    const html = renderTab(makeDraft());

    // All five headings/labels visible
    expect(html).toContain('World Description');
    expect(html).toContain('Setting:');
    expect(html).toContain('World Rules &amp; Constraints (2)');
    expect(html).toContain('Continuity Notes (2)');
    expect(html).toContain('Themes:');

    // Exact content rendered
    expect(html).toContain(
      'A grounded modern urban noir environment shaped by corporate pressure and isolation.',
    );
    expect(html).toContain('A dimly lit city apartment at 2:00 AM and the former startup office.');
    expect(html).toContain('<li>No supernatural elements; all twists remain realistic.</li>');
    expect(html).toContain('<li>Character knowledge is strictly limited to witnessed facts.</li>');
    expect(html).toContain('<li>Preserve the strict three-year disappearance timeline.</li>');
    expect(html).toContain('<li>Keep the delayed voice note audio cue consistent.</li>');
    expect(html).toContain('Trust and betrayal, Family loyalty, Accountability');

    // Readable list markup used
    expect(html).toContain('<ul');

    // Existing character rendering and selective apply controls remain intact
    expect(html).toContain('Elena Vance');
    expect(html).toContain('Apply Selected Sections');
  });

  it('handles missing or empty optional Story Bible fields gracefully without crashing', () => {
    const htmlEmpty = renderTab(
      makeDraft({
        world_description: '',
        setting: '   ',
        rules_and_constraints: [],
        continuity_notes: [],
        themes: [],
      }),
    );
    expect(htmlEmpty).toContain('World Description');
    expect(htmlEmpty).toContain('World Rules &amp; Constraints');
    expect(htmlEmpty).toContain('Continuity Notes');
    expect(htmlEmpty).not.toContain('<ul');
    expect(htmlEmpty).not.toContain('undefined');

    const htmlMissing = renderTab(makeDraft({}));
    expect(htmlMissing).toContain('World Description');
    expect(htmlMissing).toContain('Setting:');
    expect(htmlMissing).toContain('World Rules &amp; Constraints');
    expect(htmlMissing).toContain('Continuity Notes');
    expect(htmlMissing).toContain('Themes:');
    expect(htmlMissing).not.toContain('<ul');
    expect(htmlMissing).not.toContain('undefined');
  });

  it('renders a multiline refinement textarea with a 6,000-character counter and disables Refine when empty', () => {
    const html = renderTab(makeDraft());

    // Multiline textarea with aria-label (no silent maxLength truncation)
    expect(html).toContain('<textarea');
    expect(html).toContain('aria-label="Refinement instructions"');
    expect(html).not.toMatch(/<textarea[^>]*maxlength=/i);

    // Live character counter with 6,000 limit
    expect(html).toContain('0 / 6,000 characters');

    // Refine button is disabled when instructions are empty
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Refine<\/button>/);
  });
});
