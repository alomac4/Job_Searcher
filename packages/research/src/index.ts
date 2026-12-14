import { randomUUID } from 'node:crypto';
import type { Store } from '../../storage/src/index.js';
import { ConflictError, InputError, MissingError, employerOrigin, hash, publicUrl } from '../../domain/src/index.js';
import { areaBounds, inArea, researchCells, validateArea, type Point, type SearchArea } from '../../geography/src/index.js';
import { overpassAllowed, overpassUrl, researchGet, type ResearchHooks } from './network.js';
import type { Filter } from 'mongodb';
import { QUALIFICATION_DIMENSIONS, validateQualification, type Qualification, type QualificationDimension, type QualificationInput } from './qualification.js';
import { researchBudget, type ResearchBudget } from './budget.js';
import { checkEvidenceText, type EvidenceCheck } from './evidence-check.js';

export interface CandidateInput { name: string; website?: string; point?: Point; provenance: string; remoteEvidence?: string }
export interface Candidate extends CandidateInput { _id: string; researchId: string; status: 'needs-approval' | 'ready' | 'verified' | 'blocked' | 'no-careers-link' | 'rejected'; careers: string[]; error?: string; approvedOrigin?: string; ownershipEvidence?: string; checkedAt?: string; qualification?: Qualification; evidenceChecks?: EvidenceCheck[] }
export const CANDIDATE_STATUSES: Candidate['status'][] = ['needs-approval', 'ready', 'verified', 'blocked', 'no-careers-link', 'rejected'];
export const QUALIFICATION_FILTERS = ['unreviewed', 'undecided', 'keep-for-review', 'exclude-from-review'] as const;
export interface CandidateFilters { status?: Candidate['status']; query?: string; decision?: typeof QUALIFICATION_FILTERS[number] }
export interface Research { _id: string; profileId: string; area: SearchArea; createdAt: string; revision: number; cells: number[][]; nextCell: number; status: 'paused' | 'running' | 'cancelled'; leaseUntil: string | null; leaseToken: string | null; fetchedCells: number; rejectedRecords: number; warnings: string[]; durations: number[]; dataset: string }
const attribution = '© OpenStreetMap contributors, ODbL. Business identification only; not a complete business register or vacancy source.';
export class ResearchService {
  readonly projects; readonly candidates; readonly cache;
  private current: { id: string; controller: AbortController } | null = null;
  private admitted = false;
  constructor(readonly store: Store, readonly hooks: ResearchHooks = {}) { this.projects = store.db.collection<Research>('researchProjects'); this.candidates = store.db.collection<Candidate>('researchCandidates'); this.cache = store.db.collection<{ _id: string; body: string; at: string }>('researchCache'); }
  private async publicPermit() {
    const limits = this.store.db.collection<{ _id: string; until: string }>('researchLimits'); const now = new Date().toISOString();
    await limits.updateOne({ _id: 'public-overpass' }, { $setOnInsert: { until: '1970-01-01T00:00:00.000Z' } }, { upsert: true });
    const permit = await limits.findOneAndUpdate({ _id: 'public-overpass', until: { $lte: now } }, { $set: { until: new Date(Date.now() + 10000).toISOString() } });
    if (!permit) throw new InputError('Public research service cooldown: wait ten seconds before an uncached query.');
  }
  async create(profileId: string, area: SearchArea, now: string) {
    await this.store.profile(profileId); try { validateArea(area); } catch (error) { throw new InputError(String((error as Error).message)); }
    if (!area.confirmed) throw new InputError('Confirm the green map boundaries before creating research.');
    let cells: number[][] = []; const warnings = ['Intended area is not completed research. Dataset gaps, omitted websites and unresolved candidates remain visible.', 'Remote-country eligibility requires separate employer evidence; local business data cannot enumerate every remote employer.'];
    try { cells = researchCells(area); } catch { warnings.push('Large area: public-service enumeration disabled; import a permitted regional dataset.'); }
    const value: Research = { _id: randomUUID(), profileId, area: structuredClone(area), createdAt: now, revision: 1, cells, nextCell: 0, status: 'paused', leaseUntil: null, leaseToken: null, fetchedCells: 0, rejectedRecords: 0, warnings, durations: [], dataset: 'No dataset acquired yet. Candidate provenance will identify any imported or explicitly queried source.' };
    await this.projects.insertOne(value); return value;
  }
  async project(id: string) { const value = await this.projects.findOne({ _id: id }); if (!value) throw new MissingError('Research not found'); return value; }
  async add(id: string, inputs: CandidateInput[], now: string) {
    const project = await this.project(id); if (project.status === 'running' && project.leaseUntil! > now) throw new ConflictError('Pause research before importing candidates.');
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > 1000) throw new InputError('Import 1–1000 candidates per batch; at most 10,000 per project.');
    const values: Candidate[] = []; let rejected = 0;
    for (const input of inputs) {
      if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 || typeof input.provenance !== 'string' || !input.provenance.trim() || input.provenance.length > 1000 || input.remoteEvidence && (typeof input.remoteEvidence !== 'string' || input.remoteEvidence.length > 2000)) throw new InputError('Each candidate requires a name and dataset provenance; remote evidence is text, not an inferred claim.');
      let website: string | undefined;
      if (input.website) { try { const u = publicUrl(input.website); employerOrigin(u.origin); website = u.origin; } catch { rejected++; continue; } }
      if (input.point && (!Array.isArray(input.point) || input.point.length !== 2 || !input.point.every(Number.isFinite) || Math.abs(input.point[0]) > 180 || Math.abs(input.point[1]) > 85)) throw new InputError('Invalid candidate coordinates.');
      if (input.point && !inArea(input.point, project.area)) { rejected++; continue; }
      if (!input.point && !input.remoteEvidence) { rejected++; continue; }
      const key = website ?? JSON.stringify([input.name.trim().toLowerCase(), input.point ?? null]);
      values.push({ _id: hash(JSON.stringify([id, key])), researchId: id, name: input.name.trim(), provenance: input.provenance, ...(website ? { website } : {}), ...(input.point ? { point: input.point } : {}), ...(input.remoteEvidence ? { remoteEvidence: input.remoteEvidence } : {}), status: 'needs-approval', careers: [] });
    }
    const existing = values.length ? await this.candidates.countDocuments({ _id: { $in: [...new Set(values.map(v => v._id))] } }) : 0;
    if (await this.candidates.countDocuments({ researchId: id }) + new Set(values.map(v => v._id)).size - existing > 10000) throw new InputError('Candidate cap reached; narrow the region or create a separately scoped project.');
    if (values.length) await this.candidates.bulkWrite(values.map(value => ({ updateOne: { filter: { _id: value._id }, update: { $setOnInsert: value }, upsert: true } })));
    await this.projects.updateOne({ _id: id }, { $set: { dataset: 'Imported business candidates; source, release and licensing provenance are recorded per candidate. Not a complete business register.' }, $inc: { rejectedRecords: rejected } });
    return { acceptedInput: values.length, rejected, storedCandidates: await this.candidates.countDocuments({ researchId: id }), coverage: 'dataset-candidates-not-all-employers', at: now };
  }
  async overview(id: string, after = '', filters: CandidateFilters = {}) {
    if ((filters.status !== undefined && !CANDIDATE_STATUSES.includes(filters.status)) || (filters.decision !== undefined && !QUALIFICATION_FILTERS.includes(filters.decision)) || (filters.query !== undefined && (typeof filters.query !== 'string' || filters.query.length > 100)) || typeof after !== 'string' || after.length > 80) throw new InputError('Invalid candidate filter. Use a known status/decision and up to 100 literal search characters.');
    const project = await this.project(id); const groups = await this.candidates.aggregate<{ _id: string; count: number }>([{ $match: { researchId: id } }, { $group: { _id: '$status', count: { $sum: 1 } } }]).toArray();
    const filter: Filter<Candidate> = { researchId: id, ...(filters.status ? { status: filters.status } : {}) }; const query = filters.query?.trim() ?? '';
    if (filters.decision) filter['qualification.decision'] = filters.decision === 'unreviewed' ? { $exists: false } : filters.decision;
    if (query) { const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); filter.$or = [{ name: { $regex: literal, $options: 'i' } }, { website: { $regex: literal, $options: 'i' } }]; }
    const matchingCount = await this.candidates.countDocuments(filter); const page = await this.candidates.find({ ...filter, _id: { $gt: after } }).sort({ _id: 1 }).limit(101).toArray(); const candidates = page.slice(0, 100);
    const reviewGroups = await this.candidates.aggregate<{ _id: string; count: number }>([{ $match: { researchId: id } }, { $group: { _id: { $ifNull: ['$qualification.decision', 'unreviewed'] }, count: { $sum: 1 } } }]).toArray();
    return { project, counts: Object.fromEntries(groups.map(g => [g._id, g.count])), qualificationCounts: Object.fromEntries(reviewGroups.map(g => [g._id, g.count])), matchingCount, filters: { status: filters.status ?? null, decision: filters.decision ?? null, query }, candidates, next: page.length > 100 ? candidates.at(-1)!._id : null,
      estimate: project.durations.length ? { label: 'observed-batch-seconds-not-total-research-guarantee', min: Math.min(...project.durations), max: Math.max(...project.durations) } : { label: 'not-enough-history' } };
  }
  async profileSummary(profileId: string) {
    await this.store.profile(profileId); const totalProjects = await this.projects.countDocuments({ profileId });
    const projects = await this.projects.find({ profileId }).sort({ createdAt: -1, _id: 1 }).limit(50).toArray();
    const groups = await this.candidates.aggregate<{ _id: { researchId: string; status: Candidate['status'] }; count: number }>([
      { $match: { researchId: { $in: projects.map(p => p._id) } } }, { $group: { _id: { researchId: '$researchId', status: '$status' }, count: { $sum: 1 } } }
    ]).toArray();
    const counts: Record<string, number> = {}; for (const group of groups) counts[group._id.status] = (counts[group._id.status] ?? 0) + group.count;
    return { totalProjects, projectsShown: projects.length, partial: totalProjects > projects.length, counts, totalCandidates: groups.reduce((sum, g) => sum + g.count, 0),
      projects: projects.map(p => ({ id: p._id, status: p.status, counts: Object.fromEntries(groups.filter(g => g._id.researchId === p._id).map(g => [g._id.status, g.count])) })),
      label: 'Stored candidate stages for up to 50 saved projects; exact origins may repeat across projects. Not unique employers, geographic completeness, hiring proof or monitoring approval.' };
  }
  async qualify(id: string, candidateId: string, input: QualificationInput, expectedRevision: string | null, now: string) {
    const project = await this.project(id); const profile = await this.store.profile(project.profileId);
    const candidate = await this.candidates.findOne({ _id: candidateId, researchId: id }); if (!candidate) throw new MissingError('Candidate not found in this project.');
    validateQualification(input, candidate.website, project.area.remoteCountry, now);
    if ((candidate.qualification?.revision ?? null) !== expectedRevision) throw new ConflictError('Qualification changed in another page. Refresh the candidate before saving.');
    const qualification: Qualification = { ...structuredClone(input), revision: randomUUID(), updatedAt: now, profileRevision: profile.revision, searchTitles: [...profile.titles], basis: 'owner-entered-evidence-not-independently-fetched' };
    const result = await this.candidates.updateOne({ _id: candidateId, researchId: id, 'qualification.revision': expectedRevision ?? { $exists: false } }, { $set: { qualification }, $unset: { evidenceChecks: '' } });
    if (!result.matchedCount) throw new ConflictError('Qualification changed in another page. Refresh the candidate before saving.');
    return { qualification, approvalChanged: false, monitoringChanged: false, label: 'Owner-entered evidence only. No URLs fetched, candidate stage/approval changed, matching settings or schedules modified.' };
  }
  async checkEvidence(id: string, candidateId: string, dimension: QualificationDimension, evidenceIndex: number, expectedRevision: string, consent: boolean) {
    if (!consent || !QUALIFICATION_DIMENSIONS.includes(dimension) || !Number.isInteger(evidenceIndex) || evidenceIndex < 0 || evidenceIndex > 2) throw new InputError('Explicit consent and a saved evidence selection are required.');
    if (this.admitted) throw new ConflictError('One research action at a time.'); this.admitted = true;
    const controller = new AbortController(); this.current = { id, controller }; const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    try {
      const project = await this.project(id); const candidate = await this.candidates.findOne({ _id: candidateId, researchId: id });
      if (!candidate) throw new MissingError('Candidate not found');
      if (!candidate.qualification || candidate.qualification.revision !== expectedRevision) throw new ConflictError('Qualification changed; reload before checking evidence.');
      const evidence = candidate.qualification[dimension].evidence[evidenceIndex];
      const origin = candidate.approvedOrigin;
      if (!origin || origin !== candidate.website || !evidence || publicUrl(evidence.url).origin !== origin
        || !['ready', 'verified', 'no-careers-link', 'blocked'].includes(candidate.status)
        || !(evidence.url === `${origin}/` || candidate.careers.includes(evidence.url))) throw new InputError('Approve the exact employer origin separately. Evidence checks allow only its homepage or already observed same-origin career URLs, never arbitrary paths.');
      const allowed = (url: URL) => url.href === evidence.url && url.origin === origin && !url.search && !url.hash && !/\/(?:apply|auth|login|account)(?:\/|$)/i.test(url.pathname);
      const guard = async () => {
        signal.throwIfAborted();
        if (!await this.projects.findOne({ _id: id, revision: project.revision, status: { $ne: 'cancelled' } })
          || !await this.candidates.findOne({ _id: candidateId, researchId: id, approvedOrigin: origin, status: candidate.status, 'qualification.revision': expectedRevision })) throw new ConflictError('Research cancelled, approval revoked or review changed.');
      };
      const response = await researchGet(evidence.url, allowed, signal, { ...this.hooks, beforeDispatch: guard });
      if (!/^text\/html(?:;|$)/i.test(response.contentType)) throw new InputError('Evidence check requires a static HTML page; no fallback.');
      await guard();
      const check: EvidenceCheck = { dimension, evidenceIndex, qualificationRevision: expectedRevision, url: evidence.url, checkedAt: new Date().toISOString(), ...checkEvidenceText(response.body, evidence.quote), basis: 'static-page-text-quote-check-not-qualification-verification' };
      // Preserve other checks without lost updates; never change qualification claims or approvals.
      const session = this.store.client.startSession();
      try { await session.withTransaction(async () => {
        const row = await this.candidates.findOne({ _id: candidateId, researchId: id, approvedOrigin: origin, status: candidate.status, 'qualification.revision': expectedRevision }, { session });
        if (!row) throw new ConflictError('Approval or qualification changed before evidence check save.');
        const projectWrite = await this.projects.updateOne({ _id: id, revision: project.revision, status: { $ne: 'cancelled' } }, { $inc: { revision: 1 } }, { session });
        if (!projectWrite.matchedCount) throw new ConflictError('Research project changed before evidence check save.');
        const checks = (row.evidenceChecks ?? []).filter(c => c.qualificationRevision === expectedRevision && !(c.dimension === dimension && c.evidenceIndex === evidenceIndex));
        await this.candidates.updateOne({ _id: candidateId }, { $set: { evidenceChecks: [...checks, check].slice(-12) } }, { session });
      }); } finally { await session.endSession(); }
      return { check, assessmentChanged: false, approvalChanged: false, label: 'Static text quote presence only, not independent proof of ownership, role fit, current hiring, remote eligibility or publication. Missing quotes may reflect page changes or unsupported dynamic content. No HTML retained.' };
    } finally { this.current = null; this.admitted = false; }
  }
  async cancel(id: string) {
    await this.project(id); await this.projects.updateOne({ _id: id }, { $set: { status: 'cancelled', leaseUntil: null, leaseToken: null }, $inc: { revision: 1 } }); if (this.current?.id === id) this.current.controller.abort(); return { cancelled: true };
  }
  async approveCandidate(id: string, candidateId: string, origin: string, evidence: string) {
    await this.project(id); const candidate = await this.candidates.findOne({ _id: candidateId, researchId: id }); if (!candidate) throw new MissingError('Candidate not found');
    if (typeof evidence !== 'string' || evidence.trim().length < 10 || evidence.length > 2000 || employerOrigin(origin) !== candidate.website) throw new InputError('Approve the exact candidate origin with employer-ownership evidence.');
    await this.candidates.updateOne({ _id: candidateId, researchId: id }, { $set: { status: 'ready', approvedOrigin: origin, ownershipEvidence: evidence } });
    return { approvedFor: 'bounded-homepage-and-observed-same-origin-career-research-only', monitoringEnabled: false };
  }
  async rejectCandidate(id: string, candidateId: string) { await this.project(id); await this.candidates.updateOne({ _id: candidateId, researchId: id }, { $set: { status: 'rejected' } }); return { rejected: true }; }
  async batch(id: string, kind: 'enumerate' | 'verify', consent: boolean, now: string, inputBudget?: ResearchBudget) {
    if (!consent) throw new InputError('Explicit source/research consent required.'); if (this.admitted) throw new ConflictError('One research batch at a time.');
    const budget = researchBudget(inputBudget);
    this.admitted = true;
    try { return await this.performBatch(id, kind, now, budget); } finally { this.admitted = false; }
  }
  private async performBatch(id: string, kind: 'enumerate' | 'verify', now: string, budget: ResearchBudget) {
    const project = await this.project(id); const token = randomUUID(); const until = new Date(Date.parse(now) + 55000).toISOString();
    const claimed = await this.projects.findOneAndUpdate({ _id: id, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }, { $set: { status: 'running', leaseUntil: until, leaseToken: token } }, { returnDocument: 'after' });
    if (!claimed) throw new ConflictError('Research batch already leased.');
    const controller = new AbortController(); this.current = { id, controller }; const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(budget.maxSeconds * 1000)]); const start = performance.now();
    const assertLease = async () => { signal.throwIfAborted(); if (!await this.projects.findOne({ _id: id, leaseToken: token, status: 'running', leaseUntil: { $gt: new Date().toISOString() } })) throw new ConflictError('Research cancelled or lease lost.'); };
    try {
      if (kind === 'enumerate') {
        if (!project.cells.length || project.nextCell >= project.cells.length) throw new InputError('No unvisited public-service cells; import data or create a new scoped research project.');
        const cell = project.cells[project.nextCell]!;
        const query = `[out:json][timeout:20][maxsize:2000000];nwr["name"][~"^(office|shop|craft|industrial)$"~"."](${cell.join(',')});out center 1001;`;
        const key = hash(query); let cached = await this.cache.findOne({ _id: key, at: { $gt: new Date(Date.parse(now) - 86400000).toISOString() } });
        if (!cached) {
          const last = await this.cache.findOne({}, { sort: { at: -1 } }); if (last && Date.parse(now) - Date.parse(last.at) < 10000) throw new InputError('Public research service cooldown: wait ten seconds between uncached queries.');
          await assertLease(); await this.publicPermit(); const response = await researchGet(overpassUrl(query), overpassAllowed, signal, { ...this.hooks, beforeDispatch: assertLease });
          if (!/^application\/json/.test(response.contentType)) throw new InputError('Unexpected geographic dataset response.');
          cached = { _id: key, body: response.body, at: now }; await this.cache.replaceOne({ _id: key }, cached, { upsert: true });
        }
        const parsed = JSON.parse(cached.body) as { elements?: { id: number; type: string; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[]; remark?: string };
        if (!Array.isArray(parsed.elements) || parsed.remark) throw new InputError('Dataset query incomplete; checkpoint not advanced.');
        await assertLease();
        // Import only identifiers/business websites, never vacancy records. Add is paused-only, so inline with lease fence.
        const input = parsed.elements.slice(0, 1000).flatMap(e => {
          const point: Point = [e.lon ?? e.center?.lon ?? NaN, e.lat ?? e.center?.lat ?? NaN]; if (typeof e.tags?.name !== 'string' || !e.tags.name.trim() || e.tags.name.length > 200 || !point.every(Number.isFinite) || !inArea(point, project.area)) return [];
          return [{ name: e.tags.name, point, ...(e.tags.website ?? e.tags['contact:website'] ? { website: e.tags.website ?? e.tags['contact:website']! } : {}), provenance: `OSM ${e.type}/${e.id}; ${attribution}` }];
        });
        const values: Candidate[] = [];
        for (const item of input) {
          let website: string | undefined; try { if (item.website) { if (typeof item.website !== 'string' || item.website.length > 2000) continue; website = publicUrl(item.website).origin; employerOrigin(website); } } catch { continue; }
          const key = website ?? JSON.stringify([item.name.toLowerCase(), item.point]);
          values.push({ ...item, ...(website ? { website } : {}), _id: hash(JSON.stringify([id, key])), researchId: id, status: 'needs-approval', careers: [] });
        }
        if (await this.candidates.countDocuments({ researchId: id }) + values.length > 10000) throw new InputError('Project candidate cap reached.');
        // Candidate upserts are idempotent; cancellation can leave candidates, never an advanced checkpoint.
        if (values.length) await this.candidates.bulkWrite(values.map(value => ({ updateOne: { filter: { _id: value._id }, update: { $setOnInsert: value }, upsert: true } })));
        await assertLease();
        const clipped = parsed.elements.length > 1000;
        await this.projects.updateOne({ _id: id, leaseToken: token }, { $set: { dataset: `${attribution} Other imported sources, if present, retain individual candidate provenance.` }, $inc: { nextCell: 1, fetchedCells: 1 }, ...(clipped ? { $addToSet: { warnings: `Cell ${project.nextCell} returned over 1000 elements; truncated, not complete. Import a regional dataset for additional coverage.` } } : {}) });
      } else {
        const candidates = await this.candidates.find({ researchId: id, status: 'ready' }).sort({ _id: 1 }).limit(budget.maxCandidates).toArray();
        for (const candidate of candidates) {
          await assertLease();
          try {
            const origin = candidate.approvedOrigin!; employerOrigin(origin);
            const response = await researchGet(`${origin}/`, url => url.origin === origin && url.pathname === '/' && !url.search, signal, { ...this.hooks, beforeDispatch: async () => { await assertLease(); if (!await this.candidates.findOne({ _id: candidate._id, status: 'ready', approvedOrigin: origin })) throw new ConflictError('Candidate approval revoked.'); } });
            if (!/^text\/html/.test(response.contentType)) throw new Error('Not an HTML employer homepage.');
            const careers = [...response.body.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap(m => {
              if (!/career|join (?:our|the) team|job opportunities|work (?:with|for) us/i.test(m[2]!.replace(/<[^>]*>/g, ' '))) return [];
              try { const u = new URL(m[1]!.replace(/&amp;/g, '&'), origin); employerOrigin(u.origin); if (u.origin !== origin || /\/apply|\/auth|\/login|\/account/i.test(u.pathname)) return []; publicUrl(u.href); return [u.href]; } catch { return []; }
            }).slice(0, 10);
            await assertLease(); await this.candidates.updateOne({ _id: candidate._id, status: 'ready' }, { $set: { status: careers.length ? 'verified' : 'no-careers-link', careers: [...new Set(careers)], checkedAt: new Date().toISOString() } });
          } catch (error) { signal.throwIfAborted(); await assertLease(); await this.candidates.updateOne({ _id: candidate._id, status: 'ready' }, { $set: { status: 'blocked', error: 'Homepage unavailable, redirected, unsafe or unsupported. No external fallback.', checkedAt: new Date().toISOString() } }); }
        }
      }
      return { ...await this.overview(id), budget, budgetLabel: 'Explicit bounded batch only; no background continuation. Timeout cancels in-flight work; unfinished ready candidates remain resumable.' };
    } finally {
      await this.projects.updateOne({ _id: id, leaseToken: token }, { $set: { status: 'paused', leaseUntil: null, leaseToken: null }, $push: { durations: { $each: [Math.round(performance.now() - start) / 1000], $slice: -20 } } }); this.current = null;
    }
  }
  async locate(name: string, country: string, consent: boolean) {
    if (!consent || typeof name !== 'string' || !/^[\p{L}\p{N} .,'’()-]{2,80}$/u.test(name) || !/^[A-Z]{2}$/.test(country)) throw new InputError('Explicit lookup consent, a plain place name and two-letter country code are required.');
    const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const query = `[out:json][timeout:15][maxsize:2000000];area["ISO3166-1"="${country}"]["admin_level"="2"]->.c;rel(area.c)["boundary"="administrative"]["name"="${escaped}"];out geom 6;`;
    const key = hash(query); let cached = await this.cache.findOne({ _id: key, at: { $gt: new Date(Date.now() - 86400000).toISOString() } });
    if (!cached) { await this.publicPermit(); const response = await researchGet(overpassUrl(query), overpassAllowed, AbortSignal.timeout(25000), this.hooks); if (!/^application\/json/.test(response.contentType)) throw new InputError('Invalid dataset response.'); cached = { _id: key, body: response.body, at: new Date().toISOString() }; await this.cache.replaceOne({ _id: key }, cached, { upsert: true }); }
    const parsed = JSON.parse(cached.body) as { elements?: { id: number; tags?: Record<string, string>; bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number }; members?: { role: string; geometry?: { lat: number; lon: number }[] }[] }[]; remark?: string };
    if (!Array.isArray(parsed.elements) || parsed.remark) throw new InputError('Place lookup incomplete. Choose coordinates or import a permitted GeoJSON boundary.');
    return { attribution, places: parsed.elements.map(e => {
      const rings: Point[][] = []; let incomplete = false;
      const outer = (e.members ?? []).filter(m => m.role === 'outer');
      if (!outer.length || outer.some(m => !m.geometry?.length)) incomplete = true;
      const segments = outer.filter(m => m.geometry?.length).map(m => m.geometry!.map(p => [p.lon, p.lat] as Point));
      while (segments.length) { const ring = segments.shift()!; let progress = true; while (JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) && progress) { progress = false; for (let i = 0; i < segments.length; i++) { const part = segments[i]!; if (JSON.stringify(ring.at(-1)) === JSON.stringify(part[0])) { ring.push(...part.slice(1)); segments.splice(i, 1); progress = true; break; } if (JSON.stringify(ring.at(-1)) === JSON.stringify(part.at(-1))) { ring.push(...part.slice(0, -1).reverse()); segments.splice(i, 1); progress = true; break; } } } if (JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1))) rings.push(ring); else incomplete = true; }
      const hasHoles = e.members?.some(m => m.role === 'inner');
      return { name: e.tags?.name ?? name, osmId: e.id, bounds: e.bounds, regions: hasHoles || incomplete ? [] : rings.map((ring, i) => ({ name: `${e.tags?.name ?? name}${rings.length > 1 ? ` (${i + 1})` : ''}`, kind: 'polygon' as const, rings: [ring] })), warning: hasHoles || incomplete ? 'Boundary has holes or incomplete geometry; import exact GeoJSON including holes, or select an explicit radius. No approximate fill used.' : 'Confirm the displayed exact administrative boundary before research.' };
    }) };
  }
  async monitoringProposal(id: string, candidateId: string, careersUrl: string, evidence: string) {
    const project = await this.project(id); const candidate = await this.candidates.findOne({ _id: candidateId, researchId: id, status: 'verified' });
    if (!candidate || !candidate.careers.includes(careersUrl) || evidence.trim().length < 10) throw new InputError('Select a verified observed career link and explicitly confirm ownership.');
    const url = publicUrl(careersUrl); employerOrigin(url.origin);
    return { profileId: project.profileId, source: { id: `research-${candidateId.slice(0, 12)}`, employer: candidate.name, origin: url.origin, careersPath: url.pathname.replace(/\/$/, '') || '/', ownershipEvidence: evidence, approved: true as const, live: { adapter: 'structured-html' as const, entryUrl: url.href, paths: [url.pathname.replace(/\/$/, '') || '/'] } }, label: 'Review source configuration before saving. Dynamic/subdomain sites may require a separate adapter and exact resource approval.' };
  }
  async summaryBounds(id: string) { return areaBounds((await this.project(id)).area); }
}