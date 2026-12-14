import test from 'node:test';
import assert from 'node:assert/strict';
import { ManualContactSession, manualApplicationTarget, type ManualContactPort } from '../../packages/talent/src/manual-application.js';
import { validateApplicationSelection } from '../../packages/talent/src/application.js';

const target = () => ({ employerJobId: 'synthetic-job', title: 'Synthetic engineer', applyUrl: 'https://employer.example/apply' });
function fixture() {
  let now = 1000; let revision: string | null = 'revision-one'; let reads = 0; let writes = 0; let copied = ''; let id = 0;
  const contacts: ManualContactPort = { selected: async (_profile, fields, expected) => { reads++; assert.deepEqual(fields, ['email']); assert.equal(expected, revision); return { fields: { email: 'selected@example.com' }, revision: revision! }; }, metadata: async () => ({ revision }) };
  const session = new ManualContactSession('profile-one', target(), contacts, () => now, () => `review-${++id}`);
  return { session, contacts, prepare: () => session.prepare(['email'], 'revision-one', true), write: async (value: string) => { writes++; copied = value; },
    advance: () => { now += 120000; }, change: () => { revision = 'revision-two'; }, remove: () => { revision = null; }, reads: () => reads, writes: () => writes, copied: () => copied };
}
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
test('manual selection and target validation exclude sensitive, repeated, unsafe and credential-bearing values', () => {
  for (const value of [null, [], new Array(1), ['email', 'email'], ['password'], ['__proto__'], Array.from({ length: 11 }, () => 'email')]) assert.throws(() => validateApplicationSelection(value));
  const original = ['email']; const selected = validateApplicationSelection(original); original[0] = 'phone'; assert.deepEqual(selected, ['email']);
  for (const applyUrl of ['http://example.com', 'javascript:alert(1)', 'https://owner:secret@example.com', '', 'https://example.com/\n']) assert.throws(() => manualApplicationTarget({ ...target(), applyUrl }));
  assert.throws(() => manualApplicationTarget({ ...target(), title: '' })); assert.throws(() => new ManualContactSession('../profile', target(), {} as ManualContactPort));
});
test('manual contacts require explicit selected review and clipboard consent, never all values or automatic writes', async () => {
  const f = fixture(); await assert.rejects(f.session.prepare(['email'], 'revision-one', false)); assert.equal(f.reads(), 0);
  const review = await f.prepare(); assert.equal(f.reads(), 1); assert.equal(f.writes(), 0); assert.deepEqual(review.fields, { email: 'selected@example.com' });
  review.fields.email = 'tampered@example.com'; await f.session.copy(review.id, 'email', true, f.write); assert.equal(f.copied(), 'selected@example.com');
  await assert.rejects(f.session.copy(review.id, 'email', true, f.write)); assert.equal(f.writes(), 1);
});
test('expiry, revision edits/deletion and unconfirmed copy consume consent before any clipboard dispatch', async () => {
  for (const mode of ['expired', 'changed', 'deleted', 'unconfirmed', 'unselected']) {
    const f = fixture(); const review = await f.prepare();
    if (mode === 'expired') f.advance(); if (mode === 'changed') f.change(); if (mode === 'deleted') f.remove();
    await assert.rejects(f.session.copy(review.id, mode === 'unselected' ? 'phone' : 'email', mode !== 'unconfirmed', f.write));
    await assert.rejects(f.session.copy(review.id, 'email', true, f.write)); assert.equal(f.writes(), 0);
  }
});
test('replacement review, modified selected response and failed clipboard dispatch have no automatic retry', async () => {
  const f = fixture(); const old = await f.prepare(); const next = await f.prepare(); assert.notEqual(old.id, next.id);
  await assert.rejects(f.session.copy(old.id, 'email', true, f.write)); await assert.rejects(f.session.copy(next.id, 'email', true, f.write));
  const final = await f.prepare(); let attempts = 0;
  await assert.rejects(f.session.copy(final.id, 'email', true, async () => { attempts++; throw Error('synthetic clipboard denial'); }));
  await assert.rejects(f.session.copy(final.id, 'email', true, f.write)); assert.equal(attempts, 1); assert.equal(f.writes(), 0);
  f.contacts.selected = async () => ({ fields: { email: 'selected@example.com', phone: '+1 312-555-0100' }, revision: 'revision-one' });
  await assert.rejects(f.prepare(), /Unexpected/);
});
test('closing or invalidating fences late selected responses and later copies without recalling responses already dispatched', async () => {
  for (const close of [false, true]) {
    const f = fixture(); const waiting = gate(); f.contacts.selected = async () => { await waiting.promise; return { fields: { email: 'late@example.com' }, revision: 'revision-one' }; };
    const pending = f.prepare(); if (close) f.session.close(); else f.session.invalidate(); waiting.release(); await assert.rejects(pending, /closed/); assert.equal(f.writes(), 0);
  }
});
test('cancellation at metadata wait prevents clipboard, while dispatched write cannot be recalled and late success is rejected', async () => {
  const f = fixture(); let review = await f.prepare(); const metadata = gate();
  f.contacts.metadata = async () => { await metadata.promise; return { revision: 'revision-one' }; };
  const pending = f.session.copy(review.id, 'email', true, f.write); f.session.invalidate(); metadata.release(); await assert.rejects(pending, /closed/); assert.equal(f.writes(), 0);
  f.contacts.metadata = async () => ({ revision: 'revision-one' }); review = await f.prepare(); const dispatched = gate(); const finish = gate();
  const late = f.session.copy(review.id, 'email', true, async value => { await f.write(value); dispatched.release(); await finish.promise; }); await dispatched.promise;
  f.session.close(); finish.release(); await assert.rejects(late, /closed/); assert.equal(f.writes(), 1);
});
test('overlapping operations refuse, input selection is copied and final metadata rejects revisions changed during load', async () => {
  const f = fixture(); const waiting = gate(); f.contacts.selected = async (_profile, fields) => { await waiting.promise; assert.deepEqual(fields, ['email']); return { fields: { email: 'selected@example.com' }, revision: 'revision-one' }; };
  const selection = ['email']; const pending = f.session.prepare(selection, 'revision-one', true); selection[0] = 'phone';
  await assert.rejects(f.prepare(), /busy/); f.change(); waiting.release(); await assert.rejects(pending, /changed/); assert.equal(f.writes(), 0);
});