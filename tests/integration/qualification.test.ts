import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { ResearchService } from '../../packages/research/src/index.js';
import type { QualificationInput } from '../../packages/research/src/qualification.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
const draft = (): QualificationInput => ({ decision: 'keep-for-review', ownership: { assessment: 'supported', evidence: [{ url: 'https://qualify.example.com/about', quote: 'Synthetic employer official ownership evidence.', observedAt: NOW }] }, role: { assessment: 'unknown', evidence: [] }, hiring: { assessment: 'unknown', evidence: [] }, remote: { assessment: 'unknown', evidence: [] }, roleTerms: ['engineer'], remoteCountry: 'US', notes: 'Synthetic local notes, no hiring claim.' });
test('owner qualification review persists with criteria snapshot and never grants site/monitoring approval', async () => {
  const store = await testStore(); let app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const before = JSON.stringify(p); let requests = 0; const service = new ResearchService(store, { dispatch: async () => { requests++; throw Error('Forbidden network'); } });
    const project = await service.create(p._id, { regions: [{ name: 'Synthetic qualification radius', kind: 'radius', center: [-97.1, 32.7], radiusKm: 5 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic' }, NOW);
    await service.add(project._id, [{ name: 'Synthetic qualification employer', website: 'https://qualify.example.com', point: [-97.1, 32.7], provenance: 'Synthetic' }], NOW); const candidate = (await service.overview(project._id)).candidates[0]!;
    const url = `/api/v1/research/${project._id}/qualification`; const payload = { candidateId: candidate._id, qualification: draft(), expectedRevision: null };
    const result = await app.inject({ method: 'PUT', url, headers, payload }); assert.equal(result.statusCode, 200); assert.equal(result.json().approvalChanged, false);
    let saved = (await service.overview(project._id)).candidates[0]!; assert.equal(saved.status, 'needs-approval'); assert.equal(saved.approvedOrigin, undefined); assert.equal(saved.qualification!.profileRevision, p.revision); assert.deepEqual(saved.qualification!.searchTitles, p.titles); assert.equal(saved.qualification!.basis, 'owner-entered-evidence-not-independently-fetched');
    await app.close(); app = await buildApp(store, TOKEN, () => NOW); saved = (await new ResearchService(store).overview(project._id)).candidates[0]!; assert.equal(saved.qualification!.notes, payload.qualification.notes);
    assert.equal((await app.inject({ method: 'PUT', url, headers, payload })).statusCode, 409);
    const results = await Promise.all(['one', 'two'].map(notes => app.inject({ method: 'PUT', url, headers, payload: { ...payload, qualification: { ...draft(), notes }, expectedRevision: saved.qualification!.revision } }))); assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
    assert.equal(requests, 0); assert.deepEqual(await store.profile(p._id), JSON.parse(before)); assert.equal(await store.runs.countDocuments(), 0); assert.deepEqual((await service.overview(project._id)).counts, { 'needs-approval': 1 });
  } finally { await app.close(); await store.close(); }
});
test('qualification API rejects ungrounded, cross-origin, future, cross-project, unauthorized and extra-field requests', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const service = new ResearchService(store); const area = { regions: [{ name: 'Synthetic', kind: 'radius' as const, center: [-97.1, 32.7] as [number, number], radiusKm: 5 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic' };
    const project = await service.create(p._id, area, NOW); const other = await service.create(p._id, area, NOW); await service.add(project._id, [{ name: 'Synthetic', website: 'https://qualify.example.com', point: [-97.1, 32.7], provenance: 'Synthetic' }], NOW); const candidate = (await service.overview(project._id)).candidates[0]!;
    const url = `/api/v1/research/${project._id}/qualification`; const payload = { candidateId: candidate._id, qualification: draft(), expectedRevision: null };
    assert.equal((await app.inject({ method: 'PUT', url, headers: { host: headers.host }, payload })).statusCode, 401);
    assert.equal((await app.inject({ method: 'PUT', url: `/api/v1/research/${other._id}/qualification`, headers, payload })).statusCode, 404);
    for (const qualification of [{ ...draft(), extra: true }, { ...draft(), ownership: { assessment: 'supported', evidence: [] } }, { ...draft(), ownership: { assessment: 'supported', evidence: [{ ...draft().ownership.evidence[0]!, url: 'https://elsewhere.example.com/about' }] } }, { ...draft(), ownership: { assessment: 'supported', evidence: [{ ...draft().ownership.evidence[0]!, observedAt: '2026-10-26T00:00:00.000Z' }] } }, { ...draft(), remote: { assessment: 'supported', evidence: draft().ownership.evidence }, remoteCountry: 'CA' }]) {
      assert.equal((await app.inject({ method: 'PUT', url, headers, payload: { ...payload, qualification } })).statusCode, 400);
    }
    assert.equal((await service.overview(project._id)).candidates[0]!.qualification, undefined);
  } finally { await app.close(); await store.close(); }
});