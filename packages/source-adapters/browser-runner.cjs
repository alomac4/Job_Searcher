// Runs only inside a --network none, no-secret, no-host-filesystem Docker container.
const readline = require('node:readline');
const { chromium } = require('/opt/playwright-core');
const lines = readline.createInterface({ input: process.stdin });
let start; const initial = new Promise(resolve => { start = resolve; });
const pending = new Map(); let next = 0;
lines.on('line', line => { const message = JSON.parse(line); if (message.type === 'start') start(message); else { const reply = pending.get(message.id); if (reply) { pending.delete(message.id); reply(message); } } });
// If the broker/worker is killed, close Chromium/container instead of leaving an orphan.
lines.on('close', () => process.exit(1));
const emit = message => process.stdout.write(`${JSON.stringify(message)}\n`);
(async () => {
  const input = await initial;
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, permissions: [], ignoreHTTPSErrors: false });
    let interacting = false, blockedTraversalRequest = false;
    await context.routeWebSocket(/.*/, socket => socket.close());
    await context.route('**/*', async route => {
      const request = route.request();
      if (request.method() !== 'GET' || !['document', 'script', 'xhr', 'fetch'].includes(request.resourceType())) {
        if (interacting && ['xhr', 'fetch'].includes(request.resourceType())) blockedTraversalRequest = true;
        return route.abort();
      }
      const id = ++next;
      const response = await new Promise(resolve => { pending.set(id, resolve); emit({ type: 'request', id, url: request.url() }); });
      if (!response.ok) { if (interacting && ['xhr', 'fetch'].includes(request.resourceType())) blockedTraversalRequest = true; return route.abort(); }
      // Never relay upstream cookies/headers. DNS/TLS are owned by the broker, not the browser.
      await route.fulfill({ status: 200, contentType: response.contentType, body: Buffer.from(response.body, 'base64') });
    });
    const page = await context.newPage();
    page.on('popup', popup => { void popup.close(); });
    await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    // Bounded wait for client-inserted structured data; do not click applications/challenges.
    await page.waitForFunction(() => document.querySelector('script[type="application/ld+json"], a[href*="/jobs/"]'), undefined, { timeout: 5000 }).catch(() => {});
    let traversal = {};
    if (input.inventory) {
      interacting = true;
      const start = input.inventory.steps, limit = input.inventory.maxSteps;
      if (!Number.isInteger(start) || start < 0 || start > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 5) throw new Error('Invalid traversal budget');
      const snapshots = []; const observed = new Set(); let steps = 0, stable = 0, more = false;
      const capture = async () => {
        const fragment = await page.evaluate(() => ({ html: [...document.querySelectorAll('a[href],script[type="application/ld+json"],[data-info]')].map(node => node.outerHTML).join('\n'),
          signature: [...document.querySelectorAll('a[href], [data-info],script[type="application/ld+json"]')].map(node => node.getAttribute('href') || node.getAttribute('data-info') || node.textContent).join('|') }));
        if (!observed.has(fragment.signature)) { snapshots.push(fragment.html); observed.add(fragment.signature); }
        if (Buffer.byteLength(snapshots.join('\n')) > 1000000) throw new Error('Traversal snapshot limit');
        return fragment.signature;
      };
      let signature = await capture();
      for (; steps < start + limit; steps++) {
        // Only vacancy pagination controls, never arbitrary buttons/forms. All
        // resulting requests still pass the no-network container GET broker.
        const buttons = page.getByRole('button', { name: /^(?:load more(?: jobs| positions| vacancies| results)?|show more(?: jobs| positions| vacancies| results)?|next(?: page| jobs| results)?)(?:\s*[»›>])?$/i }).filter({ visible: true });
        const button = buttons.first();
        if (await button.count() && await button.isEnabled()) {
          if (await button.getAttribute('type') === 'submit' || await button.evaluate(node => !!node.closest('form'))) throw new Error('Form pagination unsupported; read-only API adapter needed');
          await button.click({ timeout: 1500 });
          stable = 0;
        } else {
          await page.evaluate(() => window.scrollBy(0, Math.max(400, innerHeight * 0.8)));
        }
        await page.waitForTimeout(250);
        const next = await capture();
        stable = next === signature ? stable + 1 : 0; signature = next;
        if (stable >= 3) { steps++; break; }
      }
      more = stable < 3 && steps >= start + limit;
      traversal = { steps, more, unsupportedTraversal: blockedTraversalRequest, ...(stable >= 3 ? { traversalWarning: 'dynamic-stability-is-not-employer-inventory-proof' } : {}) };
      await page.evaluate(html => { const fragment = document.createElement('div'); fragment.hidden = true; fragment.id = 'job-monitor-traversal-evidence'; fragment.innerHTML = html; document.body.append(fragment); }, snapshots.join('\n'));
    } else if (new URL(input.url).origin === 'https://www.lifeatspotify.com' && new URL(input.url).pathname === '/jobs') {
      // Exact observed read-only pagination control, never generic/apply buttons.
      for (let i = 0; i < 40; i++) {
        const button = page.getByRole('button', { name: 'Load more jobs', exact: true }).filter({ visible: true }).first();
        if (!await button.count() || !await button.isVisible()) break;
        await button.click({ timeout: 1000 });
      }
    }
    const body = await page.content();
    if (Buffer.byteLength(body) > 2000000) throw new Error('Rendered size limit');
    emit({ type: 'result', body, url: page.url(), ...traversal });
  } finally { await browser.close(); }
})().then(() => process.exit(0), error => { process.stderr.write(String(error)); emit({ type: 'error' }); process.exit(1); });