import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import { buildApp } from '../../apps/server/src/app.js';
import { extractResume } from '../../packages/talent/src/parser.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { fixture, listing, NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { syntheticDocx, syntheticPdf } from '../resume-fixture.js';
import { Store } from '../../packages/storage/src/index.js';
import { ResearchService } from '../../packages/research/src/index.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('M4/M5 additive state survives closing and reopening actual database connection', async () => {
  let store = await testStore(); let app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/resume`;
    await app.inject({ method: 'PUT', url, headers, payload: { text: 'Synthetic reconnect resume TypeScript', confirmedSkills: ['TypeScript'], useForMatching: true, expectedRevision: null } });
    const research = new ResearchService(store); const project = await research.create(p._id, { regions: [{ name: 'Synthetic reopen region', kind: 'radius', center: [-87.63, 41.88], radiusKm: 2 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic' }, NOW);
    await research.add(project._id, [{ name: 'Synthetic saved business', point: [-87.63, 41.88], provenance: 'Synthetic' }], NOW);
    await app.close(); await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests'); app = await buildApp(store, TOKEN, () => NOW);
    assert.equal((await app.inject({ url, headers })).json().resume.text, 'Synthetic reconnect resume TypeScript'); assert.equal((await new ResearchService(store).overview(project._id)).counts['needs-approval'], 1);
    assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await app.close(); await store.close(); }
});
test('isolated DOCX and PDF text extraction uses synthetic documents only', { timeout: 60000 }, async () => {
  const docx = await extractResume('docx', syntheticDocx().toString('base64')); assert.match(docx.text, /Synthetic Developer TypeScript/); assert.match(docx.warning, /Review/);
  const pdf = await extractResume('pdf', syntheticPdf().toString('base64')); assert.match(pdf.text, /Synthetic Developer TypeScript/);
});
test('parser rejects malformed/mismatched/oversized files, entities and archive bombs', { timeout: 60000 }, async () => {
  await assert.rejects(extractResume('pdf', 'Zm9vYmFyYmF6')); await assert.rejects(extractResume('docx', 'x'.repeat(1333344)));
  await assert.rejects(extractResume('docx', syntheticDocx('', { 'word/document.xml': strToU8('<!DOCTYPE w:document [<!ENTITY x SYSTEM "https://forbidden.example.com">]><w:document/>') }).toString('base64')));
  await assert.rejects(extractResume('docx', syntheticDocx('text', { 'huge.bin': new Uint8Array(8000001) }).toString('base64')));
  const external = syntheticDocx('Synthetic text without loading external relations', { 'word/_rels/document.xml.rels': strToU8('<Relationships><Relationship Target="https://forbidden.example.com/pixel" TargetMode="External"/></Relationships>') });
  assert.match((await extractResume('docx', external.toString('base64'))).text, /Synthetic text/);
});
test('resume API review persists encrypted, reconnects, deletes and rejects unauthorized/invalid requests', async () => {
  const store = await testStore(); let app = await buildApp(store, TOKEN, () => NOW); const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/resume`;
  const body = { text: 'Synthetic private-name developer TypeScript resume', confirmedSkills: ['TypeScript'], useForMatching: true, expectedRevision: null };
  try {
    assert.equal((await app.inject({ method: 'PUT', url, headers, payload: body })).statusCode, 200);
    const row = await store.db.collection('resumes').findOne(); assert.equal(JSON.stringify(row).includes('private-name'), false);
    await app.close(); app = await buildApp(store, TOKEN, () => NOW); assert.equal((await app.inject({ url, headers })).json().resume.text, body.text);
    assert.equal((await app.inject({ url, headers: { host: headers.host } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'PUT', url, headers, payload: { ...body, extra: true } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'PUT', url, headers, payload: { ...body, text: '' } })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/providers/local/models', headers, payload: { consent: false } })).statusCode, 400);
    const revision = (await app.inject({ url, headers })).json().revision;
    await app.inject({ method: 'DELETE', url, headers, payload: { expectedRevision: revision } }); assert.equal(await store.db.collection('resumes').countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('analysis uses unique observed jobs without changing verified publication or report dedup', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); await store.importFixture(p._id, fixture([listing({ description: 'TypeScript TypeScript React Docker' })])); await store.enqueue(p._id, 'analysis-first', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/resume`, headers, payload: { text: 'Synthetic TypeScript experience', confirmedSkills: ['TypeScript'], useForMatching: true, expectedRevision: null } });
    const result = (await app.inject({ url: `/api/v1/profiles/${p._id}/analysis`, headers })).json(); assert.equal(result.statistics.denominator, 1); assert.equal(result.statistics.skills.find((s: { skill: string }) => s.skill === 'TypeScript').count, 1); assert.equal(result.jobs[0].fit, 'confirmed-skill-overlap');
    await store.enqueue(p._id, 'analysis-second', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick(); assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.observations.countDocuments(), 1);
  } finally { await app.close(); await store.close(); }
});