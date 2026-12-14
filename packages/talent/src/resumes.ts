import { randomUUID } from 'node:crypto';
import { ConflictError, MissingError, hash } from '../../domain/src/index.js';
import type { Store } from '../../storage/src/index.js';
import { MongoServerError, type ClientSession } from 'mongodb';
import { seal, unseal, validateResume, type Resume, type Sealed } from './index.js';

export const RESUME_HISTORY_LIMIT = 10;
interface Revision { id: string; updatedAt: string; value: Sealed }
interface StoredResume { _id: string; value: Sealed; revision?: string; updatedAt?: string; history?: Revision[]; analysisFence?: string }
export class ResumeService {
  readonly rows;
  constructor(readonly store: Store, readonly token: string) { this.rows = store.db.collection<StoredResume>('resumes'); }
  private revision(row: StoredResume) { return row.revision ?? `legacy-${hash(JSON.stringify(row.value))}`; }
  private async transaction(action: (session: ClientSession) => Promise<void>) {
    const session = this.store.client.startSession();
    try { await session.withTransaction(() => action(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10000 }); }
    catch (error) { if (error instanceof MongoServerError && error.code === 11000) throw new ConflictError('Resume changed in another page. Reload the latest saved resume before retrying.'); throw error; }
    finally { await session.endSession(); }
  }
  async read(profileId: string) {
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId });
    return { resume: row ? unseal<Resume>(row.value, this.token, profileId) : null, revision: row ? this.revision(row) : null };
  }
  async revisions(profileId: string) {
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId });
    return { revision: row ? this.revision(row) : null, updatedAt: row?.updatedAt ?? null,
      revisions: (row?.history ?? []).map(r => ({ id: r.id, updatedAt: r.updatedAt })), historyLimit: RESUME_HISTORY_LIMIT };
  }
  async readRevision(profileId: string, revisionId: string) {
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId });
    const revision = row?.history?.find(r => r.id === revisionId); if (!revision) throw new MissingError('Resume revision not found or no longer retained.');
    return { resume: unseal<Resume>(revision.value, this.token, `${profileId}:revision:${revision.id}`), revision: revision.id };
  }
  async save(profileId: string, input: Omit<Resume, 'updatedAt'>, expectedRevision: string | null, now: string) {
    await this.store.profile(profileId); const resume: Resume = { text: input.text, confirmedSkills: [...input.confirmedSkills], useForMatching: input.useForMatching, updatedAt: now }; validateResume(resume);
    const revision = randomUUID();
    await this.transaction(async session => {
      const row = await this.rows.findOne({ _id: profileId }, { session });
      if ((row ? this.revision(row) : null) !== expectedRevision) throw new ConflictError('Resume changed in another page. Your draft is not saved; reload the latest saved resume before retrying.');
      const history = [...(row?.history ?? [])];
      if (row) {
        const previous = unseal<Resume>(row.value, this.token, profileId); const id = this.revision(row);
        history.unshift({ id, updatedAt: previous.updatedAt, value: seal(previous, this.token, `${profileId}:revision:${id}`) });
      }
      await this.rows.replaceOne({ _id: profileId }, { revision, updatedAt: now, value: seal(resume, this.token, profileId), history: history.slice(0, RESUME_HISTORY_LIMIT) }, { upsert: true, session });
    });
    return { resume, revision };
  }
  async delete(profileId: string, expectedRevision: string | null) {
    await this.store.profile(profileId);
    await this.transaction(async session => {
      const row = await this.rows.findOne({ _id: profileId }, { session });
      if ((row ? this.revision(row) : null) !== expectedRevision) throw new ConflictError('Resume changed in another page. Reload before deleting the saved resume and history.');
      await this.rows.deleteOne({ _id: profileId }, { session });
      // Older cache rows have no profile tag; remove them conservatively too.
      await this.store.db.collection('analysisCache').deleteMany({ $or: [{ profileId }, { profileId: { $exists: false } }] }, { session });
    });
    return { deleted: true, historyDeleted: true };
  }
  async cacheAnalysis(profileId: string, expectedRevision: string | null, key: string, value: unknown): Promise<boolean> {
    // Without a saved resume there is no durable row to fence against deletion.
    if (expectedRevision === null) return false;
    let stored = false;
    await this.transaction(async session => {
      stored = false;
      const row = await this.rows.findOne({ _id: profileId }, { session });
      if (!row || this.revision(row) !== expectedRevision) return;
      // A real write makes concurrent save/delete conflict and retry this check;
      // a snapshot read alone would allow the cache upsert after deletion.
      await this.rows.updateOne({ _id: profileId }, { $set: { analysisFence: randomUUID() } }, { session });
      await this.store.db.collection<{ _id: string; value: Sealed; profileId: string }>('analysisCache').replaceOne({ _id: key }, { value: seal(value, this.token, key), profileId }, { upsert: true, session });
      stored = true;
    });
    return stored;
  }
}
