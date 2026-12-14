import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { createContactAutofillPage } from '../../packages/talent/src/autofill-page.js';
import { ContactAutofillSession, type AutofillPagePort } from '../../packages/talent/src/autofill-session.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';

const url = 'https://applications.example.com/apply';
const html = '<form action="/apply"><label>First name<input name="firstName" autocomplete="given-name"></label><label>Email<input name="email" type="email" autocomplete="email"></label><label>City<input name="city" autocomplete="address-level2"></label><button type="submit">Submit</button></form>';
async function fixture(page: Page) {
  const requests: string[] = []; const exposed: unknown[] = [];
  await page.route('**/*', async route => {
    if (route.request().method() === 'GET' && route.request().url() === url && route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: html });
    requests.push(`${route.request().method()} ${route.request().url()}`); return route.abort();
  });
  await page.goto(url); await page.addScriptTag({ content: `window.contactAgent = (${createContactAutofillPage.toString()})(document); window.submitted = 0; document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.submitted++; });` });
  // Synthetic host adapter only. A product adapter must use an isolated world
  // and trusted out-of-page UI; this fixture deliberately has no privileged IPC.
  const port: AutofillPagePort = {
    scan: () => page.evaluate(() => window.contactAgent.scan()),
    state: () => page.evaluate(() => window.contactAgent.state()),
    review: (pageId, selections, values) => { exposed.push(structuredClone(values)); return page.evaluate(input => window.contactAgent.review(input.pageId, input.selections, input.values), { pageId, selections, values }); },
    fill: (reviewId, confirmed) => page.evaluate(input => window.contactAgent.fill(input.reviewId, input.confirmed), { reviewId, confirmed }),
    invalidate: () => page.evaluate(() => window.contactAgent.invalidate())
  };
  return { port, requests, exposed };
}

test('trusted session contract connects encrypted saved contacts to reviewed synthetic DOM without exposing unselected values or owner token', async () => {
  const store = await testStore(); const browser = await chromium.launch(); const page = await browser.newPage(); const profiles = new ApplicationProfiles(store, TOKEN);
  try {
    const p = await store.createProfile(profileInput(), NOW);
    const saved = await profiles.save(p._id, { firstName: 'Reviewed synthetic owner', email: 'private@example.com', city: 'Never selected private city' }, true, null, NOW);
    const { port, requests, exposed } = await fixture(page); const session = new ContactAutofillSession(profiles, port);
    const scan = await session.begin({ profileId: p._id, contactRevision: saved.revision, url, confirmed: true });
    const prepared = await session.prepare(scan.pageId, scan.candidates.filter(candidate => candidate.field === 'firstName'));
    assert.deepEqual(exposed, []); assert.equal(await page.locator('[name=firstName]').inputValue(), '');
    assert.deepEqual(await session.fill(prepared.id, true, true), { filled: 1, submitted: false, needsNewPageReview: true });
    assert.deepEqual(exposed, [{ firstName: 'Reviewed synthetic owner' }]); assert.equal(await page.locator('[name=firstName]').inputValue(), 'Reviewed synthetic owner');
    assert.equal(await page.locator('[name=email]').inputValue(), ''); assert.equal(await page.locator('[name=city]').inputValue(), '');
    const pageState = await page.evaluate(() => ({ html: document.documentElement.outerHTML, local: localStorage.length, session: sessionStorage.length, submitted: (window as unknown as { submitted: number }).submitted }));
    assert.equal(JSON.stringify(pageState).includes(TOKEN), false); assert.equal(JSON.stringify(pageState).includes('Never selected private city'), false);
    assert.equal(pageState.local, 0); assert.equal(pageState.session, 0); assert.equal(pageState.submitted, 0); assert.deepEqual(requests, []);
    await assert.rejects(session.fill(prepared.id, true, true)); await session.close(); assert.deepEqual((await profiles.read(p._id)).fields, saved.fields);
  } finally { await browser.close(); await store.close(); }
});

test('saved-contact edit/deletion and unrelated page mutation revoke host review before any values reach synthetic page', async () => {
  const store = await testStore(); const browser = await chromium.launch(); const profiles = new ApplicationProfiles(store, TOKEN);
  try {
    for (const mutation of ['edit', 'delete', 'page']) {
      const p = await store.createProfile(profileInput(), NOW); const saved = await profiles.save(p._id, { firstName: 'Must remain private' }, true, null, NOW);
      const page = await browser.newPage(); const { port, exposed } = await fixture(page); const session = new ContactAutofillSession(profiles, port);
      const scan = await session.begin({ profileId: p._id, contactRevision: saved.revision, url, confirmed: true }); const prepared = await session.prepare(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'));
      if (mutation === 'edit') await profiles.save(p._id, { firstName: 'New reviewed revision' }, true, saved.revision, NOW);
      if (mutation === 'delete') await profiles.delete(p._id, saved.revision);
      if (mutation === 'page') await page.evaluate(() => { const note = document.createElement('p'); note.textContent = 'Page changed'; document.body.append(note); });
      await assert.rejects(session.fill(prepared.id, true, true)); assert.deepEqual(exposed, []); assert.equal(await page.locator('[name=firstName]').inputValue(), '');
      await session.close(); await page.close();
    }
  } finally { await browser.close(); await store.close(); }
});

test('switching the selected contact profile invalidates the old review and requires a new explicit page scope', async () => {
  const store = await testStore(); const browser = await chromium.launch(); const page = await browser.newPage(); const profiles = new ApplicationProfiles(store, TOKEN);
  try {
    const first = await store.createProfile(profileInput(), NOW); const second = await store.createProfile(profileInput(), NOW);
    const a = await profiles.save(first._id, { firstName: 'First private owner' }, true, null, NOW); const b = await profiles.save(second._id, { firstName: 'Second reviewed owner' }, true, null, NOW);
    const { port, exposed } = await fixture(page); const session = new ContactAutofillSession(profiles, port);
    const scan = await session.begin({ profileId: first._id, contactRevision: a.revision, url, confirmed: true }); const old = await session.prepare(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'));
    await session.cancel(); const next = await session.begin({ profileId: second._id, contactRevision: b.revision, url, confirmed: true });
    await assert.rejects(session.fill(old.id, true, true)); assert.deepEqual(exposed, []);
    const reviewed = await session.prepare(next.pageId, next.candidates.filter(field => field.field === 'firstName')); await session.fill(reviewed.id, true, true);
    assert.deepEqual(exposed, [{ firstName: 'Second reviewed owner' }]); assert.equal(await page.locator('[name=firstName]').inputValue(), 'Second reviewed owner'); await session.close();
  } finally { await browser.close(); await store.close(); }
});