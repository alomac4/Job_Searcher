import type { FastifyInstance } from 'fastify';
import type { Store } from '../../../packages/storage/src/index.js';
import { ApplicationProfiles } from '../../../packages/talent/src/application-profiles.js';
import { APPLICATION_FIELDS, APPLICATION_FIELD_NAMES } from '../../../packages/talent/src/application.js';
import { idParams } from './schemas.js';

const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const expectedRevision = { anyOf: [{ type: 'string', minLength: 1, maxLength: 80 }, { type: 'null' }] };
export function applicationRoutes(app: FastifyInstance, store: Store, token: string, clock: () => string) {
  const profiles = new ApplicationProfiles(store, token);
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/application-profile', { schema: { params: idParams, querystring: object([], {}) } }, req => profiles.read(req.params.id));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/application-profile/metadata', { schema: { params: idParams, querystring: object([], {}) } }, req => profiles.metadata(req.params.id));
  app.post<{ Params: { id: string }; Body: { selection: unknown; confirmed: boolean; expectedRevision: string } }>('/api/v1/profiles/:id/application-profile/selected', {
    schema: { params: idParams, querystring: object([], {}), body: object(['selection', 'confirmed', 'expectedRevision'], {
      selection: { type: 'array', minItems: 1, maxItems: APPLICATION_FIELD_NAMES.length, uniqueItems: true, items: { type: 'string', enum: APPLICATION_FIELD_NAMES } },
      confirmed: { const: true }, expectedRevision: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-zA-Z0-9_-]+$' }
    }) }
  }, req => profiles.selected(req.params.id, req.body.selection, req.body.expectedRevision, req.body.confirmed));
  app.put<{ Params: { id: string }; Body: { fields: unknown; confirmed: boolean; expectedRevision: string | null } }>('/api/v1/profiles/:id/application-profile', {
    schema: { params: idParams, body: object(['fields', 'confirmed', 'expectedRevision'], {
      fields: { ...object([], Object.fromEntries(Object.entries(APPLICATION_FIELDS).map(([key, field]) => [key, { type: 'string', maxLength: field.maxLength }]))), minProperties: 1 },
      confirmed: { const: true }, expectedRevision
    }) }
  }, req => profiles.save(req.params.id, req.body.fields, req.body.confirmed, req.body.expectedRevision, clock()));
  app.delete<{ Params: { id: string }; Body: { expectedRevision: string | null } }>('/api/v1/profiles/:id/application-profile', {
    schema: { params: idParams, body: object(['expectedRevision'], { expectedRevision }) }
  }, req => profiles.delete(req.params.id, req.body.expectedRevision));
}