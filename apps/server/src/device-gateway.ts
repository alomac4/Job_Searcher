import Fastify, { type FastifyError } from 'fastify';
import { TLSSocket } from 'node:tls';
import { ConflictError, InputError, MissingError } from '../../../packages/domain/src/index.js';
import { deviceOrigin, deviceTlsIdentity } from '../../../packages/domain/src/device-transport.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { DEVICE_EXPANDED_SCOPE, DevicePairings } from '../../../packages/storage/src/device-pairings.js';
import { DeviceReports } from '../../../packages/storage/src/device-reports.js';

const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const empty = object([], {});
const id = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[a-zA-Z0-9_-]+$' };
const secret = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
/** Separate TLS-only, native-client-only read API. No owner-token handler, static
 * dashboard, CORS, proxy, contacts/resumes, controls or arbitrary fetch route. */
export async function buildDeviceGateway(store: Store, ownerToken: string, config: { origin: string; cert: Buffer; key: Buffer }, clock = () => Date.now()) {
  const origin = deviceOrigin(config.origin); deviceTlsIdentity(config.cert, config.key, config.origin, clock());
  const app = Fastify({ logger: false, https: { cert: config.cert, key: config.key, minVersion: 'TLSv1.3' }, trustProxy: false, bodyLimit: 4096, requestTimeout: 10000,
    connectionTimeout: 10000, keepAliveTimeout: 5000, maxRequestsPerSocket: 50, exposeHeadRoutes: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } } });
  const devices = new DevicePairings(store, ownerToken, clock);
  let bucketAt = clock(); let attempts = 0; let inflight = 0;
  // Bounded process-local, gateway-wide request budget; no spoofable forwarded
  // address keys, unbounded map or promise of distributed DoS protection.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'").header('X-Frame-Options', 'DENY');
    if (!(req.raw.socket instanceof TLSSocket) || !req.raw.socket.encrypted) return reply.code(403).send({ error: 'Direct TLS connection required.' });
    if (req.headers.host !== origin.host || req.headers.origin !== undefined || req.headers.cookie !== undefined || req.headers['sec-fetch-site'] !== undefined
      || Object.keys(req.headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'))) return reply.code(403).send({ error: 'Exact device host and native client required.' });
    const now = clock(); if (now - bucketAt >= 60000 || now < bucketAt) { bucketAt = now; attempts = 0; }
    if (++attempts > 120 || inflight >= 10) return reply.code(429).send({ error: 'Device gateway budget exceeded. Retry manually later.' });
  });
  // Decrement only requests admitted by preHandler; avoid unauthenticated
  // rejections consuming someone else's active-request slot.
  const admitted = new WeakSet<object>();
  app.addHook('preHandler', async (req, reply) => { if (inflight >= 10) return reply.code(429).send({ error: 'Device gateway busy.' }); inflight++; admitted.add(req); });
  app.addHook('onResponse', async req => { if (admitted.has(req)) { admitted.delete(req); inflight--; } });
  app.setErrorHandler((error, _req, reply) => {
    const known = error as FastifyError;
    const status = known.validation || error instanceof InputError ? 400 : error instanceof ConflictError ? 409 : error instanceof MissingError ? 404 : known.statusCode === 413 ? 413 : 500;
    reply.code(status).send({ error: status === 500 ? 'Device service unavailable.' : known.validation ? 'Invalid device request.' : status === 413 ? 'Device request too large.' : known.message });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Device route not available.' }));
  async function authenticate(authorization: string | undefined) {
    const match = /^Device ([a-zA-Z0-9_-]{1,100})\.([A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
    if (!match) return null;
    try { return await devices.authenticate(match[1]!, match[2]!); } catch { return null; }
  }
  app.post<{ Body: { id: string; invitation: string; secret: string } }>('/device/v1/enroll', { schema: { querystring: empty, body: object(['id', 'invitation', 'secret'], { id, invitation: secret, secret }) } }, async req => {
    if (req.headers.authorization !== undefined) throw new InputError('Enrollment uses an invitation, never an owner token.');
    return devices.enroll(req.body.id, req.body.invitation, req.body.secret);
  });
  app.get('/device/v1/session', { schema: { querystring: empty } }, async (req, reply) => {
    const device = await authenticate(req.headers.authorization); if (!device) return reply.code(401).send({ error: 'Device authentication refused.' });
    return device;
  });
  const reports = new DeviceReports(store);
  for (const [prefix, family] of [['reports', 'legacy'], ['inventory-reports', 'inventory']] as const) {
    app.get<{ Querystring: { before?: string } }>(`/device/v1/${prefix}`, { schema: { querystring: object([], { before: id }) } }, async (req, reply) => {
      const device = await authenticate(req.headers.authorization); if (!device) return reply.code(401).send({ error: 'Device authentication refused.' });
      if (family === 'inventory' && device.scope !== DEVICE_EXPANDED_SCOPE) return reply.code(403).send({ error: 'Fresh owner-approved expanded report invitation required.' });
      const result = await reports.summaries(device.profileId, family, req.query.before, device.scope);
      if (!await authenticate(req.headers.authorization)) return reply.code(401).send({ error: 'Device authentication refused.' });
      return result;
    });
    app.get<{ Params: { id: string }; Querystring: { after?: string } }>(`/device/v1/${prefix}/:id`, { schema: { params: object(['id'], { id }), querystring: object([], { after: id }) } }, async (req, reply) => {
      const device = await authenticate(req.headers.authorization); if (!device) return reply.code(401).send({ error: 'Device authentication refused.' });
      if (family === 'inventory' && device.scope !== DEVICE_EXPANDED_SCOPE) return reply.code(403).send({ error: 'Fresh owner-approved expanded report invitation required.' });
      const result = await reports.detail(device.profileId, req.params.id, family, req.query.after);
      if (!await authenticate(req.headers.authorization)) return reply.code(401).send({ error: 'Device authentication refused.' }); return result;
    });
  }
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/device/v1/reports/:id/discoveries', { schema: { params: object(['id'], { id }), querystring: object([], { after: id }) } }, async (req, reply) => {
    const device = await authenticate(req.headers.authorization); if (!device) return reply.code(401).send({ error: 'Device authentication refused.' });
    if (device.scope !== DEVICE_EXPANDED_SCOPE) return reply.code(403).send({ error: 'Fresh owner-approved expanded report invitation required.' });
    const result = await reports.detail(device.profileId, req.params.id, 'discoveries', req.query.after);
    if (!await authenticate(req.headers.authorization)) return reply.code(401).send({ error: 'Device authentication refused.' }); return result;
  });
  await app.ready(); return app;
}