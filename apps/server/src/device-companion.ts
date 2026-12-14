import Fastify, { type FastifyError } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { DeviceClient } from '../../../packages/storage/src/device-client.js';
import { validateDeviceCredential, type DeviceCredential } from '../../../packages/storage/src/device-vault.js';
import { companionCss, companionHtml, companionJs } from './device-companion-ui.js';
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, required, properties });
const id = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[a-zA-Z0-9_-]+$' };
export async function buildDeviceCompanion(credential: DeviceCredential, localToken: string) {
  validateDeviceCredential(credential); if (!/^[A-Za-z0-9_-]{43}$/.test(localToken)) throw new Error('Generate an ephemeral reader token.');
  const client = new DeviceClient(credential); let locked = false; let generation = 0; let inflight = 0; let bucket = Date.now(); let attempts = 0;
  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: 1024, requestTimeout: 10000, connectionTimeout: 10000, keepAliveTimeout: 5000, exposeHeadRoutes: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } } });
  const assets = new Map([['/', { body: companionHtml, type: 'text/html; charset=utf-8' }], ['/reader.js', { body: companionJs, type: 'text/javascript; charset=utf-8' }], ['/reader.css', { body: companionCss, type: 'text/css; charset=utf-8' }]]);
  const admitted = new WeakSet<object>();
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${req.raw.socket.localPort}` || req.raw.socket.localAddress !== '127.0.0.1' || req.raw.socket.remoteAddress !== '127.0.0.1' || req.headers.origin !== undefined && req.headers.origin !== `http://${host}`
      || req.headers.cookie !== undefined || ['cross-site','same-site'].includes(req.headers['sec-fetch-site'] as string) || Object.keys(req.headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'))) return reply.code(403).send({ error: 'Direct loopback same-origin reader required.' });
    if (req.method === 'GET' && assets.has(req.url)) return;
    if (Date.now() - bucket >= 60000) { bucket = Date.now(); attempts = 0; }
    if (++attempts > 120) return reply.code(429).send({ error: 'Local reader budget exceeded.' });
    const expected = Buffer.from(`Reader ${localToken}`); const supplied = Buffer.from(req.headers.authorization ?? '');
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return reply.code(401).send({ error: 'Local reader authentication required.' });
    if (locked) return reply.code(423).send({ error: 'Reader locked; restart explicitly.' });
  });
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/reader/v1/') || req.url === '/reader/v1/lock') return;
    if (inflight >= 4) return reply.code(429).send({ error: 'Reader busy.' }); inflight++; admitted.add(req);
  });
  app.addHook('onResponse', async req => { if (admitted.delete(req)) inflight--; });
  app.addHook('onClose', async () => { locked = true; generation++; client.close(); });
  app.setErrorHandler((error, _req, reply) => reply.code((error as FastifyError).validation ? 400 : 502).send({ error: (error as FastifyError).validation ? 'Invalid reader request.' : 'Pinned device read refused. Review approval, revocation, TLS trust or network; no automatic retry.' }));
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Reader route unavailable.' }));
  for (const [url, asset] of assets) app.get(url, (_req, reply) => reply.type(asset.type).send(asset.body));
  async function fenced(read: () => Promise<unknown>) { const used = generation; const result = await read(); if (locked || used !== generation) throw new Error('Reader locked.'); return result; }
  app.get('/reader/v1/session', { schema: { querystring: object({}) } }, () => fenced(() => client.session(credential.id, credential.secret)));
  app.post('/reader/v1/lock', { schema: { querystring: object({}) } }, () => { locked = true; generation++; client.close(); return { locked: true }; });
  for (const [prefix, family] of [['reports', 'legacy'], ['inventory-reports', 'inventory']] as const) {
    app.get<{ Querystring: { before?: string } }>(`/reader/v1/${prefix}`, { schema: { querystring: object({ before: id }) } }, req => fenced(() => family === 'legacy'
      ? client.reports(credential.id, credential.secret, req.query.before) : client.inventoryReports(credential.id, credential.secret, req.query.before)));
    app.get<{ Params: { id: string }; Querystring: { after?: string } }>(`/reader/v1/${prefix}/:id`, { schema: { params: object({ id }, ['id']), querystring: object({ after: id }) } }, req => fenced(() => family === 'legacy'
      ? client.report(credential.id, credential.secret, req.params.id, req.query.after) : client.inventoryReport(credential.id, credential.secret, req.params.id, req.query.after)));
  }
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/reader/v1/reports/:id/discoveries', { schema: { params: object({ id }, ['id']), querystring: object({ after: id }) } }, req => fenced(() => client.discoveries(credential.id, credential.secret, req.params.id, req.query.after)));
  await app.ready(); return app;
}