import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.js';
import { MockTestAuthProvider } from '../src/server/auth.js';
import { loadServerConfig } from '../src/server/config.js';
import { DEFAULT_CONTENT_ID, resetMockStoreForTests, store } from '../src/server/store.js';

describe('Stage 1H — Story Intelligence Foundation', () => {
  const testConfig = loadServerConfig({ APP_ENV: 'staging', NODE_ENV: 'test' });
  const authProvider = new MockTestAuthProvider();
  const app = createApp({ config: testConfig, registerFallbacks: true, authProvider });

  let adminToken = '';
  let researcherToken = '';
  let viewerToken = '';

  beforeEach(async () => {
    resetMockStoreForTests();
    authProvider.reset();

    const [adminLogin, researcherLogin, viewerLogin] = await Promise.all([
      request(app).post('/api/auth/login').send({ identityId: 'test-admin' }),
      request(app).post('/api/auth/login').send({ identityId: 'test-researcher' }),
      request(app).post('/api/auth/login').send({ identityId: 'test-viewer' }),
    ]);

    adminToken = adminLogin.body.token;
    researcherToken = researcherLogin.body.token;
    viewerToken = viewerLogin.body.token;
  });

  it('creates, validates, filters, retrieves, and edits story projects with extensible genres', async () => {
    // Validation errors
    expect(
      (
        await request(app)
          .post('/api/stories')
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ title: '   ' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/stories')
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ title: 'Bad Class', classification: 'rumour' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/stories')
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ title: 'Bad Structure', structureType: 'trilogy' })
      ).status,
    ).toBe(400);

    // Custom genre works without redesigning schema
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'The Quiet Signal',
        description: 'A late-night radio operator hears a broadcast from her own apartment.',
        genre: 'neo-noir-survival',
        tags: ['mystery', 'twist', 'cliffhanger'],
        classification: 'fictional',
        structureType: 'series',
        targetDurationSeconds: 75,
        intendedPlatform: 'YouTube Shorts',
        intendedAudience: 'Thriller fans',
        brief: {
          premise: 'An isolated operator intercepts a voice giving instructions 10 minutes ahead.',
          opening_hook: 'She recorded her own voice warning her not to answer the door.',
          central_conflict: 'Follow the warning or break the loop.',
          stakes: 'If she stays silent, someone upstairs vanishes.',
        },
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.genre).toBe('neo-noir-survival');
    expect(createRes.body.workflow_status).toBe('draft');
    expect(createRes.body.script_production_eligible).toBe(false);
    expect(createRes.body.persistence).toBe('in-memory');
    expect(createRes.body.created_by).toEqual({
      userId: 'test-researcher',
      role: 'RESEARCHER',
    });
    expect(createRes.body.brief.classification).toBe('fictional');

    const storyId = createRes.body.id as string;

    // List and filter
    const listRes = await request(app)
      .get('/api/stories?genre=neo-noir-survival&classification=fictional&structureType=series')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.stories).toHaveLength(1);
    expect(listRes.body.persistence).toBe('in-memory');
    expect(Array.isArray(listRes.body.suggestedGenres)).toBe(true);

    // Edit brief and metadata
    const patchRes = await request(app)
      .patch(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        targetDurationSeconds: 90,
        brief: {
          ending_and_payoff: 'The broadcast came from the apartment basement tape deck.',
        },
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.target_duration_seconds).toBe(90);
    expect(patchRes.body.brief.ending_and_payoff).toContain('basement tape deck');
    expect(patchRes.body.brief.opening_hook).toContain('recorded her own voice');

    // Detail retrieval
    const getRes = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.id).toBe(storyId);
    expect(getRes.body.continuity_report).toBeDefined();

    // Missing story 404
    expect(
      (
        await request(app)
          .get('/api/stories/does-not-exist')
          .set('Authorization', `Bearer ${viewerToken}`)
      ).status,
    ).toBe(404);
  });

  it('distinguishes fictional, documented_real, and inspired_by_real_events integrity rules', async () => {
    // 1. Fictional story: no citations required, creative addition allowed
    const ficRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ title: 'The Clockwork Staircase', classification: 'fictional', genre: 'mystery' });
    expect(ficRes.status).toBe(201);
    expect(ficRes.body.research_integration.factual_integrity_summary.integrity_status).toBe(
      'not_required_fictional',
    );
    expect(ficRes.body.research_integration.factual_integrity_summary.requires_research_citations).toBe(
      false,
    );

    const ficClaim = await request(app)
      .post(`/api/stories/${ficRes.body.id}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'A secret hallway moves three floors every midnight.',
        claim_category: 'creative_addition',
      });
    expect(ficClaim.status).toBe(201);
    expect(ficClaim.body.claim.verification_status).toBe('not_applicable_creative');

    // 2. Documented real story: requires sources, flags creative additions, blocks fictionalized chars
    const docRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Why We Delay Stressful Tasks',
        classification: 'documented_real',
        genre: 'documented-real-life',
      });
    expect(docRes.status).toBe(201);
    expect(docRes.body.research_integration.factual_integrity_summary.integrity_status).toBe(
      'needs_sources',
    );

    const docCreativeAttempt = await request(app)
      .post(`/api/stories/${docRes.body.id}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Invented dialogue in a dormitory hallway.',
        claim_category: 'creative_addition',
      });
    expect(docCreativeAttempt.status).toBe(201);
    expect(docCreativeAttempt.body.claim.verification_status).toBe('flagged_unsupported');

    const badChar = await request(app)
      .post(`/api/stories/${docRes.body.id}/characters`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ name: 'Composite Student', is_fictionalized: true });
    expect(badChar.status).toBe(400);

    // 3. Inspired by real events: separates documented inspiration from fictionalized elements
    const inspRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Two Weeks Before Finals',
        classification: 'inspired_by_real_events',
        genre: 'human-drama',
        documentedInspiration: 'Inspired by longitudinal student procrastination research.',
        fictionalizedElements: ['Composite protagonist Maya', 'Dramatized hallway confrontation'],
      });
    expect(inspRes.status).toBe(201);
    expect(inspRes.body.research_integration.documented_inspiration).toContain('longitudinal');
    expect(inspRes.body.research_integration.fictionalized_elements).toHaveLength(2);

    const inspCreative = await request(app)
      .post(`/api/stories/${inspRes.body.id}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Maya throws her laptop bag into the locker.',
        claim_category: 'creative_addition',
      });
    expect(inspCreative.status).toBe(201);
    expect(inspCreative.body.claim.verification_status).toBe('not_applicable_creative');
  });

  it('manages story bibles, persistent characters with stable IDs, series episodes, and continuity references', async () => {
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Harbor Watch',
        genre: 'psychological-thriller',
        classification: 'fictional',
        structureType: 'series',
        seriesTitle: 'Harbor Watch Season 1',
      });
    const storyId = createRes.body.id as string;

    // Update Story Bible
    const bibleRes = await request(app)
      .put(`/api/stories/${storyId}/bible`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        world_description: 'A fog-bound coastal station cut off every November.',
        setting: 'North Lighthouse',
        rules_and_constraints: ['Radio fails during red tide', 'No boat can dock after 22:00'],
        themes: ['isolation', 'trust', 'memory'],
        timeline: [{ date_or_period: 'Day 1', event: 'Supply boat misses check-in', impact: 'Panic begins' }],
        important_events: [{ title: 'Storm Cuts Cable', description: 'Landline goes silent.', canonical: true }],
        continuity_notes: ['The brass key stays in the lantern room until Episode 3.'],
      });
    expect(bibleRes.status).toBe(200);
    expect(bibleRes.body.story_bible.important_events).toHaveLength(1);
    const worldEventId = bibleRes.body.story_bible.important_events[0].id as string;

    // Characters with stable IDs & relationships
    const char1Res = await request(app)
      .post(`/api/stories/${storyId}/characters`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        name: 'Elena Ward',
        description: 'Veteran lighthouse keeper',
        personality_traits: ['observant', 'guarded'],
        motivations: ['Keep the station running'],
        goals: ['Find the missing logbook'],
        continuity_constraints: ['Afraid of deep water'],
      });
    expect(char1Res.status).toBe(201);
    const elenaId = char1Res.body.character.id as string;

    const char2Res = await request(app)
      .post(`/api/stories/${storyId}/characters`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        name: 'Tomas Reed',
        description: 'New relief engineer',
        relationships: [{ target_character_id: elenaId, relation_type: 'colleague', description: 'Arrived unannounced' }],
      });
    expect(char2Res.status).toBe(201);
    const tomasId = char2Res.body.character.id as string;

    // Reject self-relationship and unknown relationship target
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/characters/${elenaId}`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ relationships: [{ target_character_id: elenaId, relation_type: 'self', description: '' }] })
      ).status,
    ).toBe(400);

    // Update character preserves stable ID
    const updateElena = await request(app)
      .patch(`/api/stories/${storyId}/characters/${elenaId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        development_over_time: [{ note: 'Begins trusting Tomas after the cable snaps.' }],
      });
    expect(updateElena.status).toBe(200);
    expect(updateElena.body.character.id).toBe(elenaId);
    expect(updateElena.body.character.development_over_time).toHaveLength(1);

    // Add Episodes out of order (EP 2 then EP 1) — prev/next auto-linked in order!
    const ep2Res = await request(app)
      .post(`/api/stories/${storyId}/episodes`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        episode_number: 2,
        title: 'The Second Logbook',
        summary: 'Elena finds entries written in Tomas’s handwriting.',
        character_ids: [elenaId, tomasId],
        unresolved_plot_points: ['Who tore out page 14?'],
      });
    expect(ep2Res.status).toBe(201);
    const ep2Id = ep2Res.body.episode.id as string;

    const ep1Res = await request(app)
      .post(`/api/stories/${storyId}/episodes`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        episode_number: 1,
        title: 'Red Tide Silence',
        summary: 'The storm cuts the cable and Tomas arrives.',
        character_ids: [elenaId, tomasId],
        continuity_references: [
          { target_type: 'world_event', target_id: worldEventId, note: 'Cable snaps at end of EP 1' },
          { target_type: 'character', target_id: elenaId, note: 'Elena guards lantern room' },
        ],
      });
    expect(ep1Res.status).toBe(201);
    const ep1Id = ep1Res.body.episode.id as string;

    // Duplicate episode number rejected with 409
    expect(
      (
        await request(app)
          .post(`/api/stories/${storyId}/episodes`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ episode_number: 1, title: 'Duplicate EP 1' })
      ).status,
    ).toBe(409);

    // Invalid continuity reference rejected with 400
    expect(
      (
        await request(app)
          .post(`/api/stories/${storyId}/episodes`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({
            episode_number: 3,
            title: 'Bad Ref Episode',
            continuity_references: [{ target_type: 'episode', target_id: 'ep-missing', note: '' }],
          })
      ).status,
    ).toBe(400);

    // Verify sorted ordering and previous/next episode links
    const detail = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.episodes.map((e: { episode_number: number }) => e.episode_number)).toEqual([1, 2]);
    expect(detail.body.episodes[0].previous_episode_id).toBeNull();
    expect(detail.body.episodes[0].next_episode_id).toBe(ep2Id);
    expect(detail.body.episodes[1].previous_episode_id).toBe(ep1Id);
    expect(detail.body.episodes[1].next_episode_id).toBeNull();
    expect(detail.body.continuity_report.issues).toEqual([]);
    expect(detail.body.continuity_report.character_episode_map[elenaId]).toHaveLength(2);

    // Standalone story rejects second episode
    const standalone = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ title: 'One-Shot Story', structureType: 'standalone' });
    expect(
      (
        await request(app)
          .post(`/api/stories/${standalone.body.id}/episodes`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ episode_number: 1, title: 'Only Episode' })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .post(`/api/stories/${standalone.body.id}/episodes`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ episode_number: 2, title: 'Disallowed Second Episode' })
      ).status,
    ).toBe(400);
  });

  it('links existing research dossiers, validates factual claims, and blocks ungrounded approvals', async () => {
    // Generate a real dossier first using existing Stage 1G endpoint
    const dossierRes = await request(app)
      .post('/api/dossiers')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ contentId: DEFAULT_CONTENT_ID });
    expect(dossierRes.status).toBe(201);
    const dossierId = dossierRes.body.id as string;
    const validRefId = dossierRes.body.references[0].reference_id as string;

    const storyRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'The Semester Stress Paradox',
        classification: 'documented_real',
        genre: 'documented-real-life',
      });
    const storyId = storyRes.body.id as string;

    // Missing dossier returns 404
    expect(
      (
        await request(app)
          .post(`/api/stories/${storyId}/dossiers`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ dossierId: 'non-existent-dossier' })
      ).status,
    ).toBe(404);

    // Link real dossier
    const linkRes = await request(app)
      .post(`/api/stories/${storyId}/dossiers`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ dossierId });
    expect(linkRes.status).toBe(200);
    expect(linkRes.body.research_integration.linked_dossier_ids).toContain(dossierId);

    // Valid source-linked factual claim
    const validClaim = await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Procrastinating students reported different stress levels across the semester.',
        claim_category: 'documented_fact',
        dossier_id: dossierId,
        reference_ids: [validRefId],
      });
    expect(validClaim.status).toBe(201);
    expect(validClaim.body.claim.verification_status).toBe('source_linked_requires_human_review');

    // Unsupported claim with fabricated reference ID is flagged!
    const badClaim = await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Fabricated citation claim.',
        claim_category: 'documented_fact',
        dossier_id: dossierId,
        reference_ids: ['R999'],
      });
    expect(badClaim.status).toBe(201);
    expect(badClaim.body.claim.verification_status).toBe('flagged_unsupported');
    expect(
      badClaim.body.story.research_integration.factual_integrity_summary.integrity_status,
    ).toBe('has_unsupported_claims');

    // Server-side integrity gate rejects submitting and approving documented_real while unsupported factual claims exist
    const submitRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    expect(submitRes.status).toBe(400);
    expect(submitRes.body.error).toMatch(/1 documented factual claim/i);

    const approvedRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(approvedRes.status).toBe(400);

    const checkRes = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(checkRes.body.workflow_status).toBe('draft');
    expect(checkRes.body.script_production_eligible).toBe(false);
  });

  it('enforces workflow transitions and RBAC authorization on the backend', async () => {
    // Unauthenticated requests return 401
    expect((await request(app).get('/api/stories')).status).toBe(401);
    expect((await request(app).post('/api/stories').send({ title: 'No Auth' })).status).toBe(401);

    // VIEWER can read, cannot create
    expect(
      (
        await request(app)
          .get('/api/stories')
          .set('Authorization', `Bearer ${viewerToken}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/stories')
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({ title: 'Viewer Blocked' })
      ).status,
    ).toBe(403);

    // RESEARCHER creates story (spoofed approved status / actor ignored)
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'The Last Train North',
        classification: 'fictional',
        workflow_status: 'approved',
        approved_by: { userId: 'test-admin', role: 'ADMIN' },
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.workflow_status).toBe('draft');
    expect(createRes.body.approved_by).toBeNull();
    const storyId = createRes.body.id as string;

    // Cannot skip directly from draft -> approved
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: 'approved' })
      ).status,
    ).toBe(400);

    // RESEARCHER submits for review
    const reviewRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review', notes: 'Ready for editorial sign-off.' });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.workflow_status).toBe('under_review');
    expect(reviewRes.body.script_production_eligible).toBe(false);

    // RESEARCHER cannot approve or archive (403)
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ status: 'approved' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ status: 'archived' })
      ).status,
    ).toBe(403);

    // ADMIN approves fictional story -> becomes script_production_eligible
    const approveRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', notes: 'Hook and stakes approved.' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.workflow_status).toBe('approved');
    expect(approveRes.body.approved_by).toEqual({ userId: 'test-admin', role: 'ADMIN' });
    expect(approveRes.body.script_production_eligible).toBe(true);
    expect(approveRes.body.review_history).toHaveLength(2);

    // ADMIN archives story -> no longer script_production_eligible
    const archiveRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'archived' });
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.script_production_eligible).toBe(false);
  });

  it('blocks documented_real eligibility without research and flags unsupported claims across all classifications', async () => {
    // 1. Documented-real story WITHOUT linked dossiers stays blocked even after ADMIN approval
    const docRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Sleep Debt Without Sources',
        classification: 'documented_real',
        genre: 'documented-real-life',
      });
    expect(docRes.status).toBe(201);
    const docId = docRes.body.id as string;
    expect(docRes.body.research_integration.factual_integrity_summary.source_links_prove_truth).toBe(
      false,
    );
    expect(
      docRes.body.research_integration.factual_integrity_summary.requires_human_verification,
    ).toBe(true);

    await request(app)
      .patch(`/api/stories/${docId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    const ungroundedApproved = await request(app)
      .patch(`/api/stories/${docId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(ungroundedApproved.status).toBe(200);
    expect(ungroundedApproved.body.workflow_status).toBe('approved');
    expect(ungroundedApproved.body.script_production_eligible).toBe(false);

    // Link a real dossier and add a valid source-linked claim -> invalidates approval & bumps revision
    const dossierRes = await request(app)
      .post('/api/dossiers')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ contentId: DEFAULT_CONTENT_ID });
    expect(dossierRes.status).toBe(201);
    const dossierId = dossierRes.body.id as string;
    const validRefId = dossierRes.body.references[0].reference_id as string;

    const linkedRes = await request(app)
      .post(`/api/stories/${docId}/dossiers`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ dossierId });
    expect(linkedRes.status).toBe(200);
    expect(linkedRes.body.workflow_status).toBe('under_review');
    expect(linkedRes.body.content_revision).toBe(2);
    expect(linkedRes.body.script_production_eligible).toBe(false);

    const validClaimRes = await request(app)
      .post(`/api/stories/${docId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Linked claim traceable to research dossier reference.',
        claim_category: 'documented_fact',
        dossier_id: dossierId,
        reference_ids: [validRefId],
      });
    expect(validClaimRes.status).toBe(201);
    expect(validClaimRes.body.claim.verification_status).toBe(
      'source_linked_requires_human_review',
    );
    expect(
      validClaimRes.body.story.research_integration.factual_integrity_summary
        .source_links_prove_truth,
    ).toBe(false);
    expect(
      validClaimRes.body.story.research_integration.factual_integrity_summary
        .requires_human_verification,
    ).toBe(true);

    // Fresh ADMIN approval at latest revision makes documented_real eligible
    const reapprovedDoc = await request(app)
      .patch(`/api/stories/${docId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', notes: 'Verified linked sources manually.' });
    expect(reapprovedDoc.status).toBe(200);
    expect(reapprovedDoc.body.approved_revision).toBe(reapprovedDoc.body.content_revision);
    expect(reapprovedDoc.body.script_production_eligible).toBe(true);

    // 2. Inspired-by-real-events: allows creative_addition, blocks unsupported documented_fact
    const inspRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'The Deadline Club',
        classification: 'inspired_by_real_events',
        genre: 'human-drama',
        documentedInspiration: 'Based on student procrastination patterns.',
        fictionalizedElements: ['Composite roommate Sam'],
      });
    expect(inspRes.status).toBe(201);
    const inspId = inspRes.body.id as string;

    const creativeClaim = await request(app)
      .post(`/api/stories/${inspId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Sam forgets his umbrella in the library.',
        claim_category: 'creative_addition',
      });
    expect(creativeClaim.status).toBe(201);
    expect(creativeClaim.body.claim.verification_status).toBe('not_applicable_creative');

    // Approve inspired story with only creative additions -> eligible
    await request(app)
      .patch(`/api/stories/${inspId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    const inspApproved = await request(app)
      .patch(`/api/stories/${inspId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(inspApproved.status).toBe(200);
    expect(inspApproved.body.script_production_eligible).toBe(true);

    // Add unsupported documented_fact -> invalidates approval & blocks eligibility even after re-approval
    const badInspClaim = await request(app)
      .post(`/api/stories/${inspId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Ninety percent of students drop out after one late paper.',
        claim_category: 'documented_fact',
      });
    expect(badInspClaim.status).toBe(201);
    expect(badInspClaim.body.claim.verification_status).toBe('flagged_unsupported');
    expect(badInspClaim.body.story.workflow_status).toBe('under_review');
    expect(badInspClaim.body.story.script_production_eligible).toBe(false);

    const inspReapprovedBad = await request(app)
      .patch(`/api/stories/${inspId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(inspReapprovedBad.status).toBe(200);
    expect(inspReapprovedBad.body.script_production_eligible).toBe(false);

    // 3. Fictional story: explicitly declared unsupported documented_fact also blocks eligibility
    const ficRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ title: 'Neon Alibi', classification: 'fictional', genre: 'mystery' });
    const ficId = ficRes.body.id as string;
    const badFicClaim = await request(app)
      .post(`/api/stories/${ficId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'A real-world clinical claim cited without any source.',
        claim_category: 'documented_fact',
      });
    expect(badFicClaim.status).toBe(201);
    expect(badFicClaim.body.claim.verification_status).toBe('flagged_unsupported');
    expect(
      badFicClaim.body.story.research_integration.factual_integrity_summary.integrity_status,
    ).toBe('has_unsupported_claims');

    await request(app)
      .patch(`/api/stories/${ficId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    const ficApprovedBad = await request(app)
      .patch(`/api/stories/${ficId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(ficApprovedBad.status).toBe(200);
    expect(ficApprovedBad.body.script_production_eligible).toBe(false);
  });

  it('invalidates approval and increments content_revision on edits, keeps GET read-only, and enforces RBAC on re-approval', async () => {
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Midnight Ledger',
        classification: 'fictional',
        structureType: 'series',
        genre: 'suspense',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.content_revision).toBe(1);
    const storyId = createRes.body.id as string;

    const charRes = await request(app)
      .post(`/api/stories/${storyId}/characters`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ name: 'Nora Hayes', description: 'Night archivist' });
    const charId = charRes.body.character.id as string;

    const epRes = await request(app)
      .post(`/api/stories/${storyId}/episodes`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ episode_number: 1, title: 'Missing Entry', summary: 'One ledger line vanishes.' });
    const epId = epRes.body.episode.id as string;

    const approveStory = async () => {
      const current = await request(app)
        .get(`/api/stories/${storyId}`)
        .set('Authorization', `Bearer ${viewerToken}`);
      if (current.body.workflow_status === 'draft') {
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ status: 'under_review' });
      }
      const res = await request(app)
        .patch(`/api/stories/${storyId}/review`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'approved' });
      expect(res.status).toBe(200);
      expect(res.body.workflow_status).toBe('approved');
      expect(res.body.approved_revision).toBe(res.body.content_revision);
      expect(res.body.script_production_eligible).toBe(true);
      expect(res.body.approval_invalidated_at).toBeNull();
      return res.body;
    };

    const assertInvalidated = (body: Record<string, unknown>, prevRevision: number) => {
      expect(body.content_revision).toBe(prevRevision + 1);
      expect(body.workflow_status).toBe('under_review');
      expect(body.approved_by).toBeNull();
      expect(body.approved_at).toBeNull();
      expect(body.approved_revision).toBeNull();
      expect(body.approval_invalidated_at).toBeTruthy();
      expect(body.approval_invalidation_reason).toBeTruthy();
      expect(body.script_production_eligible).toBe(false);
      const history = body.review_history as Array<{
        from_status: string;
        to_status: string;
        actor: { role: string };
        content_revision: number;
      }>;
      const last = history[history.length - 1];
      expect(last.from_status).toBe('approved');
      expect(last.to_status).toBe('under_review');
      expect(last.actor.role).toBe('SYSTEM');
      expect(last.content_revision).toBe(prevRevision + 1);
    };

    // Initial approval
    let approved = await approveStory();

    // Read-only GETs must NOT increment revision or invalidate approval
    const listCheck = await request(app)
      .get('/api/stories')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(listCheck.status).toBe(200);
    const detailCheck = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(detailCheck.status).toBe(200);
    expect(detailCheck.body.content_revision).toBe(approved.content_revision);
    expect(detailCheck.body.workflow_status).toBe('approved');
    expect(detailCheck.body.script_production_eligible).toBe(true);

    // 1. Edit brief/details
    const briefEdit = await request(app)
      .patch(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ brief: { opening_hook: 'Someone signed her name tomorrow.' } });
    expect(briefEdit.status).toBe(200);
    assertInvalidated(briefEdit.body, approved.content_revision);

    // Unauthorized RESEARCHER and VIEWER cannot restore approval
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${researcherToken}`)
          .send({ status: 'approved' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/stories/${storyId}/review`)
          .set('Authorization', `Bearer ${viewerToken}`)
          .send({ status: 'approved' })
      ).status,
    ).toBe(403);

    // 2. Edit story bible
    approved = await approveStory();
    const bibleEdit = await request(app)
      .put(`/api/stories/${storyId}/bible`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ setting: 'Basement Vault 4B' });
    expect(bibleEdit.status).toBe(200);
    assertInvalidated(bibleEdit.body, approved.content_revision);

    // 3. Edit existing character (preserving stable ID)
    approved = await approveStory();
    const charEdit = await request(app)
      .patch(`/api/stories/${storyId}/characters/${charId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ history: 'Worked the night shift for seven winters.' });
    expect(charEdit.status).toBe(200);
    expect(charEdit.body.character.id).toBe(charId);
    assertInvalidated(charEdit.body.story, approved.content_revision);

    // 4. Edit existing episode (preserving stable ID)
    approved = await approveStory();
    const epEdit = await request(app)
      .patch(`/api/stories/${storyId}/episodes/${epId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        summary: 'Nora finds the ledger page torn out and taped behind the clock.',
        character_ids: [charId],
        continuity_references: [
          { target_type: 'character', target_id: charId, note: 'Nora holds the brass key' },
        ],
      });
    expect(epEdit.status).toBe(200);
    expect(epEdit.body.episode.id).toBe(epId);
    assertInvalidated(epEdit.body.story, approved.content_revision);

    // 5. Add claim
    approved = await approveStory();
    const claimEdit = await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'The vault clock stops at 03:17 every Thursday.',
        claim_category: 'creative_addition',
      });
    expect(claimEdit.status).toBe(201);
    assertInvalidated(claimEdit.body.story, approved.content_revision);

    // Fresh ADMIN approval restores eligibility on latest revision
    const finalApproved = await approveStory();
    expect(finalApproved.approved_revision).toBe(finalApproved.content_revision);
    expect(finalApproved.script_production_eligible).toBe(true);
  });

  it('blocks documented_real submission and approval while unsupported claims or prohibited creative additions remain, and allows transitions after resolution', async () => {
    // Reproduce Apollo 13 scenario: documented_real with unsupported documented_fact + prohibited creative_addition
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'S2 Test — Apollo 13',
        classification: 'documented_real',
        genre: 'documented-real-life',
      });
    expect(createRes.status).toBe(201);
    const storyId = createRes.body.id as string;

    const factRes = await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'Apollo 13 launched on 11 April 1970.',
        claim_category: 'documented_fact',
      });
    expect(factRes.status).toBe(201);
    const factClaimId = factRes.body.claim.id as string;
    expect(factRes.body.claim.verification_status).toBe('flagged_unsupported');

    const creativeRes = await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text:
          'A fictionalized conversation between two flight controllers dramatizes the tension during the mission.',
        claim_category: 'creative_addition',
      });
    expect(creativeRes.status).toBe(201);
    const creativeClaimId = creativeRes.body.claim.id as string;
    expect(creativeRes.body.claim.verification_status).toBe('flagged_unsupported');
    expect(
      creativeRes.body.story.research_integration.factual_integrity_summary.integrity_status,
    ).toBe('has_unsupported_claims');
    expect(
      creativeRes.body.story.research_integration.factual_integrity_summary
        .unsupported_factual_claims_count,
    ).toBe(2);

    // 1. Direct API draft -> under_review blocked for both RESEARCHER and ADMIN
    const resSubmit = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review', notes: 'Attempting review with unsupported flags.' });
    expect(resSubmit.status).toBe(400);
    expect(resSubmit.body.error).toMatch(/1 documented factual claim/i);
    expect(resSubmit.body.error).toMatch(/1 prohibited creative addition/i);
    expect(resSubmit.body.error).toMatch(/human verification is still required/i);

    const adminSubmit = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'under_review' });
    expect(adminSubmit.status).toBe(400);

    // Persisted story must remain draft with no review history recorded
    const afterBlockedSubmit = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${researcherToken}`);
    expect(afterBlockedSubmit.body.workflow_status).toBe('draft');
    expect(afterBlockedSubmit.body.review_history).toHaveLength(0);

    // 2. Simulate pre-existing under_review documented_real story with stale/tampered summary flags
    const persistedStory = await store.getStory(storyId);
    expect(persistedStory).not.toBeNull();
    persistedStory!.workflow_status = 'under_review';
    persistedStory!.research_integration.factual_integrity_summary.integrity_status =
      'source_linked_requires_human_review';
    persistedStory!.research_integration.factual_integrity_summary.unsupported_factual_claims_count = 0;
    persistedStory!.research_integration.factual_claims =
      persistedStory!.research_integration.factual_claims.map((c) => ({
        ...c,
        verification_status: 'source_linked_requires_human_review',
      }));
    await store.saveStory(persistedStory!);

    // Non-ADMIN approval attempt still returns 403 (RBAC precedence preserved)
    const researcherApprove = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'approved' });
    expect(researcherApprove.status).toBe(403);

    // Direct API under_review -> approved blocked for ADMIN despite tampered summary/flags
    const blockedApprove = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', notes: 'Attempting approval with unsupported flags.' });
    expect(blockedApprove.status).toBe(400);
    expect(blockedApprove.body.error).toMatch(/1 documented factual claim/i);
    expect(blockedApprove.body.error).toMatch(/1 prohibited creative addition/i);
    expect(blockedApprove.body.error).toMatch(/linked references do not prove factual truth/i);

    const afterBlockedApprove = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterBlockedApprove.body.workflow_status).toBe('under_review');
    expect(afterBlockedApprove.body.approved_by).toBeNull();
    expect(afterBlockedApprove.body.approved_at).toBeNull();
    expect(afterBlockedApprove.body.approved_revision).toBeNull();
    expect(afterBlockedApprove.body.review_history).toHaveLength(0);

    // Returning under_review -> draft remains allowed so editors can fix claims
    const backToDraft = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'draft', notes: 'Returning to fix integrity issues.' });
    expect(backToDraft.status).toBe(200);
    expect(backToDraft.body.workflow_status).toBe('draft');

    // 3. Fixing only one claim still keeps both transitions blocked
    const dossierRes = await request(app)
      .post('/api/dossiers')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ contentId: DEFAULT_CONTENT_ID });
    expect(dossierRes.status).toBe(201);
    const dossierId = dossierRes.body.id as string;
    const validRefId = dossierRes.body.references[0].reference_id as string;

    const linkRes = await request(app)
      .post(`/api/stories/${storyId}/dossiers`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ dossierId });
    expect(linkRes.status).toBe(200);

    const fixedFactRes = await request(app)
      .patch(`/api/stories/${storyId}/claims/${factClaimId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        dossier_id: dossierId,
        reference_ids: [validRefId],
      });
    expect(fixedFactRes.status).toBe(200);
    expect(fixedFactRes.body.claim.verification_status).toBe(
      'source_linked_requires_human_review',
    );

    const creativeOnlyBlocked = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    expect(creativeOnlyBlocked.status).toBe(400);
    expect(creativeOnlyBlocked.body.error).toMatch(/1 prohibited creative addition/i);
    expect(creativeOnlyBlocked.body.error).not.toMatch(/documented factual claim/i);

    // 4. Resolve prohibited creative addition -> human verification still required, transitions succeed
    const resolvedCreativeRes = await request(app)
      .patch(`/api/stories/${storyId}/claims/${creativeClaimId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text:
          'Hypothesis: tension among flight controllers may have shaped communication cadence.',
        claim_category: 'hypothesis',
        dossier_id: dossierId,
        reference_ids: [validRefId],
      });
    expect(resolvedCreativeRes.status).toBe(200);
    expect(
      resolvedCreativeRes.body.story.research_integration.factual_integrity_summary
        .source_links_prove_truth,
    ).toBe(false);
    expect(
      resolvedCreativeRes.body.story.research_integration.factual_integrity_summary
        .requires_human_verification,
    ).toBe(true);

    const submitOk = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review', notes: 'All claims resolved; ready for human verification.' });
    expect(submitOk.status).toBe(200);
    expect(submitOk.body.workflow_status).toBe('under_review');

    const approveOk = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', notes: 'Manually verified linked dossier sources.' });
    expect(approveOk.status).toBe(200);
    expect(approveOk.body.workflow_status).toBe('approved');
    expect(approveOk.body.script_production_eligible).toBe(true);
    expect(
      approveOk.body.research_integration.factual_integrity_summary.source_links_prove_truth,
    ).toBe(false);
    expect(
      approveOk.body.research_integration.factual_integrity_summary.requires_human_verification,
    ).toBe(true);
  });

  it('blocks documented_real submission when only an unsupported documented_fact exists and allows inspired_by_real_events workflow', async () => {
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'Documented Fact Only Check',
        classification: 'documented_real',
        genre: 'documented-real-life',
      });
    expect(createRes.status).toBe(201);
    const storyId = createRes.body.id as string;

    await request(app)
      .post(`/api/stories/${storyId}/claims`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        claim_text: 'A factual claim referencing a missing dossier.',
        claim_category: 'documented_fact',
        dossier_id: 'dossier-missing',
        reference_ids: ['REF-999'],
      });

    const blockedSubmit = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    expect(blockedSubmit.status).toBe(400);
    expect(blockedSubmit.body.error).toMatch(/1 documented factual claim/i);

    // Reclassifying to inspired_by_real_events keeps existing review workflow intact
    const reclassRes = await request(app)
      .patch(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ classification: 'inspired_by_real_events' });
    expect(reclassRes.status).toBe(200);

    const inspSubmit = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review' });
    expect(inspSubmit.status).toBe(200);

    const inspApprove = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(inspApprove.status).toBe(200);
    // Eligibility remains blocked while the unsupported documented_fact claim is unresolved
    expect(inspApprove.body.script_production_eligible).toBe(false);
  });

  it('S2-08: blocks direct API story approval by non-ADMIN callers without mutating status, approval metadata, or review history', async () => {
    const createRes = await request(app)
      .post('/api/stories')
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        title: 'S2-08 Direct API Auth Check',
        classification: 'fictional',
        genre: 'mystery',
      });
    expect(createRes.status).toBe(201);
    const storyId = createRes.body.id as string;

    const submitRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review', notes: 'Submitted by researcher.' });
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.workflow_status).toBe('under_review');
    expect(submitRes.body.review_history).toHaveLength(1);

    // 1. Unauthenticated direct API approval attempt -> 401
    const unauthRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .send({ status: 'approved' });
    expect(unauthRes.status).toBe(401);

    // 2. VIEWER direct API approval attempt -> 403
    const viewerRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ status: 'approved' });
    expect(viewerRes.status).toBe(403);

    // 3. RESEARCHER direct API approval attempt (even with spoofed privilege fields) -> 403
    const researcherBypassRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({
        status: 'approved',
        notes: 'Direct API bypass attempt.',
        canApprove: true,
        role: 'ADMIN',
        actor: { userId: 'test-admin', role: 'ADMIN' },
      });
    expect(researcherBypassRes.status).toBe(403);
    expect(researcherBypassRes.body.error).toMatch(/approval permission \(ADMIN\)/i);

    // Verify zero mutation to status, approval metadata, eligibility, or review history
    const afterDenied = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterDenied.status).toBe(200);
    expect(afterDenied.body.workflow_status).toBe('under_review');
    expect(afterDenied.body.approved_by).toBeNull();
    expect(afterDenied.body.approved_at).toBeNull();
    expect(afterDenied.body.approved_revision).toBeNull();
    expect(afterDenied.body.script_production_eligible).toBe(false);
    expect(afterDenied.body.review_history).toHaveLength(1);

    // 4. ADMIN approves the eligible story -> 200
    const adminApproveRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved', notes: 'Approved by admin.' });
    expect(adminApproveRes.status).toBe(200);
    expect(adminApproveRes.body.workflow_status).toBe('approved');
    expect(adminApproveRes.body.approved_by).toEqual({ userId: 'test-admin', role: 'ADMIN' });
    expect(adminApproveRes.body.approved_at).toBeTruthy();
    expect(adminApproveRes.body.approved_revision).toBe(adminApproveRes.body.content_revision);
    expect(adminApproveRes.body.script_production_eligible).toBe(true);
    expect(adminApproveRes.body.review_history).toHaveLength(2);

    // 5. RESEARCHER cannot leave approved status directly via API -> 403, state unchanged
    const researcherReturnRes = await request(app)
      .patch(`/api/stories/${storyId}/review`)
      .set('Authorization', `Bearer ${researcherToken}`)
      .send({ status: 'under_review', notes: 'Unauthorized return attempt.' });
    expect(researcherReturnRes.status).toBe(403);

    const afterReturnDenied = await request(app)
      .get(`/api/stories/${storyId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterReturnDenied.status).toBe(200);
    expect(afterReturnDenied.body.workflow_status).toBe('approved');
    expect(afterReturnDenied.body.approved_by).toEqual({ userId: 'test-admin', role: 'ADMIN' });
    expect(afterReturnDenied.body.approved_at).toBe(adminApproveRes.body.approved_at);
    expect(afterReturnDenied.body.approved_revision).toBe(adminApproveRes.body.approved_revision);
    expect(afterReturnDenied.body.script_production_eligible).toBe(true);
    expect(afterReturnDenied.body.review_history).toHaveLength(2);
  });
});
