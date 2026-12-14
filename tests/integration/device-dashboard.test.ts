import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { DevicePairings, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
test('dashboard requires read-only consent and full device fingerprint, revokes access and discards invitation on disconnect', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const devices = new DevicePairings(store, TOKEN);
  const app = await buildApp(store, TOKEN); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const external: string[] = []; const errors: string[] = []; const writes: string[] = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('pageerror', error => errors.push(error.message)); page.on('request', req => { if (req.method() !== 'GET') writes.push(req.url()); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(p._id);
    await page.getByRole('button', { name: 'Devices', exact: true }).click(); const panel = page.getByRole('region', { name: 'Read-only device pairing', exact: true });
    const name = panel.getByLabel('Device invitation name', { exact: true }); await name.fill('Synthetic phone'); const create = panel.getByRole('button', { name: 'Create read-only device invitation', exact: true }); assert.equal(await create.isDisabled(), true);
    const consent = panel.getByLabel('I want a five-minute invitation for read-only access to this profile’s reports', { exact: true }); await consent.check(); await name.fill('Synthetic renamed phone'); assert.equal(await consent.isChecked(), false); await consent.check();
    await panel.getByLabel('Also include public-inventory reports', { exact: false }).check();assert.equal(await consent.isChecked(),false);await consent.check();
    const created = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/profiles/${p._id}/devices`)); await create.click(); const invitation = await (await created).json();
    await panel.getByRole('region', { name: 'One-time device invitation', exact: true }).waitFor(); assert.equal(writes.length, 1);assert.equal(invitation.device.scope,'profile-all-reports-read-v2');
    const secret = deviceSecret(); const enrolled = await devices.enroll(invitation.device.id, invitation.invitation, secret); await panel.getByRole('button', { name: 'Refresh paired devices', exact: true }).click();
    const approve = panel.getByRole('button', { name: 'Approve Synthetic renamed phone', exact: true }); await approve.waitFor(); assert.equal(await approve.isDisabled(), true);
    const fp = panel.getByLabel('Full fingerprint from requesting device', { exact: true }); await fp.fill(enrolled.fingerprint);
    const checked = panel.getByLabel('I compared the entire fingerprint with my device over a trusted separate channel', { exact: true }); await checked.check(); await fp.fill('0'.repeat(64)); assert.equal(await checked.isChecked(), false); assert.equal(await approve.isDisabled(), true);
    await fp.fill(enrolled.fingerprint); await checked.check(); await approve.click(); await panel.getByText('Read-only device approved. No owner credential was shared.', { exact: true }).waitFor(); assert.equal((await devices.authenticate(enrolled.id, secret)).profileId, p._id);
    await panel.getByRole('button', { name: 'Revoke Synthetic renamed phone', exact: true }).click(); await panel.getByText('Device invitation/access revoked.', { exact: false }).waitFor(); await assert.rejects(devices.authenticate(enrolled.id, secret));
    assert.equal(await panel.getByRole('region', { name: 'One-time device invitation', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await panel.count(), 0); assert.equal((await page.locator('body').innerText()).includes(enrolled.fingerprint), false);
    assert.deepEqual(external, []); assert.deepEqual(errors, []); assert.equal(await store.runs.countDocuments(), 0); assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('late one-time invitation disclosure cannot cross profile switch or pagehide even after returning visible', { timeout: 60000 }, async () => {
  const store = await testStore(); const first = await store.createProfile({ ...profileInput(), name: 'First pairing' }, NOW); const second = await store.createProfile({ ...profileInput(), name: 'Second pairing' }, NOW);
  const app = await buildApp(store, TOKEN); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release = () => {}; let arrived = () => {}; let finish = () => {}; let gate = Promise.resolve(); let wait = Promise.resolve(); let done = Promise.resolve(); let invitationSecret = '';
  const reset = () => { gate = new Promise<void>(resolve => { release = resolve; }); wait = new Promise<void>(resolve => { arrived = resolve; }); done = new Promise<void>(resolve => { finish = resolve; }); };
  await page.route(`**/api/v1/profiles/${first._id}/devices`, async route => {
    if (route.request().method() !== 'POST') return route.continue(); const result = await route.fetch(); invitationSecret = (await result.json()).invitation; arrived(); await gate; try { await route.fulfill({ response: result }); } finally { finish(); }
  });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(first._id); await page.getByRole('button', { name: 'Devices', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Read-only device pairing', exact: true });
    const create = async () => { reset(); await panel.getByLabel('Device invitation name', { exact: true }).fill('Delayed invitation'); await panel.getByLabel('I want a five-minute invitation for read-only access to this profile’s reports', { exact: true }).check(); await panel.getByRole('button', { name: 'Create read-only device invitation', exact: true }).click(); await wait; };
    await create(); await page.getByLabel('Search profile', { exact: true }).selectOption(second._id); await panel.getByLabel('Device invitation name', { exact: true }).waitFor(); release(); await done; assert.equal((await page.locator('body').innerText()).includes(invitationSecret), false);
    await page.getByLabel('Search profile', { exact: true }).selectOption(first._id); await create(); await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done;
    await page.waitForFunction(() => !(document.querySelector('[aria-label="Read-only device pairing"] button[type="submit"]') as HTMLButtonElement)?.disabled);
    assert.equal((await page.locator('body').innerText()).includes(invitationSecret), false); assert.equal(await panel.getByRole('region', { name: 'One-time device invitation', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await panel.count(), 0);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});