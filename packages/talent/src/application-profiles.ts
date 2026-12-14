import { randomUUID } from 'node:crypto';
import { MongoServerError, type ClientSession } from 'mongodb';
import { ConflictError, InputError } from '../../domain/src/index.js';
import type { Store } from '../../storage/src/index.js';
import { seal, unseal, type Sealed } from './index.js';
import { validateApplicationSelection, validateApplicationValues, type ApplicationValues } from './application.js';

interface StoredApplicationProfile { _id: string; revision: string; updatedAt: string; value: Sealed }
export class ApplicationProfiles {
  readonly rows;
  constructor(readonly store: Store, readonly token: string) { this.rows = store.db.collection<StoredApplicationProfile>('applicationProfiles'); }
  private context(profileId: string) { return `${profileId}:application-contact-v1`; }
  private async transaction(action: (session: ClientSession) => Promise<void>) {
    const session = this.store.client.startSession();
    try { await session.withTransaction(() => action(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10000 }); }
    catch (error) { if (error instanceof MongoServerError && error.code === 11000) throw new ConflictError('Application contact profile changed. Reload before retrying.'); throw error; }
    finally { await session.endSession(); }
  }
  async metadata(profileId: string) {
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId }, { projection: { revision: 1, updatedAt: 1 } });
    return { revision: row?.revision ?? null, updatedAt: row?.updatedAt ?? null };
  }
  async read(profileId: string) {
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId });
    if (!row) return { fields: null, revision: null, updatedAt: null };
    let fields: ApplicationValues;
    try { fields = validateApplicationValues(unseal<unknown>(row.value, this.token, this.context(profileId))); }
    catch { throw new InputError('Cannot read saved application contacts. Restore the original owner token or explicitly delete and re-enter them.'); }
    return { fields, revision: row.revision, updatedAt: row.updatedAt };
  }
  async selected(profileId: string, selection: unknown, expectedRevision: string, confirmed: boolean) {
    if (confirmed !== true || typeof expectedRevision !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(expectedRevision)) throw new InputError('Confirm selected contact disclosure using the current saved revision.');
    let names;
    try { names = validateApplicationSelection(selection); } catch (error) { throw new InputError((error as Error).message); }
    await this.store.profile(profileId); const row = await this.rows.findOne({ _id: profileId });
    if (!row || row.revision !== expectedRevision) throw new ConflictError('Saved application contacts changed or were deleted. Reload before reviewing.');
    let fields: ApplicationValues;
    try { fields = validateApplicationValues(unseal<unknown>(row.value, this.token, this.context(profileId))); }
    catch { throw new InputError('Cannot read saved application contacts. Restore the original owner token or explicitly delete and re-enter them.'); }
    const selected: ApplicationValues = {};
    for (const name of names) {
      const value = fields[name]; if (!value) throw new InputError('A selected contact field has no saved value. Change the selection or edit your saved contacts.');
      selected[name] = value;
    }
    // One immutable row binds the values to its revision. Later edits/cancellation
    // cannot recall a response already dispatched; clients fence late results.
    return { fields: selected, revision: row.revision, updatedAt: row.updatedAt };
  }
  async save(profileId: string, input: unknown, confirmed: boolean, expectedRevision: string | null, now: string) {
    await this.store.profile(profileId);
    if (confirmed !== true) throw new InputError('Explicitly confirm these contact fields before saving.');
    let fields: ApplicationValues;
    try { fields = validateApplicationValues(input); } catch (error) { throw new InputError((error as Error).message); }
    const revision = randomUUID();
    await this.transaction(async session => {
      const row = await this.rows.findOne({ _id: profileId }, { session });
      if ((row?.revision ?? null) !== expectedRevision) throw new ConflictError('Application contact profile changed. Your draft was not saved; reload before retrying.');
      // Even an owner with metadata must explicitly delete unreadable contacts,
      // not silently replace data encrypted with a different token/context.
      if (row) {
        try { validateApplicationValues(unseal<unknown>(row.value, this.token, this.context(profileId))); }
        catch { throw new InputError('Cannot read saved application contacts. Restore the original owner token or explicitly delete and re-enter them.'); }
      }
      await this.rows.replaceOne({ _id: profileId }, { revision, updatedAt: now, value: seal(fields, this.token, this.context(profileId)) }, { upsert: true, session });
    });
    return { fields, revision, updatedAt: now };
  }
  async delete(profileId: string, expectedRevision: string | null) {
    await this.store.profile(profileId);
    await this.transaction(async session => {
      const row = await this.rows.findOne({ _id: profileId }, { session });
      if ((row?.revision ?? null) !== expectedRevision) throw new ConflictError('Application contact profile changed. Reload before deleting.');
      await this.rows.deleteOne({ _id: profileId }, { session });
    });
    return { deleted: true };
  }
}