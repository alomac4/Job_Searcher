import type { FastifyInstance } from 'fastify';
import type { Store } from '../../../packages/storage/src/index.js';
import { InputError, MissingError, hash, explainLocation } from '../../../packages/domain/src/index.js';
import { analysisCacheKey, extractSkills, unseal, type Resume, type Sealed } from '../../../packages/talent/src/index.js';
import { JobAnalysis, type AnalysisQuery } from '../../../packages/talent/src/job-analysis.js';
import { jobTitleQuerySchema } from '../../../packages/storage/src/job-query.js';
import { ResumeService } from '../../../packages/talent/src/resumes.js';
import { extractResume } from '../../../packages/talent/src/parser.js';
import { embeddingSpike, installedModels, localConnectionCheck, localReview } from '../../../packages/talent/src/local-model.js';
import { ResearchService, CANDIDATE_STATUSES, QUALIFICATION_FILTERS, type CandidateInput, type CandidateFilters } from '../../../packages/research/src/index.js';
import { validateArea, type SearchArea } from '../../../packages/geography/src/index.js';
import { idParams, searchAreaSchema } from './schemas.js';
import { SemanticService } from '../../../packages/talent/src/semantic.js';
import type { QualificationInput } from '../../../packages/research/src/qualification.js';
import { revisionRecommendations } from '../../../packages/talent/src/recommendations.js';
import type { ResearchBudget } from '../../../packages/research/src/budget.js';
import { chatgptPreparation, denyChatGPTLiveAction } from '../../../packages/talent/src/chatgpt-preparation.js';
import { localProvider, type LocalProvider } from '../../../packages/talent/src/local-provider.js';

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const object = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const consentModel = object(['model', 'consent'], { model: text(150), consent: { type: 'boolean' } });
const providerSchema = { enum: ['ollama', 'llama-cpp'] };
const completionModel = object(['model', 'consent'], { model: text(150), consent: { type: 'boolean' }, provider: providerSchema });
const expectedRevision = { anyOf: [text(80), { type: 'null' }] };
const assessment = object(['assessment', 'evidence'], { assessment: { enum: ['unknown', 'supported', 'not-supported'] }, evidence: { type: 'array', maxItems: 3, items: object(['url', 'quote', 'observedAt'], { url: text(2000), quote: text(2000), observedAt: text(100) }) } });
const qualification = object(['decision', 'ownership', 'role', 'hiring', 'remote', 'roleTerms', 'remoteCountry', 'notes'], {
  decision: { enum: ['undecided', 'keep-for-review', 'exclude-from-review'] }, ownership: assessment, role: assessment, hiring: assessment, remote: assessment,
  roleTerms: { type: 'array', maxItems: 20, uniqueItems: true, items: text(100) }, remoteCountry: { type: 'string', maxLength: 100 }, notes: { type: 'string', maxLength: 2000 }
});
export function developmentRoutes(app: FastifyInstance, store: Store, token: string, clock: () => string, research = new ResearchService(store)) {
  const semantic = new SemanticService(store);
  const resumes = new ResumeService(store, token);
  const cache = store.db.collection<{ _id: string; value: Sealed; profileId?: string }>('analysisCache');
  app.get('/api/v1/capabilities', async () => ({ resume: 'local-isolated-pdf-docx-or-pasted-text', analysis: 'deterministic-literal-skills-with-opt-in-local-model',
    application: { status: 'reviewed-encrypted-local-contact-profile', detail: 'Explicit contact confirmation and revision-fenced saves only. No embedded browser, employer navigation, automatic filling or submission.' },
    openai: { status: 'preparation-only-not-connected', detail: 'Read-only preparation available. Registration occurs during separately approved sign-in; official SDK and OS credential adapter integration remain unconfigured. No account-cache reuse, paid fallback or assumed embeddings.' },
    claude: { status: 'disabled-pending-permitted-subscription-route', detail: 'No subscription connector or billed API fallback enabled.' },
    vector: { status: 'optional-local-embeddings-application-cosine-not-native-mongodb-vector-search', detail: 'Explicit resumable indexing; ordinary MongoDB stores versioned chunks/vectors. No model or Search service installed automatically.' },
    geography: 'confirmed-local-boundaries-and-opt-in-bounded-OSM-identification; not-an-all-business-register' }));
  app.get('/api/v1/providers/chatgpt/preparation', { schema: { querystring: object([], {}) } }, async () => chatgptPreparation());
  // Explicit fail-closed boundary; even a forged consent field cannot activate preparation.
  for (const action of ['sign-in', 'models', 'synthetic-verification', 'disconnect']) app.post(`/api/v1/providers/chatgpt/${action}`, { schema: { body: object([], {}) } }, async () => denyChatGPTLiveAction());
  app.put<{ Params: { id: string }; Body: SearchArea }>('/api/v1/profiles/:id/search-area', { schema: { params: idParams, body: searchAreaSchema } }, async req => {
    try { validateArea(req.body); } catch { throw new InputError('Invalid search area'); } if (!req.body.confirmed) throw new InputError('Confirm the displayed boundaries first.');
    await store.profile(req.params.id); await store.profiles.updateOne({ _id: req.params.id }, { $set: { searchArea: req.body }, $inc: { revision: 1 } }); return { applied: true, scheduleChanged: false };
  });
  app.delete<{ Params: { id: string } }>('/api/v1/profiles/:id/search-area', { schema: { params: idParams } }, async req => { await store.profile(req.params.id); await store.profiles.updateOne({ _id: req.params.id }, { $unset: { searchArea: '' }, $inc: { revision: 1 } }); return { removed: true }; });
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/location-explanations', { schema: { params: idParams } }, async req => { const profile = await store.profile(req.params.id); const observations = await store.observations.find({ profileId: profile._id }).sort({ lastSeenAt: -1 }).limit(200).toArray(); return { jobs: observations.map(o => ({ id: o._id, employerJobId: o.listing.employerJobId, title: o.listing.title, explanation: explainLocation(profile, o.listing) })) }; });
  app.post<{ Body: { kind: 'pdf' | 'docx'; data: string } }>('/api/v1/resume/extract', { schema: { body: object(['kind', 'data'], { kind: { enum: ['pdf', 'docx'] }, data: text(1333340) }) } }, async req => {
    const parsed = await extractResume(req.body.kind, req.body.data); return { ...parsed, suggestedSkills: extractSkills(parsed.text), persisted: false };
  });
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/resume', { schema: { params: idParams } }, req => resumes.read(req.params.id));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/resume/revisions', { schema: { params: idParams } }, req => resumes.revisions(req.params.id));
  app.get<{ Params: { id: string }; Querystring: { revision: string } }>('/api/v1/profiles/:id/resume/revision', { schema: { params: idParams, querystring: object(['revision'], { revision: text(80) }) } }, req => resumes.readRevision(req.params.id, req.query.revision));
  app.put<{ Params: { id: string }; Body: Omit<Resume, 'updatedAt'> & { expectedRevision: string | null } }>('/api/v1/profiles/:id/resume', { schema: { params: idParams, body: object(['text', 'confirmedSkills', 'useForMatching', 'expectedRevision'], { text: text(60000), confirmedSkills: { type: 'array', maxItems: 100, uniqueItems: true, items: text(100) }, useForMatching: { type: 'boolean' }, expectedRevision }) } }, async req => {
    const result = await resumes.save(req.params.id, req.body, req.body.expectedRevision, clock());
    return { ...result, suggestedSkills: extractSkills(result.resume.text), protection: 'AES-256-GCM; local owner-token derived key. Keep original token for restore; raw file not stored.' };
  });
  app.delete<{ Params: { id: string }; Body: { expectedRevision: string | null } }>('/api/v1/profiles/:id/resume', { schema: { params: idParams, body: object(['expectedRevision'], { expectedRevision }) } }, req => resumes.delete(req.params.id, req.body.expectedRevision));
  const analysis = new JobAnalysis(store, token); const analysisQuery = object([], { before: text(128), title: jobTitleQuerySchema });
  app.get<{ Params: { id: string }; Querystring: AnalysisQuery }>('/api/v1/profiles/:id/analysis', { schema: { params: idParams, querystring: analysisQuery } }, req => analysis.page(req.params.id, false, req.query));
  app.get<{ Params: { id: string }; Querystring: AnalysisQuery }>('/api/v1/inventory/:id/analysis', { schema: { params: idParams, querystring: analysisQuery } }, req => analysis.page(req.params.id, true, req.query));
  app.get<{ Params: { id: string }; Querystring: { jobId: string } }>('/api/v1/inventory/:id/resume-recommendations', { schema: { params: idParams, querystring: object(['jobId'], { jobId: text(128) }) } }, req => analysis.recommendations(req.params.id, req.query.jobId));
  app.get<{ Params: { id: string }; Querystring: { observationId: string } }>('/api/v1/profiles/:id/resume-recommendations', { schema: { params: idParams, querystring: object(['observationId'], { observationId: text(80) }) } }, async req => {
    const saved = await resumes.read(req.params.id);
    const observed = await store.observations.findOne({ _id: req.query.observationId, profileId: req.params.id });
    if (!observed) throw new MissingError('Observed job not found');
    return { ...revisionRecommendations(observed.listing, saved.resume), resumeRevision: saved.revision, observationId: observed._id, jobContentHash: observed.contentHash };
  });
  app.post<{ Body: { consent: boolean; provider?: LocalProvider } }>('/api/v1/providers/local/models', { schema: { body: object(['consent'], { consent: { type: 'boolean' }, provider: providerSchema }) } }, async req => { if (!req.body.consent) throw new InputError('Consent required to contact the selected local model service.'); const { call, endpoint } = localProvider(req.body.provider); return { models: await installedModels(call), provider: req.body.provider ?? 'ollama', endpoint }; });
  app.post<{ Body: { model: string; consent: boolean } }>('/api/v1/providers/local/embedding-spike', { schema: { body: consentModel } }, req => embeddingSpike(req.body.model, req.body.consent));
  app.post<{ Body: { model: string; consent: boolean; provider?: LocalProvider } }>('/api/v1/providers/local/connection-check', { schema: { body: completionModel } }, async req => { const { call, endpoint } = localProvider(req.body.provider); return { ...await localConnectionCheck(req.body.model, req.body.consent, call), endpoint, provider: req.body.provider ?? 'ollama' }; });
  app.post<{ Params: { id: string }; Body: { model: string; consent: boolean } }>('/api/v1/profiles/:id/semantic-index', { schema: { params: idParams, body: consentModel } }, req => semantic.index(req.params.id, req.body.model, req.body.consent));
  app.post<{ Params: { id: string }; Body: { model: string; consent: boolean; query: string } }>('/api/v1/profiles/:id/semantic-search', { schema: { params: idParams, body: object(['model', 'consent', 'query'], { model: text(150), consent: { type: 'boolean' }, query: text(2000) }) } }, req => semantic.search(req.params.id, req.body.model, req.body.consent, req.body.query));
  app.post<{ Params: { id: string }; Body: { model: string; consent: boolean; observationId: string; provider?: LocalProvider } }>('/api/v1/profiles/:id/local-review', { schema: { params: idParams, body: object(['model', 'consent', 'observationId'], { model: text(150), consent: { type: 'boolean' }, observationId: text(80), provider: providerSchema }) } }, async req => {
    await store.profile(req.params.id); if (!req.body.consent) throw new InputError('Explicit local processing consent required.');
    const observed = await store.observations.findOne({ _id: req.body.observationId, profileId: req.params.id }); if (!observed) throw new MissingError('Observed job not found');
    const provider = req.body.provider ?? 'ollama'; const { call, endpoint } = localProvider(provider);
    const saved = await resumes.read(req.params.id); const resume = saved.resume; const key = hash(`${req.params.id}:local-provider-v2:${provider}:${analysisCacheKey(observed.listing, resume, req.body.model)}`);
    const old = await cache.findOne({ _id: key }); if (old) return { result: unseal(old.value, token, key), cached: true };
    // Raw resume/contact information is deliberately never sent. Only owner-confirmed skill names.
    const result = { ...await localReview(req.body.model, true, `${observed.listing.title}\n${observed.listing.description}`, resume?.confirmedSkills ?? [], call), provider, endpoint };
    await resumes.cacheAnalysis(req.params.id, saved.revision, key, result); return { result, cached: false };
  });
  app.post<{ Body: { name: string; country: string; consent: boolean } }>('/api/v1/geography/lookup', { schema: { body: object(['name', 'country', 'consent'], { name: text(80), country: { type: 'string', pattern: '^[A-Z]{2}$' }, consent: { type: 'boolean' } }) } }, req => research.locate(req.body.name, req.body.country, req.body.consent));
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/research', { schema: { params: idParams } }, async req => { await store.profile(req.params.id); return { projects: await research.projects.find({ profileId: req.params.id }).sort({ createdAt: -1 }).limit(50).toArray() }; });
  app.get<{ Params: { id: string } }>('/api/v1/profiles/:id/research-summary', { schema: { params: idParams } }, req => research.profileSummary(req.params.id));
  app.post<{ Params: { id: string }; Body: SearchArea }>('/api/v1/profiles/:id/research', { schema: { params: idParams, body: searchAreaSchema } }, req => research.create(req.params.id, req.body, clock()));
  app.get<{ Params: { id: string }; Querystring: CandidateFilters & { after?: string } }>('/api/v1/research/:id', { schema: { params: idParams, querystring: object([], { after: text(80), status: { enum: CANDIDATE_STATUSES }, decision: { enum: QUALIFICATION_FILTERS }, query: { type: 'string', maxLength: 100 } }) } }, req => research.overview(req.params.id, req.query.after, req.query));
  app.post<{ Params: { id: string }; Body: { candidates: CandidateInput[] } }>('/api/v1/research/:id/import', { schema: { params: idParams, body: object(['candidates'], { candidates: { type: 'array', minItems: 1, maxItems: 1000, items: object(['name', 'provenance'], { name: text(200), website: text(2000), point: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } }, provenance: text(1000), remoteEvidence: text(2000) }) } }) } }, req => research.add(req.params.id, req.body.candidates, clock()));
  app.post<{ Params: { id: string }; Body: { kind: 'enumerate' | 'verify'; consent: boolean; budget?: ResearchBudget } }>('/api/v1/research/:id/batch', { schema: { params: idParams, body: object(['kind', 'consent'], { kind: { enum: ['enumerate', 'verify'] }, consent: { type: 'boolean' }, budget: object(['maxCandidates', 'maxSeconds'], { maxCandidates: { type: 'integer', minimum: 1, maximum: 10 }, maxSeconds: { type: 'integer', minimum: 5, maximum: 45 } }) }) } }, req => research.batch(req.params.id, req.body.kind, req.body.consent, clock(), req.body.budget));
  app.post<{ Params: { id: string } }>('/api/v1/research/:id/cancel', { schema: { params: idParams } }, req => research.cancel(req.params.id));
  app.post<{ Params: { id: string }; Body: { candidateId: string; origin: string; evidence: string } }>('/api/v1/research/:id/approve', { schema: { params: idParams, body: object(['candidateId', 'origin', 'evidence'], { candidateId: text(80), origin: text(2000), evidence: text(2000) }) } }, req => research.approveCandidate(req.params.id, req.body.candidateId, req.body.origin, req.body.evidence));
  app.post<{ Params: { id: string }; Body: { candidateId: string } }>('/api/v1/research/:id/reject', { schema: { params: idParams, body: object(['candidateId'], { candidateId: text(80) }) } }, req => research.rejectCandidate(req.params.id, req.body.candidateId));
  app.put<{ Params: { id: string }; Body: { candidateId: string; qualification: QualificationInput; expectedRevision: string | null } }>('/api/v1/research/:id/qualification', { schema: { params: idParams, body: object(['candidateId', 'qualification', 'expectedRevision'], { candidateId: text(80), qualification, expectedRevision }) } }, req => research.qualify(req.params.id, req.body.candidateId, req.body.qualification, req.body.expectedRevision, clock()));
  app.post<{ Params: { id: string }; Body: { candidateId: string; dimension: 'ownership' | 'role' | 'hiring' | 'remote'; evidenceIndex: number; expectedRevision: string; consent: boolean } }>('/api/v1/research/:id/evidence-check', { schema: { params: idParams, body: object(['candidateId', 'dimension', 'evidenceIndex', 'expectedRevision', 'consent'], { candidateId: text(80), dimension: { enum: ['ownership', 'role', 'hiring', 'remote'] }, evidenceIndex: { type: 'integer', minimum: 0, maximum: 2 }, expectedRevision: text(80), consent: { type: 'boolean' } }) } }, req => research.checkEvidence(req.params.id, req.body.candidateId, req.body.dimension, req.body.evidenceIndex, req.body.expectedRevision, req.body.consent));
  app.post<{ Params: { id: string }; Body: { candidateId: string; careersUrl: string; evidence: string } }>('/api/v1/research/:id/source-proposal', { schema: { params: idParams, body: object(['candidateId', 'careersUrl', 'evidence'], { candidateId: text(80), careersUrl: text(2000), evidence: text(2000) }) } }, req => research.monitoringProposal(req.params.id, req.body.candidateId, req.body.careersUrl, req.body.evidence));
  app.addHook('onClose', async () => { /* Requests are bounded; no hidden timer or background research service. */ });
}
