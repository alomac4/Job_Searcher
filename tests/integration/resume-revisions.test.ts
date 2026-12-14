import test from 'node:test';
import assert from 'node:assert/strict';
import type { LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../apps/server/src/app.js';
import { ResumeService, RESUME_HISTORY_LIMIT } from '../../packages/talent/src/resumes.js';
import { seal } from '../../packages/talent/src/index.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
const draft = { text: 'Synthetic revision confidential-name TypeScript', confirmedSkills: ['TypeScript'], useForMatching: false };
test('encrypted bounded revision history survives service reopen, previews without saving and deletes completely', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/resume`; let revision: string | null = null; const savedIds: string[] = [];
    for (let i = 0; i < 13; i++) {
      const response: LightMyRequestResponse = await app.inject({ method: 'PUT', url, headers, payload: { ...draft, text: `${draft.text} ${i}`, expectedRevision: revision } });
      assert.equal(response.statusCode, 200); const nextRevision: string = response.json<{ revision: string }>().revision; revision = nextRevision; savedIds.push(nextRevision);
    }
    const row = await store.db.collection('resumes').findOne(); assert.equal(JSON.stringify(row).includes('confidential-name'), false); assert.equal(row!.history.length, RESUME_HISTORY_LIMIT);
    const service = new ResumeService(store, TOKEN); const history = await service.revisions(p._id); assert.equal(history.revisions.length, 10); assert.equal(JSON.stringify(history).includes('TypeScript'), false);
    assert.equal((await service.readRevision(p._id, history.revisions[0]!.id)).resume.text, `${draft.text} 11`);
    assert.equal((await service.read(p._id)).resume!.text, `${draft.text} 12`); await assert.rejects(service.readRevision(p._id, savedIds[0]!), /not found/);
    const other = await store.createProfile({ ...profileInput(), name: 'Other profile' }, NOW); await assert.rejects(service.readRevision(other._id, history.revisions[0]!.id), /not found/);
    const restored = await service.save(p._id, (await service.readRevision(p._id, history.revisions[0]!.id)).resume, revision, NOW); assert.equal(restored.resume.text, `${draft.text} 11`);
    assert.equal((await service.revisions(p._id)).revisions[0]!.id, revision);
    const latestHistory = await service.rows.findOne({ _id: p._id }); const entries = latestHistory!.history!;
    await service.rows.updateOne({ _id: p._id }, { $set: { 'history.0.value': entries[1]!.value } });
    await assert.rejects(service.readRevision(p._id, entries[0]!.id), /Cannot decrypt/);
    await store.db.collection('analysisCache').insertMany([{ profileId: p._id, value: 'synthetic' }, { profileId: other._id, value: 'synthetic-other' }, { value: 'synthetic-legacy' }]);
    const removed = await app.inject({ method: 'DELETE', url, headers, payload: { expectedRevision: restored.revision } }); assert.equal(removed.statusCode, 200); assert.equal(removed.json().historyDeleted, true);
    assert.equal((await service.read(p._id)).resume, null); assert.deepEqual((await service.revisions(p._id)).revisions, []); assert.equal(await store.db.collection('analysisCache').countDocuments(), 1);
    assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await app.close(); await store.close(); }
});
test('stale and concurrent saves or deletes cannot silently overwrite a newer resume', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/resume`;
    assert.equal((await app.inject({ method: 'PUT', url, headers, payload: draft })).statusCode, 400);
    const initial = (await app.inject({ method: 'PUT', url, headers, payload: { ...draft, expectedRevision: null } })).json();
    const results = await Promise.all(['one', 'two'].map(text => app.inject({ method: 'PUT', url, headers, payload: { ...draft, text, expectedRevision: initial.revision } })));
    assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]); const current = (await app.inject({ url, headers })).json();
    assert.notEqual(current.revision, initial.revision); assert.equal((await app.inject({ method: 'DELETE', url, headers, payload: { expectedRevision: initial.revision } })).statusCode, 409);
    assert.equal((await app.inject({ method: 'DELETE', url, headers })).statusCode, 400);
    assert.equal((await app.inject({ url: `${url}/revisions`, headers: { host: headers.host } })).statusCode, 401);
    assert.equal((await app.inject({ url: `${url}/revision?revision=missing`, headers })).statusCode, 404);
    assert.equal((await app.inject({ url: `${url}/revision?revision=missing&extra=bad`, headers })).statusCode, 400);
    const emptyProfile = await store.createProfile({ ...profileInput(), name: 'Concurrent first save' }, NOW); const emptyUrl = `/api/v1/profiles/${emptyProfile._id}/resume`;
    const creates = await Promise.all(['first', 'second'].map(text => app.inject({ method: 'PUT', url: emptyUrl, headers, payload: { ...draft, text, expectedRevision: null } })));
    assert.deepEqual(creates.map(response => response.statusCode).sort(), [200, 409]);
  } finally { await app.close(); await store.close(); }
});
test('legacy encrypted resume upgrades on explicit save and unreadable resume permits explicit revision-checked deletion', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(profileInput(), NOW); const service = new ResumeService(store, TOKEN); const old = { ...draft, updatedAt: NOW };
    await service.rows.insertOne({ _id: p._id, value: seal(old, TOKEN, p._id) }); const legacy = await service.read(p._id); assert.match(legacy.revision!, /^legacy-/);
    await service.save(p._id, { ...draft, text: 'Reviewed next version' }, legacy.revision, NOW);
    assert.equal((await service.readRevision(p._id, legacy.revision!)).resume.text, old.text);
    const wrongKey = new ResumeService(store, 'different-synthetic-owner-token-123456789'); await assert.rejects(wrongKey.read(p._id), /Cannot decrypt/);
    const metadata = await wrongKey.revisions(p._id); await assert.rejects(wrongKey.save(p._id, draft, metadata.revision, NOW), /Cannot decrypt/);
    await wrongKey.delete(p._id, metadata.revision); assert.equal(await service.rows.countDocuments(), 0);
  } finally { await store.close(); }
});

test('delayed local analysis cannot recreate a cache after resume save or deletion, including a concurrent commit', { timeout: 30000 }, async t => {
  const store = await testStore(); let release!: () => void; let pending: Promise<boolean> | undefined;
  try {
    const p = await store.createProfile(profileInput(), NOW); const service = new ResumeService(store, TOKEN); const cache = store.db.collection('analysisCache');
    const initial = await service.save(p._id, draft, null, NOW); const result = { mentions: ['TypeScript'], provider: 'synthetic-local' };
    assert.equal(await service.cacheAnalysis(p._id, initial.revision, 'initial-analysis', result), true);
    assert.equal((await service.read(p._id)).revision, initial.revision); assert.doesNotMatch(JSON.stringify(await cache.findOne()), /TypeScript|synthetic-local/);
    const next = await service.save(p._id, { ...draft, text: 'Newer synthetic resume' }, initial.revision, NOW);
    assert.equal(await service.cacheAnalysis(p._id, initial.revision, 'stale-analysis', result), false);
    let reached!: () => void; const reachedWrite = new Promise<void>(resolve => { reached = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
    const write = service.rows.updateOne.bind(service.rows); let first = true;
    t.mock.method(service.rows, 'updateOne', async (...args: Parameters<typeof service.rows.updateOne>) => {
      if (first) { first = false; reached(); await gate; }
      return write(...args);
    });
    pending = service.cacheAnalysis(p._id, next.revision, 'delayed-analysis', result); await reachedWrite;
    await service.delete(p._id, next.revision); release(); assert.equal(await pending, false);
    assert.equal(await cache.countDocuments(), 0); assert.equal((await service.read(p._id)).resume, null);
    assert.equal(await service.cacheAnalysis(p._id, next.revision, 'after-delete-analysis', result), false);
    assert.equal(await service.cacheAnalysis(p._id, null, 'no-resume-analysis', result), false); assert.equal(await cache.countDocuments(), 0);
  } finally { release?.(); await pending?.catch(() => {}); await store.close(); }
});
