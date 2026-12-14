import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { MissingError } from '../../../packages/domain/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { OwnerReports, type ReportFamily } from '../../../packages/storage/src/owner-reports.js';
import { DeliveryOperations } from '../../../packages/storage/src/delivery-operations.js';
import { idParams } from './schemas.js';

const id = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' };
const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
export const reportHistoryQuery = object([], { before: id });
export const reportDetailQuery = object([], { after: id, discoveriesAfter: id });
export function reportOperationsRoutes(app: FastifyInstance, store: Store, clock: () => string) {
  const reports = new OwnerReports(store); const delivery = new DeliveryOperations(store, clock);
  app.get<{ Params: { id: string } }>('/api/v1/reports/:id/export', { schema: { params: idParams, querystring: object([], {}) } }, async (request, reply) => {
    if (!await store.reports.findOne({ _id: request.params.id })) throw new MissingError('Report not found');
    reply.type('application/x-ndjson; charset=utf-8').header('Content-Disposition', `attachment; filename="report-${request.params.id}.jsonl"`);
    return reply.send(Readable.from(reports.exportLegacy(request.params.id)));
  });
  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/v1/profiles/:id/inventory-report-history', {
    schema: { params: idParams, querystring: reportHistoryQuery }
  }, request => reports.summaries(request.params.id, 'inventory', request.query.before));
  app.get<{ Params: { id: string }; Querystring: { family: ReportFamily; before?: string } }>('/api/v1/profiles/:id/delivery-status', {
    schema: { params: idParams, querystring: object(['family'], { family: { enum: ['legacy', 'inventory'] }, before: id }) }
  }, request => delivery.page(request.params.id, request.query.family, request.query.before));
  app.post<{ Params: { id: string }; Body: { family: ReportFamily; reportId: string; expectedAttempts: number; expectedRecoveryRevision: number; confirmed: true } }>('/api/v1/profiles/:id/delivery-retry', {
    schema: { params: idParams, querystring: object([], {}), body: object(['family', 'reportId', 'expectedAttempts', 'expectedRecoveryRevision', 'confirmed'], {
      family: { enum: ['legacy', 'inventory'] }, reportId: id, expectedAttempts: { type: 'integer', minimum: 0, maximum: 1000000000 },
      expectedRecoveryRevision: { type: 'integer', minimum: 0, maximum: 1000000000 }, confirmed: { const: true }
    }) }
  }, request => delivery.retry(request.params.id, request.body));
}