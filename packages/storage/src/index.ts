import { randomUUID } from 'node:crypto';
import { MongoClient, MongoServerError, type ClientSession, type Collection, type Db } from 'mongodb';
import {
  ConflictError, InputError, LeaseError, MissingError, canonicalJobId, contentHash, eligibility,
  hash, intervalNext, matchesProfile, scheduleWarnings, sourceConfigurationHash, validateFixture, validateProfile,
  type DiscoveryCheckpoint, type Fixture, type Listing, type Outbox, type Profile, type ProfileInput, type Report, type ReportItem, type Run, type SourceProgress
} from '../../domain/src/index.js';

interface StoredFixture { _id: string; fixture: Fixture }
interface Observation {
  _id: string; profileId: string; canonicalJobId: string; listing: Listing;
  firstSeenAt: string; lastSeenAt: string; contentHash: string; discoveredReportId?: string; discoveryListing?: Listing;
}
interface Baseline { _id: string; profileId: string; sourceId: string; completedAt: string }
interface Delivery { _id: string; reportId: string; jobCount: number; deliveredAt: string }
interface DiscoveryState { _id: string; profileId: string; sourceId: string; checkpoint: DiscoveryCheckpoint }
interface SourceHealth { _id: string; profileId: string; sourceId: string; status: string; failures: number; lastCheckedAt: string; lastSuccessfulAt: string | null }
interface HealthAlert { _id: string; profileId: string; sourceId: string; runId: string; kind: 'source-blocked' | 'source-recovered'; createdAt: string; label: string }
export type FailurePoint = (point: 'beforeCommit' | 'afterCommit') => void | Promise<void>;
const leaseMs = 60_000;
const retryDelay = (attempt: number) => Math.min(60_000, 1000 * 2 ** attempt);
const duplicate = (error: unknown) => error instanceof MongoServerError && error.code === 11000;
export class Store {
  readonly profiles: Collection<Profile>;
  readonly fixtures: Collection<StoredFixture>;
  readonly runs: Collection<Run>;
  readonly reports: Collection<Report>;
  readonly items: Collection<ReportItem>;
  readonly observations: Collection<Observation>;
  readonly baselines: Collection<Baseline>;
  readonly outbox: Collection<Outbox>;
  readonly deliveries: Collection<Delivery>;
  readonly discoveryStates: Collection<DiscoveryState>;
  readonly sourceHealth: Collection<SourceHealth>;
  readonly healthAlerts: Collection<HealthAlert>;

  constructor(readonly client: MongoClient, readonly db: Db) {
    this.profiles = db.collection('profiles'); this.fixtures = db.collection('fixtures');
    this.runs = db.collection('runs'); this.reports = db.collection('reports'); this.items = db.collection('reportItems');
    this.observations = db.collection('observations'); this.baselines = db.collection('baselines');
    this.outbox = db.collection('outbox'); this.deliveries = db.collection('deliveries');
    this.discoveryStates = db.collection('discoveryStates');
    this.sourceHealth = db.collection('sourceHealth'); this.healthAlerts = db.collection('healthAlerts');
  }
  static async connect(uri: string, dbName: string): Promise<Store> {
    if (!/^[a-zA-Z0-9_]+$/.test(dbName)) throw new InputError('Invalid database name');
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, maxPoolSize: 10 });
    try {
      await client.connect();
      const store = new Store(client, client.db(dbName));
      await store.ready(); await store.indexes();
      return store;
    } catch (error) { await client.close(); throw error; }
  }
  async ready(): Promise<void> {
    const hello = await this.db.command({ hello: 1 });
    if (!hello.setName || !hello.isWritablePrimary) throw new Error('A writable MongoDB replica set is required; memory/standalone fallback is disabled');
    await this.db.command({ ping: 1 });
  }
  async close(): Promise<void> { await this.client.close(); }
  private async indexes(): Promise<void> {
    await this.runs.createIndex({ profileId: 1, idempotencyKey: 1 }, { unique: true });
    await this.runs.createIndex({ profileId: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_run_per_profile' });
    await this.runs.createIndex({ active: 1, availableAt: 1, leaseUntil: 1 });
    await this.items.createIndex({ profileId: 1, canonicalJobId: 1 }, { unique: true });
    await this.reports.createIndex({ runId: 1 }, { unique: true });
    await this.reports.createIndex({ profileId: 1, createdAt: -1 });
    await this.reports.createIndex({ profileId: 1, createdAt: -1, _id: -1 });
    await this.items.createIndex({ reportId: 1, profileId: 1, _id: 1 });
    await this.observations.createIndex({ discoveredReportId: 1, profileId: 1, _id: 1 });
    await this.observations.createIndex({ profileId: 1, lastSeenAt: -1, _id: -1 });
    await this.db.collection('inventoryReports').createIndex({ profileId: 1, status: 1, createdAt: -1, _id: -1 });
    await this.db.collection('inventoryReportItems').createIndex({ reportId: 1, profileId: 1, _id: 1 });
    await this.healthAlerts.createIndex({ profileId: 1, createdAt: -1 });
    await this.outbox.createIndex({ status: 1, availableAt: 1 });
    await this.profiles.createIndex({ 'schedule.enabled': 1, nextRunAt: 1 });
    await this.db.collection('researchProjects').createIndex({ profileId: 1, createdAt: -1 });
    await this.db.collection('researchCandidates').createIndex({ researchId: 1, status: 1, _id: 1 });
    await this.db.collection('researchCandidates').createIndex({ researchId: 1, _id: 1 });
    await this.db.collection('researchCache').createIndex({ at: -1 });
    await this.db.collection('semanticChunks').createIndex({ profileId: 1, modelKey: 1, observationId: 1 });
  }
  private async transaction<T>(action: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = this.client.startSession();
    try { return await session.withTransaction(action, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10_000 }); }
    finally { await session.endSession(); }
  }
  async createProfile(input: ProfileInput, now: string): Promise<Profile> {
    validateProfile(input, now);
    const profile: Profile = { ...structuredClone(input), _id: randomUUID(), revision: 1, nextRunAt: intervalNext(input.schedule, now), createdAt: now };
    await this.profiles.insertOne(profile); return profile;
  }
  async profile(id: string): Promise<Profile> {
    const profile = await this.profiles.findOne({ _id: id });
    if (!profile) throw new MissingError('Profile not found');
    return profile;
  }
  async updateSchedule(id: string, schedule: Profile['schedule'], now: string): Promise<Profile> {
    const nextRunAt = intervalNext(schedule, now);
    const profile = await this.profiles.findOneAndUpdate({ _id: id }, { $set: { schedule, nextRunAt }, $inc: { revision: 1 } }, { returnDocument: 'after' });
    if (!profile) throw new MissingError('Profile not found');
    return profile;
  }
  async updateProfile(id: string, input: ProfileInput, now: string): Promise<Profile> {
    validateProfile(input, now);
    // Run snapshots and existing report identities remain immutable on settings edits.
    const result = await this.profiles.findOneAndUpdate({ _id: id }, { $set: { ...structuredClone(input), nextRunAt: intervalNext(input.schedule, now) }, ...(!input.searchArea ? { $unset: { searchArea: '' } } : {}), $inc: { revision: 1 } }, { returnDocument: 'after' });
    if (!result) throw new MissingError('Profile not found');
    return result;
  }
  async importFixture(id: string, fixture: Fixture): Promise<void> {
    if (fixture.kind !== 'synthetic-employer-direct') throw new InputError('Only synthetic fixtures may be imported');
    const profile = await this.profile(id);
    validateFixture(profile, fixture);
    await this.fixtures.replaceOne({ _id: id }, { fixture: structuredClone(fixture) }, { upsert: true });
  }
  private makeRun(profile: Profile, fixture: Fixture, key: string, now: string): Run {
    return { _id: randomUUID(), profileId: profile._id, profile, fixture, idempotencyKey: key, active: true, status: 'pending', requestedAt: now,
      referenceAt: now, availableAt: now, attempts: 0, warnings: scheduleWarnings(profile), leaseToken: null, leaseUntil: null,
      sourceProgress: profile.sources.map(source => ({ sourceId: source.id, status: 'pending', elapsedMs: 0, requests: 0 })) };
  }
  private liveFixture(profile: Profile): Fixture | null {
    return profile.sources.every(source => source.live) ? { kind: 'employer-direct-live', batches: profile.sources.map(source => ({ sourceId: source.id, status: 'blocked', listings: [], reason: 'not-yet-fetched' })) } : null;
  }
  async enqueue(id: string, key: string, now: string): Promise<Run> {
    if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(key) || key.startsWith('schedule:')) throw new InputError('A safe unique manual idempotency key is required');
    const existing = await this.runs.findOne({ profileId: id, idempotencyKey: key });
    if (existing) return existing;
    const profile = await this.profile(id);
    const saved = await this.fixtures.findOne({ _id: id });
    const fixture = this.liveFixture(profile) ?? saved?.fixture;
    if (!fixture) throw new ConflictError('Import a synthetic fixture or explicitly configure every approved live source');
    validateFixture(profile, fixture);
    const run = this.makeRun(profile, fixture, key, now);
    try { await this.runs.insertOne(run); return run; }
    catch (error) {
      if (!duplicate(error)) throw error;
      const same = await this.runs.findOne({ profileId: id, idempotencyKey: key });
      if (same) return same;
      throw new ConflictError('This profile already has an active run; wait or cancel it');
    }
  }
  async scheduleDue(now: string): Promise<number> {
    const due = await this.profiles.find({ 'schedule.enabled': true, nextRunAt: { $lte: now, $ne: null } }).limit(100).toArray();
    let scheduled = 0;
    for (const candidate of due) {
      try {
        scheduled += await this.transaction(async session => {
          const profile = await this.profiles.findOne({ _id: candidate._id, revision: candidate.revision, nextRunAt: candidate.nextRunAt, 'schedule.enabled': true }, { session });
          if (!profile) return 0;
          const saved = await this.fixtures.findOne({ _id: profile._id }, { session });
          const fixture = this.liveFixture(profile) ?? saved?.fixture;
          const active = await this.runs.findOne({ profileId: profile._id, active: true }, { session });
          // Coalesce missed intervals; never enqueue an unbounded backlog.
          await this.profiles.updateOne({ _id: profile._id }, { $set: { nextRunAt: intervalNext(profile.schedule, now) } }, { session });
          if (!fixture || active) return 0;
          validateFixture(profile, fixture);
          const run = this.makeRun(profile, fixture, `schedule:${profile.revision}:${profile.nextRunAt}`, now);
          if (profile.nextRunAt && Date.parse(now) - Date.parse(profile.nextRunAt) >= (profile.schedule.intervalMinutes ?? 1) * 60_000) run.warnings.push('Monitoring gap: missed schedule slots were coalesced into one catch-up run. Jobs may have aged out.');
          await this.runs.insertOne(run, { session });
          return 1;
        });
      } catch (error) { if (!duplicate(error)) throw error; }
    }
    return scheduled;
  }
  async claim(now: string): Promise<Run | null> {
    await this.runs.updateMany({ active: true, attempts: { $gte: 3 }, leaseUntil: { $lte: now } }, { $set: { active: false, status: 'failed', leaseToken: null, leaseUntil: null, error: 'Retry limit reached after interrupted attempts' } });
    return this.runs.findOneAndUpdate({ active: true, attempts: { $lt: 3 }, availableAt: { $lte: now }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { $set: { status: 'running', leaseToken: randomUUID(), leaseUntil: new Date(Date.parse(now) + leaseMs).toISOString() }, $inc: { attempts: 1 } },
      { sort: { requestedAt: 1 }, returnDocument: 'after' });
  }
  async fail(run: Run, now: string): Promise<void> {
    await this.runs.updateOne({ _id: run._id, active: true, leaseToken: run.leaseToken }, { $set: { status: run.attempts >= 3 ? 'failed' : 'pending', active: run.attempts < 3,
      availableAt: new Date(Date.parse(now) + retryDelay(run.attempts)).toISOString(), leaseToken: null, leaseUntil: null, error: 'Processing failed; retry is bounded. Check local diagnostics.' } });
  }
  async cancel(id: string): Promise<Run | null> {
    return this.runs.findOneAndUpdate({ _id: id, active: true }, { $set: { active: false, status: 'cancelled', leaseToken: null, leaseUntil: null } }, { returnDocument: 'after' });
  }
  async assertRunLease(run: Run, now: string): Promise<void> {
    if (!await this.runs.findOne({ _id: run._id, active: true, status: 'running', leaseToken: run.leaseToken, leaseUntil: { $gt: now } }, { projection: { _id: 1 } })) throw new LeaseError('Run cancelled or lease lost');
  }
  async saveProgress(run: Run, progress: SourceProgress, now: string): Promise<void> {
    const result = await this.runs.updateOne({ _id: run._id, active: true, status: 'running', leaseToken: run.leaseToken, leaseUntil: { $gt: now } },
      { $set: { [`sourceProgress.$[source]`]: progress } }, { arrayFilters: [{ 'source.sourceId': progress.sourceId }] });
    if (!result.matchedCount) throw new LeaseError('Progress lease lost');
  }
  async saveDiscovery(run: Run, fixture: Fixture, now: string): Promise<void> {
    validateFixture(run.profile, fixture);
    const result = await this.runs.updateOne({ _id: run._id, active: true, status: 'running', leaseToken: run.leaseToken, leaseUntil: { $gt: now } }, { $set: { fixture } });
    if (!result.matchedCount) throw new LeaseError('Discovery lease lost');
  }
  async discoveryCheckpoints(profile: Profile): Promise<Record<string, DiscoveryCheckpoint>> {
    const result: Record<string, DiscoveryCheckpoint> = {};
    for (const source of profile.sources.filter(source => source.live)) {
      const configurationHash = sourceConfigurationHash(source);
      // State advances in the report transaction only; saved discovery from a failed/cancelled worker cannot advance it.
      const previous = await this.discoveryStates.findOne({ _id: hash(JSON.stringify([profile._id, source.id])), 'checkpoint.configurationHash': configurationHash });
      const checkpoint = previous?.checkpoint;
      if (checkpoint) result[source.id] = checkpoint;
    }
    return result;
  }
  async estimate(profile: Profile): Promise<{ status: string; sampleCount: number; sourceSeconds?: { sourceId: string; min: number; max: number }[]; activeQueue: number }> {
    const history = await this.runs.find({ profileId: profile._id, 'fixture.kind': 'employer-direct-live', status: { $in: ['completed', 'partial'] } }, { projection: { sourceProgress: 1, profile: 1 } }).sort({ completedAt: -1 }).limit(20).toArray();
    const samples = profile.sources.map(source => {
      const values = history.filter(run => JSON.stringify(run.profile.sources) === JSON.stringify(profile.sources)).flatMap(run => run.sourceProgress ?? [])
        .filter(progress => progress.sourceId === source.id && progress.status === 'partial' && progress.requests > 0).map(progress => progress.elapsedMs / 1000);
      return { sourceId: source.id, values };
    });
    const activeQueue = await this.runs.countDocuments({ active: true });
    if (samples.some(sample => !sample.values.length)) return { status: 'not-enough-live-source-history', sampleCount: 0, activeQueue };
    return { status: 'observed-source-duration-range-not-a-guaranteed-ETA', sampleCount: Math.min(...samples.map(sample => sample.values.length)),
      sourceSeconds: samples.map(sample => ({ sourceId: sample.sourceId, min: Math.min(...sample.values), max: Math.max(...sample.values) })), activeQueue };
  }
  async commit(run: Run, now: string, failpoint?: FailurePoint): Promise<Report> {
    const report = await this.transaction(async session => {
      const current = await this.runs.findOne({ _id: run._id, active: true, status: 'running', leaseToken: run.leaseToken, leaseUntil: { $gt: now } }, { session });
      if (!current) throw new LeaseError('Run lease expired, cancelled or superseded');
      validateFixture(current.profile, current.fixture);
      const reportId = hash(`report:${run._id}`);
      const diagnostics = { unknownPostingTime: 0, tooOldOrFuture: 0, notMatching: 0 };
      let count = 0;
      const unique = new Set<string>();
      for (const batch of current.fixture.batches) {
        const source = current.profile.sources.find(source => source.id === batch.sourceId)!;
        const healthId = hash(JSON.stringify([current.profileId, source.id]));
        const previousHealth = await this.sourceHealth.findOne({ _id: healthId }, { session });
        const blocked = batch.status === 'blocked';
        await this.sourceHealth.updateOne({ _id: healthId }, { $set: { profileId: current.profileId, sourceId: source.id, status: batch.status,
          failures: blocked ? (previousHealth?.failures ?? 0) + 1 : 0, lastCheckedAt: now, lastSuccessfulAt: blocked ? previousHealth?.lastSuccessfulAt ?? null : now } }, { upsert: true, session });
        if ((blocked && previousHealth?.status !== 'blocked') || (!blocked && previousHealth?.status === 'blocked')) {
          const kind = blocked ? 'source-blocked' : 'source-recovered';
          await this.healthAlerts.insertOne({ _id: hash(`${run._id}:${source.id}:${kind}`), profileId: current.profileId, sourceId: source.id, runId: run._id, kind, createdAt: now,
            label: blocked ? 'Source blocked; coverage may be missing jobs' : 'Source readable again; recovery is not proof of complete coverage' }, { session });
        }
        if (batch.checkpoint) {
          if (source.live?.adapter !== batch.checkpoint.adapter || batch.checkpoint.configurationHash !== sourceConfigurationHash(source)) throw new InputError('Invalid discovery checkpoint');
          await this.discoveryStates.updateOne({ _id: hash(JSON.stringify([current.profileId, source.id])) },
            { $set: { profileId: current.profileId, sourceId: source.id, checkpoint: batch.checkpoint } }, { upsert: true, session });
        }
        for (const listing of batch.listings) {
          const canonical = canonicalJobId(current.profile, listing);
          if (unique.has(canonical)) continue;
          unique.add(canonical);
          const observationId = hash(`${current.profileId}:${canonical}`);
          const discovered = !await this.observations.findOne({ _id: observationId }, { session }) && matchesProfile(current.profile, listing);
          await this.observations.updateOne({ _id: observationId }, { $set: { listing, lastSeenAt: now, contentHash: contentHash(listing) },
            $setOnInsert: { profileId: current.profileId, canonicalJobId: canonical, firstSeenAt: now, ...(discovered ? { discoveredReportId: reportId, discoveryListing: listing } : {}) } }, { upsert: true, session });
          const decision = eligibility(current.profile, listing, current.referenceAt);
          if (decision !== 'eligible') { diagnostics[decision]++; continue; }
          if (await this.items.findOne({ profileId: current.profileId, canonicalJobId: canonical }, { session })) continue;
          await this.items.insertOne({ ...listing, _id: observationId, profileId: current.profileId, reportId, canonicalJobId: canonical,
            employer: source.employer, freshness: 'verified-publication', reportedAt: now }, { session });
          count++;
        }
        if (batch.status === 'complete') {
          const baselineId = hash(JSON.stringify([current.profileId, source.origin, source.careersPath]));
          await this.baselines.updateOne({ _id: baselineId }, { $setOnInsert: { profileId: current.profileId, sourceId: source.id, completedAt: now } }, { upsert: true, session });
        }
      }
      const result: Report = { _id: reportId, runId: current._id, profileId: current.profileId, profileRevision: current.profile.revision, referenceAt: current.referenceAt,
        createdAt: now, newJobCount: count, discoveredJobCount: await this.observations.countDocuments({ discoveredReportId: reportId }, { session }), warnings: current.warnings, sourceStatuses: current.fixture.batches.map(({ listings: _listings, checkpoint: _checkpoint, ...status }) => status), diagnostics, readAt: null };
      await this.reports.insertOne(result, { session });
      await this.outbox.insertOne({ _id: reportId, reportId, profileId: current.profileId, jobCount: count, status: 'pending', attempts: 0, availableAt: now, leaseToken: null, leaseUntil: null }, { session });
      const updated = await this.runs.updateOne({ _id: current._id, active: true, leaseToken: current.leaseToken }, { $set: { active: false,
        status: current.fixture.batches.every(batch => batch.status === 'complete') ? 'completed' : 'partial', completedAt: now, reportId, leaseToken: null, leaseUntil: null } }, { session });
      if (updated.modifiedCount !== 1) throw new LeaseError('Run changed during commit');
      await failpoint?.('beforeCommit');
      return result;
    });
    await failpoint?.('afterCommit');
    return report;
  }
  async claimDelivery(now: string): Promise<Outbox | null> {
    await this.outbox.updateMany({ attempts: { $gte: 5 }, status: 'sending', leaseUntil: { $lte: now } }, { $set: { status: 'failed', leaseToken: null, leaseUntil: null } });
    return this.outbox.findOneAndUpdate({ status: { $in: ['pending', 'sending'] }, attempts: { $lt: 5 }, availableAt: { $lte: now }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { $set: { status: 'sending', leaseToken: randomUUID(), leaseUntil: new Date(Date.parse(now) + leaseMs).toISOString() }, $inc: { attempts: 1 } }, { returnDocument: 'after', sort: { availableAt: 1 } });
  }
  async recordDelivery(item: Outbox, now: string): Promise<void> {
    // A real conditional write holds ownership through the local receipt commit;
    // checking a lease and then writing outside a transaction is not a fence.
    if (!item.leaseToken) throw new LeaseError('Local delivery lease is unavailable');
    await this.transaction(async session => {
      const held = await this.outbox.updateOne({ _id: item._id, reportId: item.reportId, profileId: item.profileId, status: 'sending', leaseToken: item.leaseToken,
        leaseUntil: { $gt: now } }, { $set: { leaseUntil: new Date(Date.parse(now) + leaseMs).toISOString() } }, { session });
      if (!held.matchedCount) throw new LeaseError('Local delivery lease changed or expired');
      await this.deliveries.updateOne({ _id: item.reportId }, { $setOnInsert: { reportId: item.reportId, jobCount: item.jobCount, deliveredAt: now } }, { upsert: true, session });
    });
  }
  async finishDelivery(item: Outbox, now: string, success: boolean): Promise<void> {
    if (!item.leaseToken) return;
    await this.outbox.updateOne({ _id: item._id, leaseToken: item.leaseToken, status: 'sending', leaseUntil: { $gt: now } }, { $set: { status: success ? 'sent' : item.attempts >= 5 ? 'failed' : 'pending',
      leaseToken: null, leaseUntil: null, availableAt: new Date(Date.parse(now) + retryDelay(item.attempts)).toISOString() } });
  }
}