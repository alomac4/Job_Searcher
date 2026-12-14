import type { FastifyInstance } from 'fastify';
import type { Store } from '../../../packages/storage/src/index.js';
import { DevicePairings } from '../../../packages/storage/src/device-pairings.js';
import { idParams } from './schemas.js';
const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const empty = object([], {});
export function deviceRoutes(app: FastifyInstance, store: Store, token: string, clock: () => string) {
  const devices = new DevicePairings(store, token, () => Date.parse(clock()));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/devices', { schema: { params: idParams, querystring: empty } }, req => devices.list(req.params.id));
  app.post<{ Params: { id: string }; Body: { name: string; confirmed: boolean; includeInventory?: boolean } }>('/api/v1/profiles/:id/devices', { schema: { params: idParams, querystring: empty,
    body: object(['name', 'confirmed'], { name: { type: 'string', minLength: 1, maxLength: 80 }, confirmed: { const: true }, includeInventory: { type: 'boolean' } }) } }, req => devices.invite(req.params.id, req.body.name, req.body.confirmed, req.body.includeInventory));
  app.post<{ Params: { id: string }; Body: { fingerprint: string; confirmed: boolean } }>('/api/v1/devices/:id/approve', { schema: { params: idParams, querystring: empty,
    body: object(['fingerprint', 'confirmed'], { fingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$' }, confirmed: { const: true } }) } }, req => devices.approve(req.params.id, req.body.fingerprint, req.body.confirmed));
  app.post<{ Params: { id: string }; Body: { confirmed: boolean } }>('/api/v1/devices/:id/revoke', { schema: { params: idParams, querystring: empty, body: object(['confirmed'], { confirmed: { const: true } }) } }, req => devices.revoke(req.params.id, req.body.confirmed));
}