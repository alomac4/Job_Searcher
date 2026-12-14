import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { ResearchService } from '../../packages/research/src/index.js';
import type { SearchArea } from '../../packages/geography/src/index.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
const area: SearchArea = { regions: [{ name: 'Synthetic local navigation area', kind: 'radius', center: [-97.1, 32.7], radiusKm: 5 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic local data only' };
test('local candidate filters are literal, paginated exactly and scoped to the selected research project', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); let requests = 0; const service = new ResearchService(store, { dispatch: async () => { requests++; throw Error('No network allowed'); } });
    const project = await service.create(p._id, area, NOW); const other = await service.create(p._id, area, NOW);
    await service.add(project._id, Array.from({ length: 201 }, (_, i) => ({ name: `Synthetic Group ${i}`, website: `https://nav-${i}.example.com`, point: [-97.1, 32.7] as [number, number], provenance: 'Synthetic navigation dataset' })), NOW);
    await service.add(project._id, [{ name: 'Literal .* [a] (one)+?', website: 'https://literal.example.com', point: [-97.1, 32.7], provenance: 'Synthetic regex-literal safety case' }], NOW);
    await service.add(other._id, [{ name: 'Synthetic Group hidden in other project', website: 'https://hidden.example.com', point: [-97.1, 32.7], provenance: 'Synthetic scoped dataset' }], NOW);
    const first = await service.overview(project._id, '', { query: 'GROUP' }); assert.equal(first.matchingCount, 201); assert.equal(first.candidates.length, 100); assert.ok(first.next);
    assert.equal(first.qualificationCounts.unreviewed, 202);
    await service.candidates.updateOne({ _id: first.candidates[0]!._id }, { $set: { 'qualification.decision': 'keep-for-review' } });
    assert.equal((await service.overview(project._id, '', { decision: 'unreviewed', query: 'Group' })).matchingCount, 200);
    const kept = await app.inject({ url: `/api/v1/research/${project._id}?decision=keep-for-review&query=Group`, headers }); assert.equal(kept.statusCode, 200); assert.equal(kept.json().matchingCount, 1);
    assert.equal((await app.inject({ url: `/api/v1/research/${project._id}?decision=approved`, headers })).statusCode, 400);
    const second = await service.overview(project._id, first.next!, { query: 'GROUP' }); assert.equal(second.candidates.length, 100); assert.ok(second.next);
    const third = await service.overview(project._id, second.next!, { query: 'GROUP' }); assert.equal(third.candidates.length, 1); assert.equal(third.next, null);
    assert.equal(new Set([...first.candidates, ...second.candidates, ...third.candidates].map(c => c._id)).size, 201);
    assert.equal((await service.overview(project._id, '', { query: '.* [a] (one)+?' })).matchingCount, 1);
    assert.equal((await service.overview(project._id, '', { query: 'nav-199.example.com' })).matchingCount, 1);
    await service.candidates.updateMany({ _id: { $in: first.candidates.map(c => c._id) } }, { $set: { status: 'rejected' } });
    const exactPage = await service.overview(project._id, '', { status: 'rejected' }); assert.equal(exactPage.candidates.length, 100); assert.equal(exactPage.next, null);
    const filtered = await app.inject({ url: `/api/v1/research/${project._id}?status=rejected&query=Group`, headers }); assert.equal(filtered.statusCode, 200); assert.equal(filtered.json().matchingCount, 100); assert.equal(filtered.json().counts['needs-approval'], 102);
    for (const query of ['status=arbitrary', `query=${'x'.repeat(101)}`, 'extra=invalid']) assert.equal((await app.inject({ url: `/api/v1/research/${project._id}?${query}`, headers })).statusCode, 400);
    await assert.rejects(service.overview(project._id, '', { query: 'x'.repeat(101) }), /Invalid candidate filter/);
    assert.equal(requests, 0); assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await app.close(); await store.close(); }
});
test('cross-project progress is profile-scoped, bounded and explicitly counts records rather than unique employers', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const otherProfile = await store.createProfile({ ...profileInput(), name: 'Other search' }, NOW); const service = new ResearchService(store);
    const projects = []; for (let i = 0; i < 51; i++) projects.push(await service.create(p._id, area, new Date(Date.parse(NOW) + i * 1000).toISOString()));
    const foreign = await service.create(otherProfile._id, area, NOW);
    for (const project of [projects[0]!, projects[50]!, foreign]) await service.add(project._id, [{ name: 'Same synthetic origin', website: 'https://same.example.com', point: [-97.1, 32.7], provenance: 'Synthetic summary dataset' }], NOW);
    const summary = await service.profileSummary(p._id); assert.equal(summary.totalProjects, 51); assert.equal(summary.projectsShown, 50); assert.equal(summary.partial, true); assert.equal(summary.totalCandidates, 1);
    assert.equal(summary.counts['needs-approval'], 1); assert.equal(summary.projects.some(project => project.id === foreign._id), false); assert.match(summary.label, /Not unique employers/);
    const result = await app.inject({ url: `/api/v1/profiles/${p._id}/research-summary`, headers }); assert.equal(result.statusCode, 200); assert.equal(result.json().totalCandidates, 1);
    assert.equal((await app.inject({ url: `/api/v1/profiles/${p._id}/research-summary`, headers: { host: headers.host } })).statusCode, 401);
  } finally { await app.close(); await store.close(); }
});