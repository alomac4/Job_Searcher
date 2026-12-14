import { randomUUID } from 'node:crypto';
import { MongoServerError, type ClientSession, type Collection } from 'mongodb';
import { ConflictError, InputError, MissingError, hash, instant, sourceConfigurationHash, type Listing, type Source } from '../../domain/src/index.js';
import type { Store } from '../../storage/src/index.js';
import { SafeTransport, type TransportHooks } from '../../source-adapters/src/transport.js';
import { parsePage } from '../../source-adapters/src/html.js';
import { parseAmazonPage } from '../../source-adapters/src/amazon.js';
import { renderIsolated } from '../../source-adapters/src/browser.js';
import { elements, nodeText, parseMarkup } from '../../source-adapters/src/markup.js';
import { INVENTORY_LABEL, inventoryDestination, inventoryMatch, scopeSource, validateInventoryOptions, type InventoryOptions } from './inventory-policy.js';
import { parsePublicAts, publicAtsLink } from '../../source-adapters/src/public-ats.js';
import { InventoryReports } from './inventory-reports.js';
import { OWNER_PAGE_BYTES, wholeRecordPage } from '../../storage/src/owner-reports.js';
import { jobTitleQuery } from '../../storage/src/job-query.js';

export interface InventoryRun {
  _id: string; profileId: string; source: Source; configurationHash: string; options: InventoryOptions; optionsHash: string;
  activeKey: string; status: 'queued' | 'running' | 'in-progress' | 'complete-observed' | 'blocked' | 'paused' | 'cancelled';
  createdAt: string; updatedAt: string; nextAt: string; requests: number; bytes: number; pages: number; cycle: number;
  leaseToken: string | null; leaseUntil: string | null; expectedCount: number | null; warnings: string[];
  coverage: string; uniqueJobs: number; pendingDetails: number; remainingUrls: number;
}
interface Frontier { _id: string; runId: string; cycle: number; url: string; kind: 'page' | 'detail' | 'dynamic'; status: 'pending' | 'done' | 'blocked'; attempts: number; nextAt: string; steps: number; issue?: string }
export interface InventoryJob { _id: string; runId: string; profileId: string; listing: Listing; firstSeenAt: string; lastSeenAt: string; cycle: number; descriptionEvidence: string;
  fetchedEvidence: { url: string; sha256: string; observedAt: string }; contentHash: string }
const later = (now: string, milliseconds: number) => new Date(Date.parse(now) + milliseconds).toISOString();
const warnings = (values: string[]) => [...new Set(values)].slice(0, 100);

export class InventoryService {
  readonly runs: Collection<InventoryRun>; readonly frontier: Collection<Frontier>; readonly jobs: Collection<InventoryJob>;
  private initialized?: Promise<void>;
  constructor(readonly store: Store, readonly clock = () => new Date().toISOString(), private readonly ownerToken?: string) {
    this.runs = store.db.collection('inventoryRuns'); this.frontier = store.db.collection('inventoryFrontier'); this.jobs = store.db.collection('inventoryJobs');
  }
  ready() { return this.initialized ??= Promise.all([
    this.runs.createIndex({ profileId: 1, 'options.requestKey': 1 }, { unique: true }), this.runs.createIndex({ activeKey: 1 }, { unique: true }),
    this.frontier.createIndex({ runId: 1, cycle: 1, status: 1, nextAt: 1 }), this.jobs.createIndex({ runId: 1, _id: 1 }),
    this.jobs.createIndex({ profileId: 1, lastSeenAt: -1 })
  ]).then(() => {}); }
  async authorize(profileId: string, input: InventoryOptions) {
    await this.ready(); const profile = await this.store.profile(profileId); const source = validateInventoryOptions(profile, input);
    const optionsHash = hash(JSON.stringify(input)); const previous = await this.runs.findOne({ profileId, 'options.requestKey': input.requestKey });
    if (previous) { if (previous.optionsHash !== optionsHash) throw new ConflictError('Request key already bound to different authorization.'); return previous; }
    const now = this.clock(); const id = randomUUID();
    const run: InventoryRun = { _id: id, profileId, source, configurationHash: sourceConfigurationHash(source), options: structuredClone(input), optionsHash,
      activeKey: hash(JSON.stringify([source.origin, source.careersPath])), status: 'queued', createdAt: now, updatedAt: now, nextAt: now, requests: 0, bytes: 0,
      pages: 0, cycle: 1, leaseToken: null, leaseUntil: null, expectedCount: null, warnings: [], coverage: INVENTORY_LABEL, uniqueJobs: 0, pendingDetails: 0, remainingUrls: 1 };
    try {
      // Seed first: a process death can only leave an inert frontier, not an
      // authorized run that looks finished despite never having fetched entry.
      await this.queue(run, source.live!.entryUrl, source.live!.adapter === 'browser-html' ? 'dynamic' : 'page');
      await this.runs.insertOne(run);
    } catch (error) {
      await this.frontier.deleteMany({ runId: id });
      if (error instanceof MongoServerError && error.code === 11000) {
        const raced = await this.runs.findOne({ profileId, 'options.requestKey': input.requestKey });
        if (raced?.optionsHash === optionsHash) return raced;
        throw new ConflictError('This employer already has an authorized inventory run; pause/cancel it before creating another.');
      }
      throw error;
    }
    return run;
  }
  async get(id: string) { const run = await this.runs.findOne({ _id: id }); if (!run) throw new MissingError('Inventory run not found'); return run; }
  async control(id: string, action: 'pause' | 'resume' | 'cancel' | 'retry') {
    const run = await this.get(id); const now = this.clock();
    if (run.leaseToken && run.leaseUntil && run.leaseUntil > now) throw new ConflictError('Inventory batch is running; retry control after the bounded batch.');
    if (action === 'resume' || action === 'retry') {
      if (run.status === 'cancelled') throw new ConflictError('Cancelled authorization cannot be resumed.');
      if (run.status === 'complete-observed') throw new ConflictError('Completed inventory is immutable; scheduled cycles run at their authorized time.');
      if (run.requests >= run.options.maxRequests || run.bytes + 2_000_000 > run.options.maxBytes) throw new ConflictError('Total authorized budget exhausted; no automatic renewal.');
    }
    const status = action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'queued';
    const session = this.store.client.startSession();
    try {
      await session.withTransaction(async () => {
        const result = await this.runs.updateOne({ _id: id, leaseToken: run.leaseToken, status: run.status }, { $set: { status, nextAt: now, updatedAt: now, leaseToken: null, leaseUntil: null,
          ...(status === 'cancelled' ? { activeKey: `cancelled:${id}` } : {}) } }, { session });
        if (result.matchedCount !== 1) throw new ConflictError('Inventory changed during control; refresh.');
        if (action === 'cancel') {
          // Building reports were never exposed or delivered. Release their
          // deduplication identities so a new authorization can report the jobs.
          const abandoned = await this.store.db.collection<{ _id: string }>('inventoryReports').find({ runId: id, status: 'building' }, { session, projection: { _id: 1 } }).toArray();
          const reportIds = abandoned.map(report => report._id);
          if (reportIds.length) {
            await this.store.db.collection('inventoryReportItems').deleteMany({ reportId: { $in: reportIds } }, { session });
            await this.store.db.collection<{ _id: string; status: string }>('inventoryReports').deleteMany({ _id: { $in: reportIds }, status: 'building' }, { session });
          }
        }
        if (action === 'retry') {
          await this.frontier.updateMany({ runId: id, cycle: run.cycle, ...(run.warnings.includes('unique-job-count-does-not-match-advertised-count') ? {} : { status: 'blocked' }) },
            { $set: { status: 'pending', attempts: 0, nextAt: now } }, { session });
        }
      });
    } finally { await session.endSession(); }
    return this.get(id);
  }
  private async owned(run: InventoryRun, action: (session: ClientSession) => Promise<unknown>) {
    const session = this.store.client.startSession();
    try {
      await session.withTransaction(async () => {
        const touched = await this.runs.updateOne({ _id: run._id, leaseToken: run.leaseToken, leaseUntil: { $gt: this.clock() }, status: { $nin: ['cancelled', 'paused'] } },
          { $set: { leaseUntil: later(this.clock(), 120_000) } }, { session });
        if (!touched.matchedCount) throw new ConflictError('Inventory lease lost before durable mutation');
        await action(session);
      });
    } finally { await session.endSession(); }
  }
  private async queue(run: InventoryRun, url: string, kind: Frontier['kind']) {
    const safe = inventoryDestination(run.source, run.options.delegated, url).href;
    const id = hash(JSON.stringify([run._id, run.cycle, safe]));
    const write = (session?: ClientSession) => this.frontier.updateOne({ _id: id }, { $setOnInsert: { runId: run._id, cycle: run.cycle, url: safe, kind, status: 'pending', attempts: 0, nextAt: this.clock(), steps: 0 } }, { upsert: true, ...(session ? { session } : {}) });
    if (run.leaseToken) await this.owned(run, write); else await write();
  }
  private async saveJob(run: InventoryRun, listing: Listing, url: string, body: string) {
    const now = this.clock(); const id = hash(JSON.stringify([run._id, listing.sourceId, listing.employerJobId]));
    await this.owned(run, session => this.jobs.updateOne({ _id: id }, { $set: { listing, lastSeenAt: now, cycle: run.cycle, fetchedEvidence: { url, sha256: hash(body), observedAt: now }, contentHash: hash(JSON.stringify(listing)),
      descriptionEvidence: `Published public ${run.source.live!.adapter === 'amazon-json' ? 'JSON full description and qualification fields' : 'detail/JobPosting description'} at ${url}; preserved as text without summary. Completeness of publisher content is not independently established.` },
      $setOnInsert: { runId: run._id, profileId: run.profileId, firstSeenAt: now } }, { upsert: true, session }));
  }
  async tick(hooks: TransportHooks = {}): Promise<boolean> {
    await this.ready(); const now = this.clock();
    const token = randomUUID();
    const run = await this.runs.findOneAndUpdate({ status: { $nin: ['paused', 'cancelled', 'blocked'] }, nextAt: { $lte: now },
      $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }], $and: [{ $or: [{ status: { $ne: 'complete-observed' } }, { 'options.intervalMinutes': { $ne: null } }] }] },
    { $set: { leaseToken: token, leaseUntil: later(now, 120_000), updatedAt: now } }, { returnDocument: 'after', sort: { nextAt: 1 } });
    if (!run) return false;
    try {
      const profile = await this.store.profile(run.profileId);
      const currentSource = profile.sources.find(source => source.id === run.source.id);
      if (!currentSource || sourceConfigurationHash(currentSource) !== run.configurationHash) { run.status = 'blocked'; run.warnings.push('source-configuration-changed; new-authorization-required'); return true; }
      if (run.status === 'complete-observed') {
        run.cycle++; run.expectedCount = null; run.pages = 0; run.warnings = [];
        // Persist the generation before seeding it. Recovery reseeds below,
        // so a crash at either boundary never skips an inventory cycle.
        await this.runs.updateOne({ _id: run._id, leaseToken: token }, { $set: { cycle: run.cycle, expectedCount: null, pages: 0, warnings: [], status: 'in-progress' } });
        await this.queue(run, run.source.live!.entryUrl, run.source.live!.adapter === 'browser-html' ? 'dynamic' : 'page');
      }
      run.status = 'in-progress';
      if (!await this.frontier.countDocuments({ runId: run._id, cycle: run.cycle })) await this.queue(run, run.source.live!.entryUrl, run.source.live!.adapter === 'browser-html' ? 'dynamic' : 'page');
      let batchRequests = 0;
      const signal = AbortSignal.timeout(45_000);
      for (let pages = 0; pages < 8 && batchRequests < 8 && !signal.aborted; pages++) {
        const task = await this.frontier.findOne({ runId: run._id, cycle: run.cycle, status: 'pending', nextAt: { $lte: this.clock() } }, { sort: { kind: 1, nextAt: 1 } });
        if (!task) break;
        if (run.requests >= run.options.maxRequests || run.bytes + 2_000_000 > run.options.maxBytes) { run.status = 'paused'; run.warnings.push('authorized-total-budget-exhausted; frontier-preserved'); break; }
        const transport = new SafeTransport(run.source, signal, { ...hooks, beforeRequest: async () => {
          await hooks.beforeRequest?.();
          const current = await this.store.profile(run.profileId);
          if (!current.sources.some(source => source.id === run.source.id && sourceConfigurationHash(source) === run.configurationHash)) throw new ConflictError('Inventory source changed before dispatch');
          // Verify on both sides of DNS; accounting is reserved at dispatch.
          if (await this.runs.countDocuments({ _id: run._id, leaseToken: run.leaseToken, leaseUntil: { $gt: this.clock() } }) !== 1) throw new ConflictError('Inventory lease lost');
        }, dispatch: async (url, address, abort) => {
          if (batchRequests >= 8 || run.requests >= run.options.maxRequests || run.bytes + 2_000_000 > run.options.maxBytes) throw new InputError('Inventory batch/total budget paused');
          const reserved = await this.runs.updateOne({ _id: run._id, leaseToken: run.leaseToken, leaseUntil: { $gt: this.clock() } }, { $inc: { requests: 1, bytes: 2_000_000 } });
          if (reserved.modifiedCount !== 1) throw new ConflictError('Inventory lease lost');
          batchRequests++; run.requests++; run.bytes += 2_000_000;
          const { dispatchPublicGet } = await import('../../source-adapters/src/transport.js');
          const response = await (hooks.dispatch ?? dispatchPublicGet)(url, address, abort);
          const actual = Buffer.byteLength(response.body);
          if (actual > 2_000_000) throw new InputError('Inventory response limit');
          await this.runs.updateOne({ _id: run._id, leaseToken: run.leaseToken }, { $inc: { bytes: actual - 2_000_000 } });
          run.bytes += actual - 2_000_000;
          return response;
        } }, value => inventoryDestination(run.source, run.options.delegated, value), true);
        try {
          const page = task.kind === 'dynamic' && run.options.dynamic
            ? await renderIsolated(run.source, transport, task.url, { steps: task.steps, maxSteps: 2 })
            : await transport.get(task.url);
          let incomplete = false, more = false, steps = task.steps;
          if (run.source.live!.adapter === 'amazon-json') {
            const data = parseAmazonPage(run.source, page.body); incomplete = data.rejected > 0;
            if (run.expectedCount !== null && run.expectedCount !== data.hits) run.warnings.push('advertised-count-changed-during-enumeration');
            run.expectedCount = data.hits;
            for (const job of data.listings) await this.saveJob(run, job, page.url, page.body);
            const offset = Number(new URL(task.url).searchParams.get('offset'));
            if (offset + data.records < data.hits) {
              if (offset >= 9990 || data.records !== 10) { incomplete = true; run.warnings.push('public-result-window-or-short-page; inventory-incomplete'); }
              else { const next = new URL(task.url); next.searchParams.set('offset', String(offset + 10)); await this.queue(run, next.href, 'page'); }
            }
          } else {
            const projected = scopeSource(run.source, page.url);
            const ats = parsePublicAts(run.source, page.url, page.body);
            const parsed = ats ?? parsePage(projected, page.url, page.body, transport.destination, true);
            if (ats?.expectedCount !== null && ats?.expectedCount !== undefined) run.expectedCount = ats.expectedCount;
            incomplete = parsed.incomplete;
            for (const job of parsed.listings) {
              if (job.workMode === 'remote' && !job.remoteEligibility) job.remoteEligibility = { countries: ['Unknown'], evidence: 'No explicit applicant-country restriction published in parsed content; advertised city/country is not country-wide remote eligibility.' };
              await this.saveJob(run, job, page.url, page.body);
              if (!ats && job.sourceUrl !== page.url) await this.queue(run, job.sourceUrl, 'detail');
            }
            const root = parseMarkup(page.body);
            const links = new Set(parsed.links);
            for (const anchor of elements(root, node => node.tag === 'a' && !!node.attrs.href)) {
              const href = anchor.attrs.href!;
              try {
                const rawTarget = new URL(href, page.url);
                if (/(?:^|\.)(?:myworkdayjobs\.com|workdayjobs\.com|icims\.com|successfactors\.com|taleo\.net|smartrecruiters\.com|ashbyhq\.com|workable\.com|jobvite\.com)$/i.test(rawTarget.hostname)
                  && !/\/(?:apply|application|login|account)(?:\/|$)/i.test(rawTarget.pathname)) {
                  incomplete = true; run.warnings.push('additional-public-recruitment-platform-needs-supported-adapter-and-exact-scope');
                }
                const api = publicAtsLink(new URL(href, page.url).href);
                if (api) {
                  try { links.add(transport.destination(api).href); }
                  catch { run.warnings.push(`delegated-public-ATS-needs-authorization: ${new URL(api).origin}${new URL(api).pathname}`); incomplete = true; }
                  continue;
                }
                const target = transport.destination(new URL(href, page.url).href);
                if (/\/(?:jobs?|positions|JobDetail)\/[a-zA-Z0-9_-]+(?:\/|$)/i.test(target.pathname)
                  || /\bnext\b/i.test(`${anchor.attrs.rel ?? ''} ${anchor.attrs['aria-label'] ?? ''}`)
                  || /^(?:next|[»›>]|\d+)$/i.test(nodeText(anchor).trim())
                  || target.origin !== run.source.origin) links.add(target.href);
              } catch {
                if (/\bnext\b/i.test(`${anchor.attrs.rel ?? ''} ${anchor.attrs['aria-label'] ?? ''}`)) {
                  incomplete = true; run.warnings.push('pagination-outside-approved-public-scope; cursor-not-followed');
                }
                // Not authorized, login/apply/board links never fetched.
              }
            }
            for (const link of links) {
              try { await this.queue(run, link, /\/(?:jobs?|positions|JobDetail)\/[a-zA-Z0-9_-]+(?:\/|$)/i.test(new URL(link).pathname) ? 'detail' : 'page'); }
              catch { run.warnings.push('discovered-link-outside-approved-public-scope'); }
            }
            if ('more' in page) {
              more = !!page.more; steps = page.steps ?? task.steps;
              if (page.requestFailed) { incomplete = true; run.warnings.push('dynamic-authorized-request-failed; retry-required'); }
              if (page.unsupportedTraversal) { incomplete = true; run.warnings.push('dynamic-pagination-needs-unsupported-or-unapproved-request; no-write-fallback'); }
              if (page.traversalWarning) run.warnings.push(page.traversalWarning);
              if (steps >= 1000 && more) { incomplete = true; more = false; run.warnings.push('dynamic-replay-limit; source-specific-adapter-required'); }
            }
            if (task.kind === 'detail' && !parsed.listings.length) incomplete = true;
            if (task.kind !== 'detail' && !parsed.listings.length && !links.size && !ats) { incomplete = true; run.warnings.push('no-supported-jobs-or-explicit-empty-inventory-evidence'); }
          }
          run.pages++;
          await this.owned(run, async session => {
            await this.runs.updateOne({ _id: run._id, leaseToken: token }, { $set: { expectedCount: run.expectedCount, pages: run.pages, warnings: warnings(run.warnings) } }, { session });
            await this.frontier.updateOne({ _id: task._id }, { $set: { status: incomplete ? 'blocked' : more ? 'pending' : 'done', steps, nextAt: this.clock(), ...(incomplete ? { issue: 'incomplete-or-unsupported-page' } : {}) } }, { session });
          });
        } catch {
          const exhausted = batchRequests >= 8 || run.requests >= run.options.maxRequests || run.bytes + 2_000_000 > run.options.maxBytes || signal.aborted;
          await this.owned(run, session => this.frontier.updateOne({ _id: task._id }, { $set: { status: exhausted ? 'pending' : task.attempts >= 2 ? 'blocked' : 'pending',
            nextAt: later(this.clock(), 30_000), issue: exhausted ? 'batch-paused; cursor-preserved' : 'public-page-unavailable-or-unsupported' }, ...(!exhausted ? { $inc: { attempts: 1 } } : {}) }, { session }));
          if (exhausted) break;
        }
      }
      run.remainingUrls = await this.frontier.countDocuments({ runId: run._id, cycle: run.cycle, status: 'pending' });
      run.pendingDetails = await this.frontier.countDocuments({ runId: run._id, cycle: run.cycle, kind: 'detail', status: { $ne: 'done' } });
      run.uniqueJobs = await this.jobs.countDocuments({ runId: run._id, cycle: run.cycle });
      const blocked = await this.frontier.countDocuments({ runId: run._id, cycle: run.cycle, status: 'blocked' });
      if (run.status !== 'paused') run.status = run.remainingUrls ? 'in-progress' : blocked ? 'blocked' : 'complete-observed';
      if (run.status === 'complete-observed' && run.expectedCount !== null && run.expectedCount !== run.uniqueJobs) {
        run.status = 'blocked'; run.warnings.push('unique-job-count-does-not-match-advertised-count');
      }
      run.coverage = run.status === 'complete-observed' ? `Observed public frontier exhausted${run.expectedCount !== null ? '; advertised count reconciled' : '; no advertised total to reconcile'}. ${INVENTORY_LABEL}` : INVENTORY_LABEL;
      run.nextAt = later(this.clock(), run.status === 'complete-observed' ? (run.options.intervalMinutes ?? 10080) * 60_000 : 5000);
      if (run.status === 'complete-observed') await new InventoryReports(this.store, this.clock).build(run, this.ownerToken);
    } catch { run.status = 'blocked'; run.warnings.push('inventory-processing-error; durable-frontier-preserved'); }
    finally {
      const { _id, requests: _requests, bytes: _bytes, leaseToken, leaseUntil: _leaseUntil, ...state } = run;
      await this.runs.updateOne({ _id, leaseToken }, { $set: { ...state, warnings: warnings(state.warnings), updatedAt: this.clock(), leaseToken: null, leaseUntil: null } });
    }
    return true;
  }
  async page(id: string, after = '', limit = 100, title = '') {
    const run = await this.get(id); const profile = await this.store.profile(run.profileId);
    const { query, filter } = jobTitleQuery(title);
    if (after && (!/^[a-f0-9]{64}$/.test(after) || !await this.jobs.findOne({ _id: after, runId: id, profileId: run.profileId, ...filter }))) throw new MissingError('Inventory cursor does not belong to this collection and title search.');
    limit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = await this.jobs.find({ runId: id, profileId: run.profileId, ...filter, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(limit + 1).maxTimeMS(5000).toArray();
    const jobs = rows.map(row => ({ ...row, currentlyObserved: row.cycle === run.cycle,
      match: run.status === 'complete-observed' ? inventoryMatch(profile, row.listing) : null,
      freshness: row.listing.postedAt && row.listing.publicationEvidence && instant(row.listing.postedAt) !== null ? 'publisher-timestamp-evidence; not necessarily within three hours' : 'unknown-publication-time; first-observed-is-not-posted-time' }));
    const page = wholeRecordPage(jobs, limit, OWNER_PAGE_BYTES - 1024, { run, label: INVENTORY_LABEL });
    return { run, jobs: page.rows, nextCursor: page.nextCursor, query, label: INVENTORY_LABEL };
  }
  async *exportCollected(id: string) {
    const run = await this.get(id); await this.store.profile(run.profileId);
    yield `${JSON.stringify({ type: 'collected-inventory', runId: run._id, profileId: run.profileId, cycle: run.cycle, status: run.status,
      employer: run.source.employer, coverage: run.coverage, exportedAt: this.clock(),
      label: 'All stored collected jobs, including nonmatches and historical cycles. Not an atomic snapshot, completed employer inventory, publication verification or delivery receipt. No title filter applied.' })}\n`;
    const cursor = this.jobs.find({ runId: id, profileId: run.profileId }).sort({ _id: 1 }).batchSize(10);
    try {
      for await (const row of cursor) yield `${JSON.stringify({ type: 'collected-job', job: row, currentlyObservedAtExportStart: row.cycle === run.cycle,
        freshness: 'Stored publisher evidence only; first observed is not publication time. Matching is not asserted by this export.' })}\n`;
    } finally { await cursor.close(); }
  }
  async issues(id: string) { await this.get(id); return this.frontier.find({ runId: id, status: { $ne: 'done' } }, { projection: { url: 1, kind: 1, status: 1, attempts: 1, issue: 1, nextAt: 1 } }).limit(100).toArray(); }
}