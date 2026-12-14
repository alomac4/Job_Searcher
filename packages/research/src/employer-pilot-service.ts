import { ConflictError, InputError, hash } from '../../domain/src/index.js';
import type { Store } from '../../storage/src/index.js';
import type { TransportHooks } from '../../source-adapters/src/transport.js';
import { runEmployerPilot, pilotSource, type EmployerPilot, type PilotRequest, type PilotResult } from './employer-pilot.js';

interface SavedPilot {
  _id: string; profileId: string; employer: EmployerPilot; startedAt: string; finishedAt?: string;
  status: 'running' | 'observed' | 'blocked' | 'failed'; requests: PilotRequest[]; result?: PilotResult;
  label: string;
}
const duplicate = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
export class EmployerPilotService {
  readonly pilots;
  readonly locks;
  constructor(private readonly store: Store, private readonly hooks: TransportHooks = {}) {
    this.pilots = store.db.collection<SavedPilot>('employerPilots');
    this.locks = store.db.collection<{ _id: string; pilotId: string; startedAt: string }>('employerPilotLocks');
  }
  async list(profileId: string) {
    await this.store.profile(profileId);
    return { pilots: await this.pilots.find({ profileId }, { projection: { 'result.passes': 0 } }).sort({ startedAt: -1, _id: -1 }).limit(10).toArray(),
      label: 'Latest ten bounded pilot attempts. Saved observations only; loading this panel never contacts an employer. An interrupted pilot is not automatically resumed.' };
  }
  async run(profileId: string, employer: EmployerPilot, consent: boolean, key: string) {
    if (!consent || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(key)) throw new InputError('Explicit public GET consent and a bounded request key are required.');
    pilotSource(employer); await this.store.profile(profileId);
    const id = hash(JSON.stringify([profileId, key]));
    const previous = await this.pilots.findOne({ _id: id }, { projection: { 'result.passes': 0 } });
    if (previous) {
      if (previous.employer !== employer) throw new ConflictError('Request key already belongs to another employer.');
      return previous;
    }
    const startedAt = new Date().toISOString();
    try { await this.locks.insertOne({ _id: 'public-employer-pilot', pilotId: id, startedAt }); }
    catch (error) { if (duplicate(error)) throw new ConflictError('Another employer pilot is running or interrupted. No automatic takeover or extra requests.'); throw error; }
    let inserted = false;
    try {
      const raced = await this.pilots.findOne({ _id: id }, { projection: { 'result.passes': 0 } });
      if (raced) {
        if (raced.employer !== employer) throw new ConflictError('Request key already belongs to another employer.');
        return raced;
      }
      await this.pilots.insertOne({ _id: id, profileId, employer, startedAt, status: 'running', requests: [],
        label: 'Explicit bounded pilot only; no candidate approvals, matching, resume or schedules changed.' });
      inserted = true;
      const result = await runEmployerPilot(employer, true, this.hooks, async requests => {
        const saved = await this.pilots.updateOne({ _id: id, status: 'running' }, { $set: { requests: [...requests] } });
        if (!saved.matchedCount) throw new ConflictError('Pilot audit record changed.');
      });
      const saved = await this.pilots.updateOne({ _id: id, status: 'running' }, { $set: { status: result.status, result, finishedAt: result.finishedAt } });
      if (!saved.matchedCount) throw new ConflictError('Pilot result record changed; no repeat dispatch.');
      return await this.pilots.findOne({ _id: id }, { projection: { 'result.passes': 0 } });
    } catch (error) {
      if (inserted) await this.pilots.updateOne({ _id: id, status: 'running' }, { $set: { status: 'failed', finishedAt: new Date().toISOString(), label: 'Pilot failed; retained audit is not complete coverage. No automatic retry.' } });
      throw error;
    } finally { await this.locks.deleteOne({ _id: 'public-employer-pilot', pilotId: id }); }
  }
}