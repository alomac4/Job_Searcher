import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { createContactAutofillPage } from '../../packages/talent/src/autofill-page.js';

declare global { interface Window { contactAgent: ReturnType<typeof createContactAutofillPage>; fixtureEvents: string[] } }
const content = `<form action="/application" onsubmit="window.fixtureEvents.push('submit');return false">
<label>First name<input name="first" autocomplete="given-name"></label>
<label>Last name<input name="last" autocomplete="family-name"></label>
<label>Email address<input name="email" type="email" autocomplete="email"></label>
<label>Phone number<input name="phone" type="tel" autocomplete="tel"></label>
<label>Country<select name="country" autocomplete="country-name"><option value="">Choose</option><option value="US">United States</option><option value="CA">Canada</option></select></label>
<label>City<input name="city" autocomplete="address-level2"></label>
<label>State<input name="region" autocomplete="address-level1"></label>
<label>Postal code<input name="postal" autocomplete="postal-code"></label>
<label>Website<input name="website" type="url" autocomplete="url"></label>
<label>LinkedIn URL<input name="linkedin" type="url"></label>
<button type="submit">Submit application</button></form>`;
async function install(page: Page, html = content, url = 'https://application.example.com/first') {
  const requests: string[] = [];
  await page.route('**/*', async route => {
    if (route.request().isNavigationRequest() && route.request().url() === url && route.request().method() === 'GET') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    requests.push(`${route.request().method()} ${route.request().url()}`); await route.abort();
  });
  await page.goto(url);
  await page.addScriptTag({ content: `window.fixtureEvents = []; document.addEventListener('input', e => window.fixtureEvents.push('input:'+e.target.name)); document.addEventListener('change', e => window.fixtureEvents.push('change:'+e.target.name)); window.contactAgent = (${createContactAutofillPage.toString()})(document);` });
  return requests;
}

test('contact page agent fills only explicitly reviewed selections once, emits input/change and never submits or makes requests', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    const requests = await install(page); const scan = await page.evaluate(() => window.contactAgent.scan()); assert.equal(scan.candidates.length, 10);
    assert.equal(await page.locator('input[name=first]').inputValue(), '');
    const review = await page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(candidate => ['firstName', 'email', 'country'].includes(candidate.field)), { firstName: 'Reviewed Owner', email: 'reviewed@example.com', country: 'United States', city: 'Unselected private city' }), scan);
    assert.deepEqual(review.fields.map(field => field.field), ['firstName', 'email', 'country']);
    await assert.rejects(page.evaluate(id => window.contactAgent.fill(id, false), review.reviewId), /Explicit confirmation/);
    assert.equal(await page.locator('input[name=first]').inputValue(), '');
    const result = await page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId); assert.deepEqual(result, { filled: 3, submitted: false, needsNewPageReview: true });
    assert.equal(await page.locator('input[name=first]').inputValue(), 'Reviewed Owner'); assert.equal(await page.locator('select').inputValue(), 'US'); assert.equal(await page.locator('input[name=city]').inputValue(), '');
    assert.deepEqual(await page.evaluate(() => window.fixtureEvents), ['input:first', 'change:first', 'input:email', 'change:email', 'input:country', 'change:country']);
    await assert.rejects(page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId), /Explicit confirmation/); assert.deepEqual(requests, []);
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
  } finally { await browser.close(); }
});

test('contact scan rejects sensitive, hidden, readonly, prefilled, ambiguous, cross-origin and unsupported controls', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page, `<form action="/apply">
      <label>Email<input name="password" autocomplete="email"></label>
      <label>First name<input type="hidden" autocomplete="given-name"></label>
      <label hidden>Last name<input autocomplete="family-name"></label>
      <label>City<input readonly autocomplete="address-level2"></label>
      <label>State<input disabled autocomplete="address-level1"></label>
      <label>Postal code<input value="Existing value" autocomplete="postal-code"></label>
      <fieldset><legend>Emergency reference contact</legend><label>Phone<input autocomplete="tel"></label></fieldset>
      <label>Country<input autocomplete="country-name"></label><label>Country<input autocomplete="country-name"></label>
      <label>LinkedIn<input type="checkbox"></label>
      <label>Email<input autocomplete="given-name"></label>
      <label>Website<input autocomplete="url" list="sites"></label><datalist id="sites"><option value="https://x.example.com"></datalist>
      <input aria-label="Signature" autocomplete="given-name"><input aria-label="Work authorization" autocomplete="given-name">
      <label>Email<input autocomplete="username email"></label>
    </form><form action="https://foreign.example.com/submit"><label>First name<input autocomplete="given-name"></label></form>
    <label>Last name<input autocomplete="family-name"></label>`);
    const scan = await page.evaluate(() => window.contactAgent.scan()); assert.deepEqual(scan.candidates, []); assert.ok(scan.unsupported >= 15);
  } finally { await browser.close(); }
});

test('field mutation, replacement, navigation and disposal invalidate per-page consent before writes', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page);
    for (const mutation of ['label', 'replace', 'value', 'hide', 'action', 'history', 'dispose']) {
      await page.evaluate(() => window.contactAgent.dispose()); await page.setContent(content);
      // Reinstall directly from compiled source; no host data or owner token is exposed.
      await page.addScriptTag({ content: `window.contactAgent = (${createContactAutofillPage.toString()})(document);` });
      const scan = await page.evaluate(() => window.contactAgent.scan());
      const review = await page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'), { firstName: 'Never written' }), scan);
      await page.evaluate(mutation => {
        const input = document.querySelector<HTMLInputElement>('input[name=first]')!;
        if (mutation === 'label') input.setAttribute('aria-label', 'Signature');
        if (mutation === 'replace') input.replaceWith(input.cloneNode(true));
        if (mutation === 'value') input.value = 'User typed';
        if (mutation === 'hide') input.style.display = 'none';
        if (mutation === 'action') input.form!.action = 'https://foreign.example.com/submit';
        if (mutation === 'history') history.pushState({}, '', '/different-page');
        if (mutation === 'dispose') window.contactAgent.dispose();
      }, mutation);
      await assert.rejects(page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId));
      assert.notEqual(await page.locator('input[name=first]').inputValue(), 'Never written');
      await page.evaluate(() => history.replaceState({}, '', '/first'));
    }
  } finally { await browser.close(); }
});

test('dynamic next page requires a new review and modified review return values cannot alter the approved data', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page);
    const result = await page.evaluate(() => {
      const scan = window.contactAgent.scan(); const review = window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'), { firstName: 'Original reviewed value' });
      review.fields[0]!.value = 'Tampered return value'; return window.contactAgent.fill(review.reviewId, true);
    }); assert.equal(result.filled, 1); assert.equal(await page.locator('input[name=first]').inputValue(), 'Original reviewed value');
    const oldScan = await page.evaluate(() => window.contactAgent.scan());
    await page.locator('form').evaluate(form => { form.innerHTML = '<label>Email<input name="nextEmail" autocomplete="email" type="email"></label><button>Submit</button>'; });
    await assert.rejects(page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'email'), { email: 'never@example.com' }), oldScan));
    const nextScan = await page.evaluate(() => window.contactAgent.scan()); assert.equal(nextScan.candidates.length, 1);
    const review = await page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates, { email: 'next@example.com' }), nextScan);
    assert.equal(await page.locator('input[name=nextEmail]').inputValue(), ''); await page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId);
    assert.equal(await page.locator('input[name=nextEmail]').inputValue(), 'next@example.com');
  } finally { await browser.close(); }
});

test('page agent stops after a hostile input listener changes later fields, without claiming atomic filling', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page); const scan = await page.evaluate(() => window.contactAgent.scan());
    const review = await page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => ['firstName', 'email'].includes(field.field)), { firstName: 'May already be observable', email: 'must-not-fill@example.com' }), scan);
    await page.evaluate(() => document.querySelector('input[name=first]')!.addEventListener('input', () => { document.querySelector('input[name=email]')!.setAttribute('type', 'password'); }, { once: true }));
    await assert.rejects(page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId), /after 1 contact field/);
    assert.equal(await page.locator('input[name=first]').inputValue(), 'May already be observable'); assert.equal(await page.locator('input[name=email]').inputValue(), '');
    assert.equal((await page.evaluate(() => window.fixtureEvents)).includes('submit'), false);
  } finally { await browser.close(); }
});

test('page agent does not report success when a reactive form rejects a contact value', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page); const scan = await page.evaluate(() => window.contactAgent.scan());
    const review = await page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'), { firstName: 'Rejected synthetic value' }), scan);
    await page.locator('input[name=first]').evaluate(node => node.addEventListener('change', () => { (node as HTMLInputElement).value = ''; }));
    await assert.rejects(page.evaluate(id => window.contactAgent.fill(id, true), review.reviewId), /after 1 contact field/);
    assert.equal(await page.locator('input[name=first]').inputValue(), '');
  } finally { await browser.close(); }
});

test('unsupported options, unknown fields, oversized scans, HTTP and child frames fail closed', async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await install(page); const scan = await page.evaluate(() => window.contactAgent.scan());
    await assert.rejects(page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'country'), { country: 'Unlisted country' }), scan), /unique supported/);
    await assert.rejects(page.evaluate(scan => window.contactAgent.review(scan.pageId, [{ id: 'invented', field: 'firstName' }], { firstName: 'Nope' }), scan), /Unknown/);
    await page.locator('input[name=first]').evaluate(node => node.setAttribute('maxlength', '2'));
    const limited = await page.evaluate(() => window.contactAgent.scan()); await assert.rejects(page.evaluate(scan => window.contactAgent.review(scan.pageId, scan.candidates.filter(field => field.field === 'firstName'), { firstName: 'Too long' }), limited), /page field limit/);
    await page.setContent('<form>' + '<input autocomplete="email">'.repeat(201) + '</form>'); await assert.rejects(page.evaluate(() => window.contactAgent.scan()), /scan limit/);
    await page.setContent('<iframe srcdoc="<form><input autocomplete=email></form>"></iframe>'); const frame = page.frames().find(frame => frame !== page.mainFrame())!;
    await assert.rejects(frame.evaluate(`(${createContactAutofillPage.toString()})(document)`), /top-level document/);
    await page.route('http://application.example.com/**', route => route.fulfill({ body: content, contentType: 'text/html' })); await page.goto('http://application.example.com/first');
    await page.addScriptTag({ content: `window.contactAgent = (${createContactAutofillPage.toString()})(document);` }); await assert.rejects(page.evaluate(() => window.contactAgent.scan()), /HTTPS/);
  } finally { await browser.close(); }
});