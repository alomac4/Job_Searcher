import test from 'node:test';
import assert from 'node:assert/strict';
import { placeCandidate, type PlaceRecord } from '../../packages/research/src/places.js';
import { distanceKm, validateArea, type SearchArea } from '../../packages/geography/src/index.js';
import { dfwTestArea } from '../../packages/geography/src/dfw.js';
const area: SearchArea = { regions: [{ name: 'Arlington 50 miles', kind: 'radius', center: [-97.107194277718, 32.735640816087], radiusKm: 80.4672 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic test of user-selected radius' };
const record: PlaceRecord = { id: 'synthetic-place', point: [-97.1, 32.74], names: { primary: 'Synthetic business' }, websites: ['https://employer.example.com/location'], sources: [{ dataset: 'synthetic', license: 'CC0' }] };
test('DFW scope is exact 50-mile radius, not administrative entire metro; key cities included', () => {
  const preset = dfwTestArea(); assert.equal(preset.confirmed, false); assert.equal(preset.remoteCountry, 'US'); assert.deepEqual(preset.regions[0]!.center, area.regions[0]!.center); preset.confirmed = true; assert.equal(dfwTestArea().confirmed, false);
  validateArea(area); assert.equal(area.regions[0]!.radiusKm, 50 * 1.609344);
  for (const point of [[-96.797, 32.777], [-97.331, 32.755], [-97.04, 32.9]] as [number, number][]) assert.ok(distanceKm(area.regions[0]!.center!, point) < 80.4672);
  assert.equal(placeCandidate({ ...record, point: [-96.0, 33.5] }, area, '2026-10-21.0').status, 'outside');
});
test('Places creates unapproved provenance-linked candidates, never infers remote hiring', () => {
  const result = placeCandidate(record, area, '2026-10-21.0'); assert.equal(result.status, 'candidate'); if (result.status !== 'candidate') return;
  assert.equal(result.origin, 'https://employer.example.com'); assert.match(result.candidate.provenance, /synthetic-place/); assert.match(result.candidate.provenance, /CC0/); assert.equal(result.candidate.remoteEvidence, undefined); assert.equal('approved' in result.candidate, false);
});
test('closed/missing/HTTP/private/board/invalid places stay explicitly excluded', () => {
  assert.equal(placeCandidate({ ...record, operating_status: 'permanently_closed' }, area, '2026-10-21.0').status, 'closed');
  assert.equal(placeCandidate({ ...record, websites: [] }, area, '2026-10-21.0').status, 'missing-website');
  for (const website of ['http://employer.example.com', 'https://127.0.0.1', 'https://boards.greenhouse.io/x', 'https://www.facebook.com/employer', 'https://www.yelp.com/biz/business']) assert.equal(placeCandidate({ ...record, websites: [website] }, area, '2026-10-21.0').status, 'unsupported-website');
  assert.equal(placeCandidate({ ...record, point: [NaN, 32] }, area, '2026-10-21.0').status, 'invalid');
});