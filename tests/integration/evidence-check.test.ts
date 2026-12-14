import test from 'node:test';
import assert from 'node:assert/strict';
import { ResearchService } from '../../packages/research/src/index.js';
import type { QualificationInput } from '../../packages/research/src/qualification.js';
import { NOW, profileInput, testStore } from '../helpers.js';
import { buildApp } from '../../apps/server/src/app.js';
import { TOKEN } from '../helpers.js';
const area = { regions: [{ name: 'Synthetic evidence scope', kind: 'radius' as const, center: [-97.1, 32.7] as [number, number], radiusKm: 5 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic evidence checks' };
const draft = (url = 'https://evidence.example.com/'): QualificationInput => ({ decision: 'keep-for-review', ownership: { assessment: 'supported', evidence: [{ url, quote: 'Synthetic official employer statement.', observedAt: NOW }] }, role: { assessment: 'unknown', evidence: [] }, hiring: { assessment: 'unknown', evidence: [] }, remote: { assessment: 'unknown', evidence: [] }, roleTerms: [], remoteCountry: 'US', notes: 'Synthetic check' });
test('quote checks require exact approval/observed URL, retain bounded provenance and never change qualification or monitoring', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); const calls: string[] = [];
    const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => { calls.push(url.href); return { body: '<p>Synthetic official employer statement.</p><a href="/careers">Careers</a>', contentType: 'text/html' }; } });
    const project = await service.create(p._id, area, NOW); await service.add(project._id, [{ name: 'Synthetic evidence employer', website: 'https://evidence.example.com', point: [-97.1, 32.7], provenance: 'Synthetic' }], NOW);
    const candidate = (await service.overview(project._id)).candidates[0]!;
    let saved = (await service.qualify(project._id, candidate._id, draft(), null, NOW)).qualification;
    const check = (consent = true, revision = saved.revision) => service.checkEvidence(project._id, candidate._id, 'ownership', 0, revision, consent);
    await assert.rejects(check(false)); await assert.rejects(check()); assert.equal(calls.length, 0);
    await service.approveCandidate(project._id, candidate._id, candidate.website!, 'Synthetic official ownership approval');
    const result = await check(); assert.equal(result.check.result, 'quote-found'); assert.equal(result.assessmentChanged, false); assert.deepEqual(calls, ['https://evidence.example.com/']);
    assert.equal((await new ResearchService(store).overview(project._id)).candidates[0]!.evidenceChecks![0]!.contentHash, result.check.contentHash);
    await check(); let current = (await service.overview(project._id)).candidates[0]!; assert.equal(current.evidenceChecks!.length, 1); assert.deepEqual(current.qualification, saved); assert.equal(current.status, 'ready');
    saved = (await service.qualify(project._id, candidate._id, draft('https://evidence.example.com/about'), saved.revision, NOW)).qualification;
    assert.equal((await service.overview(project._id)).candidates[0]!.evidenceChecks, undefined); await assert.rejects(check()); assert.equal(calls.length, 2);
    await service.batch(project._id, 'verify', true, new Date().toISOString());
    saved = (await service.qualify(project._id, candidate._id, draft('https://evidence.example.com/careers'), saved.revision, NOW)).qualification;
    await check(); assert.equal(calls.at(-1), 'https://evidence.example.com/careers');
    await assert.rejects(check(true, 'stale-review')); await service.rejectCandidate(project._id, candidate._id); await assert.rejects(check());
    assert.deepEqual(await store.profile(p._id), p); assert.equal(await store.runs.countDocuments(), 0);
  } finally { await store.close(); }
});
test('evidence-check API rejects unauthenticated, missing consent, invalid dimension/index and extra fields without dispatch', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); try {
    const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` }; const url = '/api/v1/research/synthetic/evidence-check';
    const payload = { candidateId: 'synthetic', dimension: 'ownership', evidenceIndex: 0, expectedRevision: 'synthetic', consent: false };
    assert.equal((await app.inject({ method: 'POST', url, headers: { host: headers.host }, payload })).statusCode, 401);
    for (const body of [payload, { ...payload, consent: true, dimension: 'automatic-approval' }, { ...payload, evidenceIndex: 3 }, { ...payload, extra: 'invalid' }]) assert.equal((await app.inject({ method: 'POST', url, headers, payload: body })).statusCode, 400);
  } finally { await app.close(); await store.close(); }
});
test('quote checks discard results if approval changes in flight and reject unsupported content without saving a check', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let mutate: () => Promise<unknown> = async () => {}; let contentType = 'text/html';
    const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => { await mutate(); return { body: '<p>Synthetic official employer statement.</p>', contentType }; } });
    const project = await service.create(p._id, area, NOW); await service.add(project._id, [{ name: 'Synthetic inflight', website: 'https://evidence.example.com', point: [-97.1, 32.7], provenance: 'Synthetic' }], NOW); const c = (await service.overview(project._id)).candidates[0]!;
    const saved = (await service.qualify(project._id, c._id, draft(), null, NOW)).qualification;
    await service.approveCandidate(project._id, c._id, c.website!, 'Synthetic employer ownership approval'); mutate = () => service.rejectCandidate(project._id, c._id);
    await assert.rejects(service.checkEvidence(project._id, c._id, 'ownership', 0, saved.revision, true)); assert.equal((await service.overview(project._id)).candidates[0]!.evidenceChecks, undefined);
    await service.approveCandidate(project._id, c._id, c.website!, 'Synthetic employer ownership approval'); mutate = async () => {}; contentType = 'application/json';
    await assert.rejects(service.checkEvidence(project._id, c._id, 'ownership', 0, saved.revision, true)); assert.equal((await service.overview(project._id)).candidates[0]!.evidenceChecks, undefined);
  } finally { await store.close(); }
});
test('quote-check approval revocation, cancellation and review changes during DNS prevent dispatch', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let calls = 0; let revoke: () => Promise<unknown> = async () => {};
    const service = new ResearchService(store, { resolve: async () => { await revoke(); return [{ address: '8.8.8.8', family: 4 }]; }, dispatch: async () => { calls++; return { body: '<p>Synthetic official employer statement.</p>', contentType: 'text/html' }; } });
    for (const kind of ['reject', 'cancel', 'review']) {
      const project = await service.create(p._id, area, NOW); await service.add(project._id, [{ name: 'Synthetic revocation', website: 'https://evidence.example.com', point: [-97.1, 32.7], provenance: 'Synthetic' }], NOW); const c = (await service.overview(project._id)).candidates[0]!;
      const saved = (await service.qualify(project._id, c._id, draft(), null, NOW)).qualification; await service.approveCandidate(project._id, c._id, c.website!, 'Synthetic employer ownership approval');
      revoke = () => kind === 'reject' ? service.rejectCandidate(project._id, c._id) : kind === 'cancel' ? service.cancel(project._id) : service.qualify(project._id, c._id, draft(), saved.revision, NOW);
      await assert.rejects(service.checkEvidence(project._id, c._id, 'ownership', 0, saved.revision, true)); assert.equal(calls, 0); assert.equal((await service.overview(project._id)).candidates[0]!.evidenceChecks, undefined);
    }
  } finally { await store.close(); }
});