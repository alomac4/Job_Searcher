import Fastify, { type FastifyError } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ConflictError, InputError, MissingError, scheduleWarnings, type Fixture, type ProfileInput, type Schedule } from '../../../packages/domain/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { fixtureSchema, idParams, profileSchema, runSchema, scheduleSchema } from './schemas.js';
import { developmentRoutes } from './development.js';
import { employerPilotRoutes } from './employer-pilot.js';
import { inventoryRoutes } from './inventory.js';
import { applicationRoutes } from './applications.js';
import { deviceRoutes } from './devices.js';
import { reportDetailQuery, reportHistoryQuery, reportOperationsRoutes } from './report-operations.js';
import { OwnerReports } from '../../../packages/storage/src/owner-reports.js';
import { exportObservedJobs, observedJobs } from '../../../packages/storage/src/observed-jobs.js';
import { jobTitleQuerySchema } from '../../../packages/storage/src/job-query.js';

export async function buildApp(store: Store, token: string, clock = () => new Date().toISOString()) {
  if (token.length < 32) throw new Error('Owner token must contain at least 32 characters');
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } } });
  // Only build-owned files, never arbitrary filesystem paths or credential files.
  const webRoot = path.resolve('dist/web'); const assets = new Map<string, { body: Buffer; mime: string }>();
  try {
    const index = await readFile(path.join(webRoot, 'index.html'));
    assets.set('/', { body: index, mime: 'text/html; charset=utf-8' });
    for (const name of [...index.toString().matchAll(/(?:src|href)="\/assets\/([a-zA-Z0-9_.-]+\.(?:js|css))"/g)].map(match => match[1]!)) {
      if (/^[a-zA-Z0-9_.-]+\.(?:js|css)$/.test(name)) assets.set(`/assets/${name}`, { body: await readFile(path.join(webRoot, 'assets', name)), mime: name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8' });
    }
  } catch { /* API remains usable before first web build; no fallback filesystem access. */ }
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const host = request.headers.host ?? '';
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(host)) return reply.code(403).send({ error: 'Loopback Host required' });
    if ((request.headers.origin && request.headers.origin !== `http://${host}`) || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'] as string)) return reply.code(403).send({ error: 'Same-origin clients only' });
    if (request.method === 'GET' && assets.has(request.url)) return;
    const supplied = request.headers.authorization;
    const expected = `Bearer ${token}`;
    if (!supplied || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return reply.code(401).send({ error: 'Authentication required' });
  });
  for (const [url, asset] of assets) app.get(url, (_request, reply) => reply.type(asset.mime).send(asset.body));
  app.setErrorHandler((error, _request, reply) => {
    const known = error as FastifyError;
    const code = known.validation || error instanceof InputError ? 400 : error instanceof ConflictError ? 409 : error instanceof MissingError ? 404 : known.statusCode === 413 ? 413 : known.statusCode === 400 ? 400 : 500;
    reply.code(code).send({ error: code === 500 ? 'Internal failure; check database readiness' : known.validation ? 'Invalid request schema' : known.message });
  });
  app.get('/health', async () => ({ status: 'ok', milestone: 'M4-M5', discovery: 'opt-in-bounded-employer-api-static-isolated-browser' }));
  employerPilotRoutes(app, store);
  inventoryRoutes(app, store, clock);
  app.get('/ready', async (_request, reply) => {
    try { await store.ready(); return { status: 'ready', database: 'replica-set' }; }
    catch { return reply.code(503).send({ status: 'not-ready', database: 'unavailable' }); }
  });
  app.post<{ Body: ProfileInput }>('/api/v1/profiles', { schema: { body: profileSchema } }, async (request, reply) => reply.code(201).send(await store.createProfile(request.body, clock())));
  app.put<{ Params: { id: string }; Body: ProfileInput }>('/api/v1/profiles/:id', { schema: { params: idParams, body: profileSchema } }, request => store.updateProfile(request.params.id, request.body, clock()));
  app.get('/api/v1/profiles', async () => ({ profiles: await store.profiles.find().sort({ createdAt: -1 }).limit(100).toArray() }));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id', { schema: { params: idParams } }, async request => {
    const profile = await store.profile(request.params.id);
    return { ...profile, warnings: scheduleWarnings(profile), estimate: await store.estimate(profile), discovery: profile.sources.every(source => source.live) ? 'bounded-employer-api-static-isolated-browser' : 'synthetic-fixtures-only' };
  });
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/observations', { schema: { params: idParams } }, async request => {
    await store.profile(request.params.id);
    return { label: 'first-observed-not-necessarily-newly-published', observations: await store.observations.find({ profileId: request.params.id }).sort({ lastSeenAt: -1 }).limit(200).toArray() };
  });
  app.get<{ Params: { id: string }; Querystring: { before?: string; title?: string } }>('/api/v1/profiles/:id/observation-history', { schema: { params: idParams, querystring: { ...reportHistoryQuery, properties: { ...reportHistoryQuery.properties, title: jobTitleQuerySchema } } } }, request => observedJobs(store, request.params.id, request.query.before, request.query.title));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/observation-history/export', { schema: { params: idParams, querystring: { type: 'object', additionalProperties: false, properties: {} } } }, async (request, reply) => {
    await store.profile(request.params.id);
    reply.type('application/x-ndjson; charset=utf-8').header('Content-Disposition', `attachment; filename="observed-jobs-${request.params.id}.jsonl"`);
    return reply.send(Readable.from(exportObservedJobs(store, request.params.id)));
  });
  app.put<{ Params: { id: string }; Body: Schedule }>('/api/v1/profiles/:id/schedule', { schema: { params: idParams, body: scheduleSchema } }, request => store.updateSchedule(request.params.id, request.body, clock()));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/runs', { schema: { params: idParams } }, async request => {
    await store.profile(request.params.id);
    return { runs: await store.runs.find({ profileId: request.params.id }, { projection: { fixture: 0, profile: 0 } }).sort({ requestedAt: -1 }).limit(100).toArray() };
  });
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/source-health', { schema: { params: idParams } }, async request => {
    await store.profile(request.params.id);
    return { sources: await store.sourceHealth.find({ profileId: request.params.id }).limit(20).toArray(), alerts: await store.healthAlerts.find({ profileId: request.params.id }).sort({ createdAt: -1 }).limit(100).toArray() };
  });
  app.put<{ Params: { id: string }; Body: Fixture }>('/api/v1/profiles/:id/fixture', { schema: { params: idParams, body: fixtureSchema } }, async request => {
    await store.importFixture(request.params.id, request.body); return { imported: true, provenance: 'user-attested-synthetic', networkRequests: 0 };
  });
  app.post<{ Params: { id: string }; Body: { idempotencyKey: string } }>('/api/v1/profiles/:id/runs', { schema: { params: idParams, body: runSchema } }, async (request, reply) => reply.code(202).send(await store.enqueue(request.params.id, request.body.idempotencyKey, clock())));
  app.get<{ Params: { id: string } }>('/api/v1/runs/:id', { schema: { params: idParams } }, async request => {
    const run = await store.runs.findOne({ _id: request.params.id }, { projection: { fixture: 0, profile: 0 } });
    if (!run) throw new MissingError('Run not found'); return run;
  });
  app.post<{ Params: { id: string } }>('/api/v1/runs/:id/cancel', { schema: { params: idParams } }, async request => {
    const run = await store.cancel(request.params.id); if (!run) throw new ConflictError('No active run with this ID');
    return { id: run._id, status: run.status };
  });
  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/v1/profiles/:id/reports', { schema: { params: idParams, querystring: reportHistoryQuery } }, request => new OwnerReports(store).summaries(request.params.id, 'legacy', request.query.before));
  app.get<{ Params: { id: string }; Querystring: { after?: string; discoveriesAfter?: string } }>('/api/v1/reports/:id', { schema: { params: idParams, querystring: reportDetailQuery } }, request => new OwnerReports(store).legacy(request.params.id, request.query.after, request.query.discoveriesAfter));
  app.post<{ Params: { id: string } }>('/api/v1/reports/:id/read', { schema: { params: idParams } }, async request => {
    const result = await store.reports.updateOne({ _id: request.params.id }, { $set: { readAt: clock() } });
    if (!result.matchedCount) throw new MissingError('Report not found'); return { read: true };
  });
  app.get('/api/v1/notifications', async () => ({ deliveries: await store.deliveries.find().sort({ deliveredAt: -1 }).limit(100).toArray() }));
  developmentRoutes(app, store, token, clock);
  applicationRoutes(app, store, token, clock);
  deviceRoutes(app, store, token, clock);
  reportOperationsRoutes(app, store, clock);
  await app.ready(); return app;
}