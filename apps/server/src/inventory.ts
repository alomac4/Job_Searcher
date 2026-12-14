import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { MissingError } from '../../../packages/domain/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { InventoryService } from '../../../packages/research/src/inventory.js';
import { InventoryReports } from '../../../packages/research/src/inventory-reports.js';
import type { InventoryOptions } from '../../../packages/research/src/inventory-policy.js';
import { idParams } from './schemas.js';
import { OWNER_PAGE_BYTES, wholeRecordPage } from '../../../packages/storage/src/owner-reports.js';
import { jobTitleQuerySchema } from '../../../packages/storage/src/job-query.js';

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const after = object([], { after: { type: 'string', pattern: '^[a-f0-9]{64}$' } });
export function inventoryRoutes(app: FastifyInstance, store: Store, clock: () => string) {
  const service = new InventoryService(store, clock); const reports = new InventoryReports(store, clock);
  app.get<{ Params: { id: string }; Querystring: { runsOnly?: 'true' } }>('/api/v1/profiles/:id/inventory', { schema: { params: idParams, querystring: object([], { runsOnly: { const: 'true' } }) } }, async req => {
    await store.profile(req.params.id);
    return { runs: await service.runs.find({ profileId: req.params.id }).sort({ createdAt: -1 }).limit(100).toArray(),
      reports: req.query.runsOnly ? [] : await reports.reports.find({ profileId: req.params.id, status: 'ready' }, { projection: { profile: 0 } }).sort({ createdAt: -1 }).limit(100).toArray() };
  });
  app.post<{ Params: { id: string }; Body: InventoryOptions }>('/api/v1/profiles/:id/inventory', { schema: { params: idParams,
    body: object(['sourceId', 'consent', 'requestKey', 'maxRequests', 'maxBytes', 'dynamic', 'intervalMinutes', 'delegated'], {
      sourceId: text(64), consent: { const: true }, requestKey: { ...text(100), pattern: '^[a-zA-Z0-9_.:-]+$' },
      maxRequests: { type: 'integer', minimum: 1, maximum: 100000 }, maxBytes: { type: 'integer', minimum: 2000000, maximum: 10000000000 },
      dynamic: { type: 'boolean' }, intervalMinutes: { anyOf: [{ type: 'integer', minimum: 5, maximum: 10080 }, { type: 'null' }] },
      delegated: { type: 'array', maxItems: 20, items: object(['origin', 'path', 'evidence'], { origin: text(2000), path: text(500), evidence: text(2000) }) }
    }) } }, async (req, reply) => reply.code(202).send(await service.authorize(req.params.id, req.body)));
  app.get<{ Params: { id: string }; Querystring: { after?: string; title?: string } }>('/api/v1/inventory/:id', { schema: { params: idParams, querystring: object([], { ...after.properties, title: jobTitleQuerySchema }) } }, req => service.page(req.params.id, req.query.after, 100, req.query.title));
  app.get<{ Params: { id: string } }>('/api/v1/inventory/:id/export', { schema: { params: idParams, querystring: object([], {}) } }, async (req, reply) => {
    const run = await service.get(req.params.id); await store.profile(run.profileId);
    reply.type('application/x-ndjson; charset=utf-8').header('Content-Disposition', `attachment; filename="collected-inventory-${req.params.id}.jsonl"`);
    return reply.send(Readable.from(service.exportCollected(req.params.id)));
  });
  app.get<{ Params: { id: string } }>('/api/v1/inventory/:id/issues', { schema: { params: idParams } }, async req => ({ issues: await service.issues(req.params.id) }));
  app.post<{ Params: { id: string }; Body: { action: 'pause' | 'resume' | 'cancel' | 'retry' } }>('/api/v1/inventory/:id/control', {
    schema: { params: idParams, body: object(['action'], { action: { enum: ['pause', 'resume', 'cancel', 'retry'] } }) }
  }, req => service.control(req.params.id, req.body.action));
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/v1/inventory-reports/:id', { schema: { params: idParams, querystring: after } }, async req => {
    const report = await reports.reports.findOne({ _id: req.params.id, status: 'ready' }); if (!report) throw new MissingError('Inventory report not found');
    if (req.query.after && !await reports.items.findOne({ _id: req.query.after, reportId: report._id, profileId: report.profileId })) throw new MissingError('Inventory job cursor does not belong to this report.');
    const rows = await reports.items.find({ reportId: report._id, ...(req.query.after ? { _id: { $gt: req.query.after } } : {}) }).sort({ _id: 1 }).limit(101).toArray();
    const page = wholeRecordPage(rows, 100, OWNER_PAGE_BYTES - 256, report);
    return { report, jobs: page.rows, nextCursor: page.nextCursor };
  });
  app.get<{ Params: { id: string } }>('/api/v1/inventory-reports/:id/export', { schema: { params: idParams } }, async (req, reply) => {
    if (!await reports.reports.countDocuments({ _id: req.params.id, status: 'ready' })) throw new MissingError('Inventory report not found');
    reply.header('Content-Type', 'application/x-ndjson; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="inventory-${req.params.id}.jsonl"`);
    return reply.send(Readable.from(reports.export(req.params.id)));
  });
  app.post<{ Params: { id: string } }>('/api/v1/inventory-reports/:id/receipt', { schema: { params: idParams, body: object([], {}) } }, async req => {
    const result = await reports.reports.updateOne({ _id: req.params.id, status: 'ready' }, { $set: { browserReceiptAt: clock() } });
    if (!result.matchedCount) throw new MissingError('Inventory report not found');
    return { received: true, label: 'Authenticated browser acknowledged rendering this report; this is not email, push or proof of human reading.' };
  });
}