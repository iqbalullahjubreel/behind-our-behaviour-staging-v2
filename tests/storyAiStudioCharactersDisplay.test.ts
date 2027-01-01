import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StoryAiStudioTab } from '../src/components/StoryAiStudioTab.js';

interface CharacterFixture {
  temp_key: string;
  name: string;
  description: string;
  visual_appearance?: string;
  personality_traits?: string[];
  motivations?: string[];
  goals?: string[];
  history?: string;
  relationship_notes?: string[];
  continuity_constraints?: string[];
  is_fictionalized: boolean;
}

const THREE_CHARACTERS: CharacterFixture[] = [
  {
    temp_key: 'char-1',
    name: 'Elena Vance',
    description: 'Analytical protagonist investigating her missing brother.',
    visual_appearance: 'Dark hair pulled back, smart casual attire under screen glow.',
    personality_traits: ['Obsessive', 'Analytical', 'Resilient'],
    motivations: ['Find the truth about her brother', 'Expose corporate corruption'],
    goals: ['Decode the voice note completely', 'Locate her brother'],
    history: 'Spent three years pursuing leads while working alongside Marcus.',
    relationship_notes: ['Deeply bonded to Julian', 'Trusts Marcus at the start'],
    continuity_constraints: [
      'Must remain the driving investigative force on-screen',
      'Unaware of Marcus embezzlement until the voice note arrives',
    ],
    is_fictionalized: true,
  },
  {
    temp_key: 'char-2',
    name: 'Julian Vance',
    description: 'Missing younger brother hiding after uncovering fraud.',
    visual_appearance: 'Worn casual clothing and tired eyes from isolation.',
    personality_traits: ['Resourceful', 'Cautious'],
    motivations: ['Protect Elena from retaliation'],
    goals: ['Deliver a delayed warning safely'],
    history: 'Went underground for three years after being framed.',
    relationship_notes: ['Protective older-sister bond with Elena'],
    continuity_constraints: ['Appears primarily through audio notes until resolution'],
    is_fictionalized: true,
  },
  {
    temp_key: 'char-3',
    name: 'Marcus Sterling',
    description: 'Charismatic executive who framed Julian.',
    visual_appearance: 'Impeccably tailored business attire and calm posture.',
    personality_traits: ['Calculating', 'Deceptive'],
    motivations: ['Cover up shell-vendor embezzlement'],
    goals: ['Discredit Elena inquiry'],
    history: 'Senior partner at Apex Analytics who manipulated accounts.',
    relationship_notes: ['Poses as mentor to Elena while obstructing her'],
    continuity_constraints: ['Maintains a respectable public corporate image'],
    is_fictionalized: true,
  },
];

function makeDraft(characters: CharacterFixture[]) {
  return {
    id: 'sdev-ui-char-test',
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
      premise: 'Delayed voice note from a missing brother.',
      audience_promise: 'Grounded psychological mystery.',
      opening_hook: 'Three years later, her phone lit up.',
      central_conflict: 'Trust vs betrayal.',
      stakes: 'Truth and safety.',
      escalation: 'Clues point to a partner.',
      major_revelations_or_twists: 'Her brother is alive.',
      ending_and_payoff: 'Embezzlement is exposed.',
      unresolved_questions_or_cliffhangers: 'Will she confront Marcus alone?',
    },
    story_bible: {
      world_description: 'Grounded corporate noir.',
      setting: 'Apartment and office.',
      rules_and_constraints: [],
      themes: ['Trust'],
      continuity_notes: [],
    },
    characters,
    episodes: [],
    scene_outline: [],
    proposed_claims: [],
    generated_at: '2026-12-31T00:00:00.000Z',
    updated_at: '2026-12-31T00:00:00.000Z',
  };
}

function renderTab(characters: CharacterFixture[]) {
  return renderToStaticMarkup(
    createElement(StoryAiStudioTab, {
      storyId: 'story-char-ui-test',
      storyClassification: 'fictional',
      workflowStatus: 'draft',
      canWrite: true,
      aiDevelopmentDraft: makeDraft(characters),
      aiScriptDraft: null,
      apiFetch: async () => new Response('{}', { status: 200 }),
      onStoryUpdated: () => {},
      onNotice: () => {},
      onError: () => {},
    }),
  );
}

describe('StoryAiStudioTab — Character proposal display', () => {
  it('renders all available character fields across all three characters in their original order', () => {
    const html = renderTab(THREE_CHARACTERS);

    // Count heading and exact order of the three characters
    expect(html).toContain('Characters (3):');
    const elenaIdx = html.indexOf('Elena Vance');
    const julianIdx = html.indexOf('Julian Vance');
    const marcusIdx = html.indexOf('Marcus Sterling');
    expect(elenaIdx).toBeGreaterThan(-1);
    expect(julianIdx).toBeGreaterThan(elenaIdx);
    expect(marcusIdx).toBeGreaterThan(julianIdx);

    // Field headings/labels visible
    expect(html).toContain('Fictionalized');
    expect(html).toContain('Visual Appearance');
    expect(html).toContain('Personality Traits:');
    expect(html).toContain('History');
    expect(html).toContain('Motivations (2)');
    expect(html).toContain('Goals (2)');
    expect(html).toContain('Relationship Notes (2)');
    expect(html).toContain('Continuity Constraints (2)');

    // Content from every field for Elena, Julian, and Marcus rendered
    expect(html).toContain('Analytical protagonist investigating her missing brother.');
    expect(html).toContain('Dark hair pulled back, smart casual attire under screen glow.');
    expect(html).toContain('Obsessive, Analytical, Resilient');
    expect(html).toContain('Spent three years pursuing leads while working alongside Marcus.');
    expect(html).toContain('<li>Find the truth about her brother</li>');
    expect(html).toContain('<li>Decode the voice note completely</li>');
    expect(html).toContain('<li>Deeply bonded to Julian</li>');
    expect(html).toContain('<li>Must remain the driving investigative force on-screen</li>');

    expect(html).toContain('Worn casual clothing and tired eyes from isolation.');
    expect(html).toContain('Resourceful, Cautious');
    expect(html).toContain('Went underground for three years after being framed.');
    expect(html).toContain('<li>Deliver a delayed warning safely</li>');
    expect(html).toContain('<li>Appears primarily through audio notes until resolution</li>');

    expect(html).toContain('Impeccably tailored business attire and calm posture.');
    expect(html).toContain('Calculating, Deceptive');
    expect(html).toContain('Senior partner at Apex Analytics who manipulated accounts.');
    expect(html).toContain('<li>Cover up shell-vendor embezzlement</li>');
    expect(html).toContain('<li>Maintains a respectable public corporate image</li>');
  });

  it('handles missing, empty, or whitespace-only optional character fields safely without crashing', () => {
    const html = renderTab([
      {
        temp_key: 'char-missing',
        name: 'Minimal Character',
        description: '   ',
        is_fictionalized: false,
      },
      {
        temp_key: 'char-empty',
        name: 'Blank Fields Character',
        description: 'Has empty optional arrays.',
        visual_appearance: '   ',
        personality_traits: ['  ', ''],
        motivations: [],
        goals: [''],
        history: '',
        relationship_notes: [],
        continuity_constraints: ['   '],
        is_fictionalized: false,
      },
    ]);

    expect(html).toContain('Characters (2):');
    expect(html).toContain('Minimal Character');
    expect(html).toContain('Blank Fields Character');
    expect(html).toContain('Has empty optional arrays.');
    expect(html).toContain('Visual Appearance');
    expect(html).toContain('Personality Traits:');
    expect(html).toContain('History');
    expect(html).toContain('Motivations');
    expect(html).toContain('Goals');
    expect(html).toContain('Relationship Notes');
    expect(html).toContain('Continuity Constraints');
    expect(html).not.toContain('<ul');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('Fictionalized');
  });
});
