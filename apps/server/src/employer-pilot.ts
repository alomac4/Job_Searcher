import type { FastifyInstance } from 'fastify';
import type { Store } from '../../../packages/storage/src/index.js';
import { EmployerPilotService } from '../../../packages/research/src/employer-pilot-service.js';
import type { EmployerPilot } from '../../../packages/research/src/employer-pilot.js';
import { idParams } from './schemas.js';
export function employerPilotRoutes(app: FastifyInstance, store: Store, service = new EmployerPilotService(store)) {
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/employer-pilots', { schema: { params: idParams } }, req => service.list(req.params.id));
  app.post<{ Params: { id: string }; Body: { employer: EmployerPilot; consent: boolean; requestKey: string } }>('/api/v1/profiles/:id/employer-pilots', {
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['employer', 'consent', 'requestKey'], properties: {
      employer: { enum: ['amazon', 'siemens'] }, consent: { const: true }, requestKey: { type: 'string', minLength: 1, maxLength: 100, pattern: '^[a-zA-Z0-9_.:-]+$' }
    } } }
  }, req => service.run(req.params.id, req.body.employer, req.body.consent, req.body.requestKey));
}