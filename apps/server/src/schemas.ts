const text = (maxLength = 200) => ({ type: 'string', minLength: 1, maxLength });
const list = { type: 'array', maxItems: 50, uniqueItems: true, items: text() };
const pointSchema = { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } };
const regionSchema = { type: 'object', additionalProperties: false, required: ['name', 'kind'], properties: {
  name: text(), kind: { enum: ['radius', 'polygon'] }, center: pointSchema, radiusKm: { type: 'number', minimum: 0.1, maximum: 100 },
  rings: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'array', minItems: 4, maxItems: 2000, items: pointSchema } }
} };
export const searchAreaSchema = { type: 'object', additionalProperties: false, required: ['regions', 'exclusions', 'remoteCountry', 'confirmed', 'provenance'], properties: {
  regions: { type: 'array', minItems: 1, maxItems: 20, items: regionSchema }, exclusions: { type: 'array', maxItems: 20, items: regionSchema },
  remoteCountry: { type: 'string', maxLength: 100 }, confirmed: { type: 'boolean' }, provenance: text(1000)
} };
export const scheduleSchema = {
  type: 'object', additionalProperties: false, required: ['enabled', 'intervalMinutes'],
  properties: { enabled: { type: 'boolean' }, intervalMinutes: { anyOf: [{ type: 'integer', minimum: 1, maximum: 10080 }, { type: 'null' }] },
    wallClock: { type: 'object', additionalProperties: false, required: ['timezone', 'times'], properties: {
      timezone: text(100), times: { type: 'array', minItems: 1, maxItems: 24, uniqueItems: true, items: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' } }
    } } }
};
export const profileSchema = {
  type: 'object', additionalProperties: false,
  required: ['name', 'titles', 'locations', 'country', 'includeRemote', 'requiredKeywords', 'excludedKeywords', 'sources', 'schedule'],
  properties: {
    name: text(), titles: { ...list, minItems: 1 }, locations: list, country: text(100), includeRemote: { type: 'boolean' }, requiredKeywords: list, excludedKeywords: list,
    schedule: scheduleSchema, searchArea: searchAreaSchema,
    sources: { type: 'array', minItems: 1, maxItems: 20, items: {
      type: 'object', additionalProperties: false, required: ['id', 'employer', 'origin', 'careersPath', 'ownershipEvidence', 'approved'],
      properties: { id: text(64), employer: text(), origin: text(2000), careersPath: text(500), ownershipEvidence: text(2000), approved: { const: true },
        live: { type: 'object', additionalProperties: false, required: ['adapter', 'entryUrl', 'paths'], properties: {
          adapter: { enum: ['structured-html', 'amazon-static', 'siemens-static', 'amazon-json', 'browser-html'] }, entryUrl: text(2000), paths: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: text(500) }, partitions: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: text(2000) }, resources: { type: 'array', maxItems: 30, uniqueItems: true, items: text(2000) }
        } } }
    } }
  }
};
const listingSchema = {
  type: 'object', additionalProperties: false,
  required: ['sourceId', 'employerJobId', 'sourceUrl', 'title', 'description', 'location', 'country', 'workMode', 'applyUrl'],
  properties: {
    sourceId: text(64), employerJobId: text(200), sourceUrl: text(2000), title: text(500), description: text(30000), location: text(200), country: text(100),
    workMode: { enum: ['remote', 'hybrid', 'onsite', 'unknown'] }, applyUrl: text(2000), postedAt: text(100), publicationEvidence: text(2000),
    publicationObservation: { type: 'object', additionalProperties: false, required: ['value', 'field', 'precision'],
      properties: { value: text(200), field: text(100), precision: { enum: ['date-only', 'unverified'] } } },
    locations: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'object', additionalProperties: false,
      required: ['location', 'country'], properties: { location: text(200), country: text(100), coordinates: pointSchema, precision: { enum: ['site', 'city'] }, evidence: text(2000) } } },
    locationArrangement: { enum: ['alternatives', 'required-all', 'uncertain'] }, locationArrangementEvidence: text(2000),
    remoteEligibility: { type: 'object', additionalProperties: false, required: ['countries', 'evidence'], properties: { countries: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: text(100) }, evidence: text(2000) } },
    locationObservations: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: text(200) }
  }
};
export const fixtureSchema = {
  type: 'object', additionalProperties: false, required: ['kind', 'batches'],
  properties: {
    kind: { const: 'synthetic-employer-direct' },
    batches: { type: 'array', minItems: 1, maxItems: 20, items: {
      type: 'object', additionalProperties: false, required: ['sourceId', 'status', 'listings'],
      properties: { sourceId: text(64), status: { enum: ['complete', 'partial', 'blocked'] }, listings: { type: 'array', maxItems: 200, items: listingSchema } }
    } }
  }
};
export const runSchema = {
  type: 'object', additionalProperties: false, required: ['idempotencyKey'], properties: { idempotencyKey: text(128) }
};
export const idParams = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,80}$' } } };