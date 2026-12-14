import test from 'node:test';
import assert from 'node:assert/strict';
import { ResearchService } from '../../packages/research/src/index.js';
import type { SearchArea } from '../../packages/geography/src/index.js';
import { NOW, profileInput, testStore } from '../helpers.js';
const area: SearchArea = { regions: [{ name: 'Synthetic central area', kind: 'radius', center: [-87.63, 41.88], radiusKm: 2 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic test area' };
const now = () => new Date().toISOString();
test('explicit homepage budgets bound dispatch and preserve durable remaining work with no implicit approval', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let requests = 0;
    const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => { requests++; return { body: '<a href="/careers">Careers</a>', contentType: 'text/html' }; } });
    const project = await service.create(p._id, area, now());
    await service.add(project._id, Array.from({ length: 3 }, (_, i) => ({ name: `Synthetic budget ${i}`, website: `https://budget-${i}.example.com`, point: [-87.63, 41.88] as [number, number], provenance: 'Synthetic budget fixtures' })), NOW);
    let candidates = (await service.overview(project._id)).candidates;
    for (const candidate of candidates.slice(0, 2)) await service.approveCandidate(project._id, candidate._id, candidate.website!, 'Synthetic exact-origin ownership approval');
    await assert.rejects(service.batch(project._id, 'verify', true, now(), { maxCandidates: 11, maxSeconds: 45 })); assert.equal(requests, 0);
    const result = await service.batch(project._id, 'verify', true, now(), { maxCandidates: 1, maxSeconds: 5 }); assert.equal(requests, 1); assert.deepEqual(result.budget, { maxCandidates: 1, maxSeconds: 5 });
    await service.batch(project._id, 'verify', true, now(), { maxCandidates: 1, maxSeconds: 5 }); assert.equal(requests, 2);
    candidates = (await service.overview(project._id)).candidates; assert.equal(candidates.filter(c => c.status === 'needs-approval').length, 1); assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await store.close(); }
});
test('simultaneous research batches reject at admission before claiming another project', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let release: () => void = () => {}; const ready = new Promise<void>(resolve => { release = resolve; });
    const service = new ResearchService(store, { resolve: async () => { await ready; return [{ address: '8.8.8.8', family: 4 }]; }, dispatch: async () => ({ body: '{"elements":[]}', contentType: 'application/json' }) });
    const first = await service.create(p._id, area, now()); const second = await service.create(p._id, area, now()); const running = service.batch(first._id, 'enumerate', true, now());
    try { await assert.rejects(service.batch(second._id, 'verify', true, now()), /One research batch/); } finally { release(); await running; }
    assert.equal((await service.project(second._id)).leaseToken, null);
  } finally { await store.close(); }
});
test('configured deadline aborts in-flight homepage work and leaves candidate ready for explicit restart', { timeout: 15000 }, async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let calls = 0;
    const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async (_url, _address, signal) => {
      calls++; return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    } });
    const project = await service.create(p._id, area, NOW); await service.add(project._id, [{ name: 'Synthetic deadline', website: 'https://deadline.example.com', point: [-87.63, 41.88], provenance: 'Synthetic' }], NOW); const c = (await service.overview(project._id)).candidates[0]!;
    await service.approveCandidate(project._id, c._id, c.website!, 'Synthetic exact-origin ownership evidence');
    const start = performance.now(); await assert.rejects(service.batch(project._id, 'verify', true, now(), { maxCandidates: 1, maxSeconds: 5 }));
    assert.ok(performance.now() - start < 10000); assert.equal(calls, 1); const overview = await service.overview(project._id); assert.equal(overview.candidates[0]!.status, 'ready'); assert.equal(overview.project.status, 'paused'); assert.equal(overview.project.leaseToken, null);
  } finally { await store.close(); }
});
test('10,000 candidate benchmark imports and deduplicates durably without network or auto-approval', { timeout: 60000 }, async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let requests = 0; const service = new ResearchService(store, { dispatch: async () => { requests++; throw new Error(); } });
    const project = await service.create(p._id, area, NOW); const start = performance.now();
    for (let batch = 0; batch < 10; batch++) await service.add(project._id, Array.from({ length: 1000 }, (_, i) => ({ name: `Synthetic business ${batch * 1000 + i}`, website: `https://business-${batch * 1000 + i}.example.com`, point: [-87.63, 41.88] as [number, number], provenance: 'Synthetic stress dataset, no real employers' })), NOW);
    assert.equal(await service.candidates.countDocuments(), 10000); assert.equal(requests, 0); assert.equal((await service.overview(project._id)).counts['needs-approval'], 10000);
    await service.add(project._id, [{ name: 'Duplicate same employer', website: 'https://business-0.example.com/', point: [-87.63, 41.88], provenance: 'Synthetic duplicate dataset row' }], NOW); assert.equal(await service.candidates.countDocuments(), 10000);
    const reopened = new ResearchService(store); assert.equal((await reopened.overview(project._id)).candidates.length, 100); assert.equal((await store.profile(p._id)).sources.length, 1); assert.equal((await store.profile(p._id)).schedule.enabled, false);
    console.log(`10k synthetic candidates persisted in ${Math.round(performance.now() - start)}ms; environment-specific, not a live-research ETA.`);
  } finally { await store.close(); }
});
test('candidate geography/provenance/ATS boundary, exact approval and same-origin career discovery', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); const paths: string[] = [];
    const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => { paths.push(url.href); return { body: '<a href="/careers">Careers</a><a href="https://external-ats.example.net/jobs">Careers</a><a href="/apply">Careers</a>', contentType: 'text/html' }; } });
    const r = await service.create(p._id, area, now()); await assert.rejects(service.create(p._id, { ...area, confirmed: false }, now()));
    const imported = await service.add(r._id, [{ name: 'Synthetic employer', website: 'https://employer.example.com/', point: [-87.63, 41.88], provenance: 'Synthetic directory' }, { name: 'ATS forbidden', website: 'https://boards.greenhouse.io/x', point: [-87.63, 41.88], provenance: 'Synthetic' }, { name: 'Outside', point: [0, 0], provenance: 'Synthetic' }], now()); assert.equal(imported.rejected, 2);
    assert.match((await service.project(r._id)).dataset, /Imported/); assert.equal((await service.project(r._id)).dataset.includes('OpenStreetMap'), false);
    await service.batch(r._id, 'verify', true, now()); assert.deepEqual(paths, []);
    const candidate = (await service.overview(r._id)).candidates[0]!; await assert.rejects(service.approveCandidate(r._id, candidate._id, 'https://other.example.com', 'Synthetic ownership proof'));
    await service.approveCandidate(r._id, candidate._id, candidate.website!, 'Synthetic ownership evidence from official employer');
    await service.batch(r._id, 'verify', true, now()); assert.deepEqual(paths, ['https://employer.example.com/']);
    const checked = (await service.overview(r._id)).candidates[0]!; assert.deepEqual(checked.careers, ['https://employer.example.com/careers']);
    const proposed = await service.monitoringProposal(r._id, checked._id, checked.careers[0]!, 'Explicit synthetic employer site confirmation'); assert.equal(proposed.source.approved, true); assert.equal((await store.profile(p._id)).sources.length, 1);
  } finally { await store.close(); }
});
test('enumeration checkpoints/cache survive service restart and never visits candidate sites', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); const calls: string[] = []; const hooks = { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async (url: URL) => { calls.push(url.hostname); return { body: JSON.stringify({ elements: [{ type: 'node', id: 1, lon: -87.63, lat: 41.88, tags: { name: 'Synthetic local office', office: 'company', website: 'https://synthetic.example.com' } }] }), contentType: 'application/json' }; } };
    const service = new ResearchService(store, hooks); const project = await service.create(p._id, area, now()); await service.batch(project._id, 'enumerate', true, now());
    const restarted = new ResearchService(store, hooks); const result = await restarted.overview(project._id); assert.equal(result.project.nextCell, 1); assert.equal(result.counts['needs-approval'], 1); assert.deepEqual(calls, ['overpass-api.de']); assert.equal(result.project.status, 'paused');
  } finally { await store.close(); }
});
test('research cancellation fences checkpoint and new dispatch, reclaim expired lease', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let dispatches = 0; let service: ResearchService; let id = '';
    service = new ResearchService(store, { resolve: async () => { await service.cancel(id); return [{ address: '8.8.8.8', family: 4 }]; }, dispatch: async () => { dispatches++; return { body: '{}', contentType: 'application/json' }; } });
    id = (await service.create(p._id, area, now()))._id; await assert.rejects(service.batch(id, 'enumerate', true, now())); assert.equal(dispatches, 0); assert.equal((await service.project(id)).nextCell, 0); assert.equal((await service.project(id)).status, 'cancelled');
    await service.projects.updateOne({ _id: id }, { $set: { status: 'running', leaseUntil: NOW, leaseToken: 'dead-owner' } }); const recovered = new ResearchService(store); await recovered.batch(id, 'verify', true, now()); assert.equal((await recovered.project(id)).status, 'paused');
  } finally { await store.close(); }
});
test('another process revoking lease or candidate approval during DNS prevents dispatch', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); let requests = 0; let candidateId = ''; let service: ResearchService;
    service = new ResearchService(store, { resolve: async () => { await service.candidates.updateOne({ _id: candidateId }, { $set: { status: 'rejected' } }); return [{ address: '8.8.8.8', family: 4 }]; }, dispatch: async () => { requests++; return { body: '<a href="/careers">Careers</a>', contentType: 'text/html' }; } });
    const r = await service.create(p._id, area, now()); await service.add(r._id, [{ name: 'Synthetic revoke', website: 'https://revoke.example.com', point: [-87.63, 41.88], provenance: 'Synthetic' }], now()); candidateId = (await service.overview(r._id)).candidates[0]!._id;
    await service.approveCandidate(r._id, candidateId, 'https://revoke.example.com', 'Synthetic employer ownership evidence'); await service.batch(r._id, 'verify', true, now()); assert.equal(requests, 0); assert.equal((await service.overview(r._id)).counts.rejected, 1);
  } finally { await store.close(); }
});
test('named boundary assembled only when all outer segments close; holes never silently filled', async () => {
  const store = await testStore(); try {
    let holes = false; const service = new ResearchService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => ({ contentType: 'application/json', body: JSON.stringify({ elements: [{ id: 5, tags: { name: 'Synthetic place' }, members: [{ role: 'outer', geometry: [{ lon: 0, lat: 0 }, { lon: 1, lat: 0 }, { lon: 1, lat: 1 }] }, { role: 'outer', geometry: [{ lon: 0, lat: 0 }, { lon: 1, lat: 1 }] }, ...(holes ? [{ role: 'inner', geometry: [{ lon: 0.2, lat: 0.2 }] }] : [])] }] }) }) });
    const lookup = await service.locate('Synthetic place', 'US', true); assert.equal(lookup.places[0]?.regions.length, 1); assert.equal((await service.locate('Synthetic place', 'US', true)).places[0]?.regions.length, 1);
    await service.cache.deleteMany({}); await store.db.collection('researchLimits').deleteMany({}); holes = true; assert.equal((await service.locate('Synthetic place', 'US', true)).places[0]?.regions.length, 0);
    await assert.rejects(service.locate('Place"; malicious query', 'US', true)); await assert.rejects(service.locate('Synthetic place', 'US', false));
  } finally { await store.close(); }
});