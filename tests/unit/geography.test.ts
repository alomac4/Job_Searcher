import test from 'node:test';
import assert from 'node:assert/strict';
import { distanceKm, inArea, researchCells, validateArea, type SearchArea } from '../../packages/geography/src/index.js';
import { canonicalJobId, contentHash, explainLocation, matchesProfile } from '../../packages/domain/src/index.js';
import { researchGet } from '../../packages/research/src/network.js';
import { listing, profile } from '../helpers.js';
const area: SearchArea = { regions: [{ name: 'Chicago area', kind: 'radius', center: [-87.63, 41.88], radiusKm: 10 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic test geometry' };
test('radius is geodesic and not whole intersecting cities; union minus exclusions', () => {
  validateArea(area); assert.equal(distanceKm([-87.63, 41.88], [-87.63, 41.88]), 0); assert.ok(inArea([-87.63, 41.88], area)); assert.equal(inArea([-87.63, 42.1], area), false);
  const excluded = { ...area, exclusions: [{ ...area.regions[0]!, radiusKm: 1 }] }; assert.equal(inArea([-87.63, 41.88], excluded), false); assert.ok(inArea([-87.63, 41.91], excluded));
  assert.ok(researchCells(area).length > 0);
});
test('polygon holes and inclusive outer boundary vs excluded hole', () => {
  const polygon: SearchArea = { ...area, regions: [{ name: 'Square with hole', kind: 'polygon', rings: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]] }] };
  validateArea(polygon); assert.ok(inArea([0, 0], polygon)); assert.ok(inArea([3, 3], polygon)); assert.equal(inArea([1.5, 1.5], polygon), false); assert.equal(inArea([1, 1], polygon), false);
});
test('invalid rings/poles/antimeridian/huge public research rejected', () => {
  assert.throws(() => validateArea({ ...area, regions: [{ ...area.regions[0]!, center: [0, 89] }] }));
  assert.throws(() => validateArea({ ...area, regions: [{ name: 'crossing', kind: 'polygon', rings: [[[179, 0], [-179, 0], [-179, 1], [179, 0]]] }] }));
  assert.throws(() => validateArea({ ...area, regions: [{ name: 'bowtie', kind: 'polygon', rings: [[[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]] }] }));
  assert.throws(() => researchCells({ ...area, regions: [{ ...area.regions[0]!, radiusKm: 100 }] }));
});
test('one matching selectable location includes once; required all and ambiguous stay honest', () => {
  const p = profile(); const job = listing({ locations: [{ location: 'Chicago', country: 'US' }, { location: 'Boston', country: 'US' }] });
  assert.equal(matchesProfile(p, job), true); assert.equal(explainLocation(p, job).locations[0]?.status, 'matching');
  assert.equal(matchesProfile(p, { ...job, locationArrangement: 'required-all', locationArrangementEvidence: 'Must attend both offices' }), false);
  assert.equal(explainLocation(p, { ...job, locationArrangement: 'uncertain' }).status, 'uncertain');
  assert.equal(canonicalJobId(p, job), canonicalJobId(p, { ...job, locations: [...job.locations!, { location: 'Austin', country: 'US' }] }));
  assert.notEqual(contentHash(job), contentHash({ ...job, locationArrangement: 'required-all' }));
});
test('city evidence cannot establish radius; precise employer site evidence can', () => {
  const p = { ...profile(), searchArea: area }; assert.equal(explainLocation(p, listing()).status, 'uncertain');
  const precise = listing({ locations: [{ location: 'Chicago', country: 'US', coordinates: [-87.63, 41.88], precision: 'site', evidence: 'Synthetic employer office coordinates' }] });
  assert.equal(matchesProfile(p, precise), true); assert.equal(explainLocation(p, { ...precise, locations: precise.locations!.map(l => ({ ...l, precision: 'city' })) }).status, 'uncertain');
});
test('remote eligibility uses explicit country evidence and does not conflate radius', () => {
  const p = { ...profile(), searchArea: area }; const remote = listing({ workMode: 'remote' });
  assert.equal(explainLocation(p, remote).status, 'uncertain'); assert.equal(matchesProfile(p, { ...remote, remoteEligibility: { countries: ['US'], evidence: 'Employer explicitly permits US remote employment' } }), true);
  assert.equal(matchesProfile(p, { ...remote, remoteEligibility: { countries: ['CA'], evidence: 'Canada only' } }), false);
});
test('research SSRF and origin boundary prevent dispatch; cancellation before DNS completes', async () => {
  let calls = 0; const hooks = { resolve: async () => [{ address: '127.0.0.1', family: 4 }], dispatch: async () => { calls++; return { body: '', contentType: 'text/html' }; } };
  await assert.rejects(researchGet('https://employer.example.com/', () => true, new AbortController().signal, hooks));
  await assert.rejects(researchGet('https://employer.example.com/', () => false, new AbortController().signal, hooks)); assert.equal(calls, 0);
  const controller = new AbortController(); await assert.rejects(researchGet('https://employer.example.com/', () => true, controller.signal, { ...hooks, resolve: async () => { controller.abort(); return [{ address: '8.8.8.8', family: 4 }]; } })); assert.equal(calls, 0);
});
test('invalid outside/touching/intersecting polygon holes and repeated edges rejected', () => {
  const outer: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]];
  for (const hole of [ [[5, 5], [6, 5], [6, 6], [5, 5]], [[0, 1], [1, 1], [1, 2], [0, 1]], [[1, 1], [5, 1], [1, 2], [1, 1]] ] as [number, number][][]) assert.throws(() => validateArea({ ...area, regions: [{ name: 'Invalid hole', kind: 'polygon', rings: [outer, hole] }] }));
});
test('DNS that never resolves honors research deadline before any dispatch', async () => {
  let dispatched = false; const hold = setTimeout(() => {}, 1000);
  try { await assert.rejects(researchGet('https://employer.example.com/', () => true, AbortSignal.timeout(30), { resolve: () => new Promise(() => {}), dispatch: async () => { dispatched = true; return { body: '', contentType: '' }; } })); assert.equal(dispatched, false); } finally { clearTimeout(hold); }
});