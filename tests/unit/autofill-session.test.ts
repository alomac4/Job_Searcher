import test from 'node:test';
import assert from 'node:assert/strict';
import { ContactAutofillSession, type AutofillContacts, type AutofillPagePort } from '../../packages/talent/src/autofill-session.js';
import type { AutofillScan } from '../../packages/talent/src/autofill-page.js';
import type { ApplicationValues } from '../../packages/talent/src/application.js';

function fixture() {
  let revision: string | null = 'revision-1'; let time = 1000; let pageId = ''; let url = 'https://application.example.com/apply';
  let readHook = async () => {}; let metadataHook = async () => {}; let reviewHook = async () => {}; let invalidateHook = async () => {};
  const shared: ApplicationValues[] = []; let fills = 0; let invalidations = 0;
  const candidates: AutofillScan['candidates'] = [{ id: 'first-id', field: 'firstName', label: 'First name', evidence: 'exact-contact-label' }, { id: 'email-id', field: 'email', label: 'Email', evidence: 'explicit-autocomplete' }];
  const contacts: AutofillContacts = {
    async read() { await readHook(); return { revision, fields: revision ? { firstName: 'Synthetic Owner', email: 'private@example.com', city: 'Unselected city' } : null }; },
    async metadata() { await metadataHook(); return { revision }; }
  };
  const page: AutofillPagePort = {
    async scan() { pageId = 'page-1'; return { pageId, url, candidates: structuredClone(candidates), unsupported: 0 }; },
    async state() { return { pageId, url }; },
    async review(id, selections, values) {
      shared.push(structuredClone(values)); await reviewHook();
      return { reviewId: 'page-review-1', pageId: id, url, fields: selections.map(selection => ({ ...selection, label: candidates.find(candidate => candidate.id === selection.id)!.label, value: values[selection.field]! })) };
    },
    async fill() { fills++; return { filled: Object.keys(shared.at(-1)!).length, submitted: false, needsNewPageReview: true }; },
    async invalidate() { invalidations++; pageId = ''; await invalidateHook(); }
  };
  const session = new ContactAutofillSession(contacts, page, () => time);
  const begin = () => session.begin({ profileId: 'profile-1', contactRevision: 'revision-1', url, confirmed: true });
  return { session, page, contacts, begin, shared, candidates, get fills() { return fills; }, get invalidations() { return invalidations; },
    setRevision(value: string | null) { revision = value; }, setTime(value: number) { time = value; }, navigate() { url += '/next'; pageId = 'page-2'; },
    onRead(hook: typeof readHook) { readHook = hook; }, onMetadata(hook: typeof metadataHook) { metadataHook = hook; }, onReview(hook: typeof reviewHook) { reviewHook = hook; }, onInvalidate(hook: typeof invalidateHook) { invalidateHook = hook; }
  };
}
const choice = [{ id: 'first-id', field: 'firstName' as const }];
async function review(f: ReturnType<typeof fixture>) { const scan = await f.begin(); return f.session.prepare(scan.pageId, choice); }
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

test('trusted contact session exposes selected-only values only after confirmation and consumes one-time review', async () => {
  const f = fixture(); const prepared = await review(f); assert.equal(f.shared.length, 0); assert.equal(f.fills, 0);
  assert.deepEqual(prepared.fields.map(field => field.value), ['Synthetic Owner']); assert.match(prepared.disclosure, /transmit them immediately/);
  prepared.fields[0]!.value = 'Modified UI return';
  await assert.rejects(f.session.fill(prepared.id, false, true), /Confirm/); await assert.rejects(f.session.fill(prepared.id, true, false), /Confirm/);
  assert.equal(f.shared.length, 0); assert.deepEqual(await f.session.fill(prepared.id, true, true), { filled: 1, submitted: false, needsNewPageReview: true });
  assert.deepEqual(f.shared, [{ firstName: 'Synthetic Owner' }]); await assert.rejects(f.session.fill(prepared.id, true, true)); assert.equal(f.fills, 1);
});
test('saved contact edits/deletion, page navigation and review expiration reject before any page value exposure', async () => {
  for (const change of ['edit', 'delete', 'navigate', 'expire']) {
    const f = fixture(); const prepared = await review(f);
    if (change === 'edit') f.setRevision('revision-2'); if (change === 'delete') f.setRevision(null); if (change === 'navigate') f.navigate(); if (change === 'expire') f.setTime(prepared.expiresAt);
    await assert.rejects(f.session.fill(prepared.id, true, true)); assert.deepEqual(f.shared, []); assert.equal(f.fills, 0);
  }
});
test('contact revision changes during page preparation reject fill and revoke page consent', async () => {
  const f = fixture(); const prepared = await review(f); f.onReview(async () => { f.setRevision('revision-2'); });
  await assert.rejects(f.session.fill(prepared.id, true, true), /contacts changed/); assert.equal(f.fills, 0); assert.equal(f.shared.length, 1); assert.equal(f.invalidations, 2);
  await assert.rejects(f.session.fill(prepared.id, true, true));
});
test('unknown/repeated candidate mappings and failed replacement reviews revoke previous approval', async () => {
  for (const selections of [[...choice, ...choice], [{ id: 'unknown', field: 'firstName' as const }], [{ id: 'first-id', field: 'email' as const }]]) {
    const f = fixture(); const prepared = await review(f); await assert.rejects(f.session.prepare(prepared.pageId, selections), /Unknown/);
    await assert.rejects(f.session.fill(prepared.id, true, true)); assert.deepEqual(f.shared, []);
  }
  const f = fixture(); const first = await review(f); const second = await f.session.prepare(first.pageId, [{ id: 'email-id', field: 'email' }]);
  await assert.rejects(f.session.fill(first.id, true, true)); await f.session.fill(second.id, true, true); assert.deepEqual(f.shared, [{ email: 'private@example.com' }]);
});
test('profile cancellation and close fence late contact reads without cross-profile approval', async () => {
  for (const close of [false, true]) {
    const f = fixture(); const scan = await f.begin(); const arrived = gate(); const hold = gate(); f.onRead(async () => { arrived.release(); await hold.promise; });
    const pending = f.session.prepare(scan.pageId, choice); await arrived.promise;
    if (close) await f.session.close(); else await f.session.cancel(); hold.release(); await assert.rejects(pending, /scope changed/);
    assert.deepEqual(f.shared, []); if (close) await assert.rejects(f.begin());
  }
});
test('session refuses overlapping commands, copies selections before awaits and fences cancellation during fill preparation', async () => {
  const f = fixture(); const scan = await f.begin(); const arrived = gate(); const hold = gate(); f.onRead(async () => { arrived.release(); await hold.promise; });
  const selected = structuredClone(choice); const pending = f.session.prepare(scan.pageId, selected); await arrived.promise; selected[0]!.id = 'email-id';
  await assert.rejects(f.begin(), /busy/); hold.release(); const prepared = await pending; assert.equal(prepared.fields[0]!.field, 'firstName');
  const reviewArrived = gate(); const reviewHold = gate(); f.onReview(async () => { reviewArrived.release(); await reviewHold.promise; });
  const filling = f.session.fill(prepared.id, true, true); await reviewArrived.promise; await f.session.cancel(); reviewHold.release(); await assert.rejects(filling, /scope changed/); assert.equal(f.fills, 0);
});
test('untrusted page review mismatch, result mismatch and failed writes consume consent with no automatic retry', async () => {
  for (const kind of ['review', 'result', 'failure']) {
    const f = fixture(); const prepared = await review(f);
    if (kind === 'review') { const original = f.page.review; f.page.review = async (...args) => ({ ...await original(...args), fields: [] }); }
    if (kind === 'result') f.page.fill = async () => ({ filled: 0, submitted: false, needsNewPageReview: true });
    if (kind === 'failure') f.page.fill = async () => { throw new Error('Synthetic partial write'); };
    await assert.rejects(f.session.fill(prepared.id, true, true)); await assert.rejects(f.session.fill(prepared.id, true, true));
  }
});
test('session rejects unconfirmed/unsafe scopes, ambiguous page candidates and stale revisions', async () => {
  for (const url of ['http://application.example.com/apply', 'https://user:password@application.example.com/apply', 'https://application.example.com']) {
    const f = fixture(); await assert.rejects(f.session.begin({ profileId: 'profile-1', contactRevision: 'revision-1', url, confirmed: true }));
  }
  const f = fixture(); await assert.rejects(f.session.begin({ profileId: 'profile-1', contactRevision: 'revision-1', url: 'https://application.example.com/apply', confirmed: false }));
  f.candidates.push({ ...f.candidates[0]! }); await assert.rejects(f.begin(), /Ambiguous/);
  const changed = fixture(); changed.setRevision('revision-2'); await assert.rejects(changed.begin(), /contacts changed/);
});
test('cleanup invalidation remains exclusive so a new begin cannot be revoked by a late old cleanup', async () => {
  const f = fixture(); const prepared = await review(f); const arrived = gate(); const hold = gate();
  f.onInvalidate(async () => { arrived.release(); await hold.promise; });
  const filling = f.session.fill(prepared.id, true, true); await arrived.promise; await assert.rejects(f.begin(), /busy/); hold.release(); await filling;
  f.onInvalidate(async () => {}); const next = await f.begin(); assert.equal(next.pageId, 'page-1');
});

test('late cancellation cleanup cannot invalidate a new scope after an old pending read settles', async () => {
  const f = fixture(); const scan = await f.begin(); const readArrived = gate(); const readHold = gate();
  f.onRead(async () => { readArrived.release(); await readHold.promise; });
  const preparing = f.session.prepare(scan.pageId, choice); await readArrived.promise;
  const cancelArrived = gate(); const cancelHold = gate(); f.onInvalidate(async () => { cancelArrived.release(); await cancelHold.promise; });
  const cancelling = f.session.cancel(); await cancelArrived.promise; readHold.release(); await assert.rejects(preparing, /scope changed/);
  await assert.rejects(f.begin(), /busy/); cancelHold.release(); await cancelling;
  f.onInvalidate(async () => {}); f.onRead(async () => {}); await f.begin();
});

test('cancellation after fill dispatch rejects late success and consumes consent without claiming dispatched writes were recalled', async () => {
  const f = fixture(); const prepared = await review(f); const dispatched = gate(); const finish = gate(); let writes = 0;
  f.page.fill = async () => { writes++; dispatched.release(); await finish.promise; return { filled: 1, submitted: false, needsNewPageReview: true }; };
  const pending = f.session.fill(prepared.id, true, true); await dispatched.promise; await f.session.cancel();
  finish.release(); await assert.rejects(pending, /scope changed/); assert.equal(writes, 1);
  await assert.rejects(f.session.fill(prepared.id, true, true)); assert.equal(writes, 1); await f.begin();
});