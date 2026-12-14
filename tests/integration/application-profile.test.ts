import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { Store } from '../../packages/storage/src/index.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
const fields = { firstName: 'Synthetic Private-name', email: 'private-contact@example.com', city: 'Chicago' };

test('application profile API encrypts confirmed fields, persists on reconnect and isolates profile/token contexts', async () => {
  let store = await testStore(); let app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/application-profile`;
    assert.equal((await app.inject({ url, headers })).json().fields, null);
    const response = await app.inject({ method: 'PUT', url, headers, payload: { fields, confirmed: true, expectedRevision: null } }); assert.equal(response.statusCode, 200); const saved = response.json();
    const rows = new ApplicationProfiles(store, TOKEN).rows; const row = await rows.findOne({ _id: p._id }); assert.ok(row);
    assert.equal(JSON.stringify(row).includes(fields.firstName), false); assert.equal(JSON.stringify(row).includes(fields.email), false);
    await rows.insertOne({ ...row, _id: other._id }); await assert.rejects(new ApplicationProfiles(store, TOKEN).read(other._id), /Cannot read/);
    await assert.rejects(new ApplicationProfiles(store, `${TOKEN}-different`).read(p._id), /Cannot read/);
    await app.close(); await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests'); app = await buildApp(store, TOKEN, () => NOW);
    assert.deepEqual((await app.inject({ url, headers })).json(), saved);
    assert.deepEqual((await app.inject({ url: `${url}/metadata`, headers })).json(), { revision: saved.revision, updatedAt: NOW });
    assert.equal((await store.profile(p._id)).schedule.enabled, false); assert.equal(await store.runs.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('application profile API rejects unauthorized, cross-origin, extra/sensitive fields and unconfirmed saves', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/application-profile`; const payload = { fields, confirmed: true, expectedRevision: null };
    assert.equal((await app.inject({ url, headers: { host: headers.host } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'PUT', url, headers: { ...headers, origin: 'https://attacker.example' }, payload })).statusCode, 403);
    for (const invalid of [{ ...payload, confirmed: false }, { ...payload, expectedRevision: undefined }, { ...payload, fields: { ...fields, password: 'secret' } }, { ...payload, fields: {} }, { ...payload, extra: true }, { ...payload, fields: { email: 'bad' } }, { ...payload, fields: { website: 'https://owner:secret@example.com' } }]) {
      assert.equal((await app.inject({ method: 'PUT', url, headers, payload: invalid })).statusCode, 400);
    }
    assert.equal((await app.inject({ url: `${url}?includeSensitive=true`, headers })).statusCode, 400);
    assert.equal(await store.db.collection('applicationProfiles').countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('concurrent application saves fence stale tabs and separate contact deletion from resume deletion', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(profileInput(), NOW); const profiles = new ApplicationProfiles(store, TOKEN); const resumes = new ResumeService(store, TOKEN);
    const resume = await resumes.save(p._id, { text: 'Synthetic resume', confirmedSkills: [], useForMatching: false }, null, NOW);
    const saved = await profiles.save(p._id, fields, true, null, NOW);
    const results = await Promise.allSettled(['one', 'two'].map(city => profiles.save(p._id, { ...fields, city }, true, saved.revision, NOW)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(results.filter(r => r.status === 'rejected').length, 1);
    await assert.rejects(profiles.delete(p._id, saved.revision), /changed/); await assert.rejects(profiles.save(p._id, fields, false, null, NOW), /confirm/i);
    assert.deepEqual(await resumes.read(p._id), resume);
    await resumes.delete(p._id, resume.revision); assert.ok((await profiles.read(p._id)).fields);
    const current = await profiles.metadata(p._id); await profiles.delete(p._id, current.revision); assert.equal((await profiles.read(p._id)).fields, null);
    assert.equal(await profiles.rows.countDocuments(), 0);
    const creates = await Promise.allSettled(['first', 'second'].map(firstName => profiles.save(p._id, { firstName }, true, null, NOW)));
    assert.equal(creates.filter(r => r.status === 'fulfilled').length, 1); assert.equal(creates.filter(r => r.status === 'rejected').length, 1);
  } finally { await store.close(); }
});
test('unreadable application contacts can only be explicitly deleted using current metadata revision', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(profileInput(), NOW); const profiles = new ApplicationProfiles(store, TOKEN); const saved = await profiles.save(p._id, fields, true, null, NOW);
    const rotated = new ApplicationProfiles(store, `${TOKEN}-rotated`); await assert.rejects(rotated.read(p._id), /Cannot read/);
    await assert.rejects(rotated.save(p._id, { firstName: 'Forbidden overwrite' }, true, saved.revision, NOW), /Cannot read/);
    assert.deepEqual((await profiles.read(p._id)).fields, fields);
    assert.equal((await rotated.metadata(p._id)).revision, saved.revision); await assert.rejects(rotated.delete(p._id, null), /changed/);
    await rotated.delete(p._id, saved.revision); assert.equal((await profiles.read(p._id)).fields, null);
  } finally { await store.close(); }
});

test('selected application contact API is confirmed, revision-bound and returns only exactly selected saved values', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW); const contacts = new ApplicationProfiles(store, TOKEN);
    const saved = await contacts.save(p._id, fields, true, null, NOW); const url = `/api/v1/profiles/${p._id}/application-profile/selected`;
    const payload = { selection: ['email'], expectedRevision: saved.revision, confirmed: true };
    const response = await app.inject({ method: 'POST', url, headers, payload }); assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { fields: { email: fields.email }, revision: saved.revision, updatedAt: NOW }); assert.equal(response.body.includes(fields.firstName), false); assert.equal(response.body.includes('cipher'), false);
    assert.equal((await app.inject({ method: 'POST', url, headers: { host: headers.host }, payload })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, origin: 'https://employer.example' }, payload })).statusCode, 403);
    for (const bad of [{ ...payload, confirmed: false }, { ...payload, expectedRevision: null }, { ...payload, selection: [] }, { ...payload, selection: ['email', 'email'] }, { ...payload, selection: ['password'] }, { ...payload, selection: ['__proto__'] }, { ...payload, extra: true }, { ...payload, selection: ['phone'] }]) {
      assert.equal((await app.inject({ method: 'POST', url, headers, payload: bad })).statusCode, 400);
    }
    assert.equal((await app.inject({ method: 'POST', url: `${url}?all=true`, headers, payload })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/profiles/${other._id}/application-profile/selected`, headers, payload })).statusCode, 409);
    await contacts.save(p._id, { email: 'changed@example.com' }, true, saved.revision, NOW);
    const stale = await app.inject({ method: 'POST', url, headers, payload }); assert.equal(stale.statusCode, 409); assert.equal(stale.body.includes(fields.email), false);
    const current = await contacts.metadata(p._id); await contacts.delete(p._id, current.revision);
    assert.equal((await app.inject({ method: 'POST', url, headers, payload })).statusCode, 409);
    const unreadable = await contacts.save(p._id, fields, true, null, NOW);
    const row = await contacts.rows.findOne({ _id: p._id }); assert.ok(row); await contacts.rows.insertOne({ ...row, _id: other._id });
    const copied = await app.inject({ method: 'POST', url: `/api/v1/profiles/${other._id}/application-profile/selected`, headers, payload: { ...payload, expectedRevision: unreadable.revision } });
    assert.equal(copied.statusCode, 400); assert.match(copied.body, /Cannot read/); assert.equal(copied.body.includes(fields.email), false);
    await assert.rejects(new ApplicationProfiles(store, `${TOKEN}-wrong`).selected(p._id, ['email'], unreadable.revision, true), /Cannot read/);
    assert.equal(await store.runs.countDocuments(), 0); assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await app.close(); await store.close(); }
});