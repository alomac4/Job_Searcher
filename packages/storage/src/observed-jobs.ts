import { ConflictError, MissingError } from '../../domain/src/index.js';
import { OWNER_PAGE_BYTES, reportId } from './owner-reports.js';
import type { Store } from './index.js';
import { jobTitleQuery } from './job-query.js';

/** Traversable current observations, not immutable report evidence or a snapshot
 * across rescans. Whole records only, with no contact/resume data. */
export async function observedJobs(store: Store, profileId: string, before?: string, title = '') {
  await store.profile(reportId(profileId)); if (before !== undefined) reportId(before);
  const { query, filter } = jobTitleQuery(title);
  const anchor = before ? await store.observations.findOne({ profileId, ...filter, _id: before }) : null;
  if (before && !anchor) throw new MissingError('Observation cursor does not belong to this profile.');
  const rows = await store.observations.find({ profileId, ...filter, ...(anchor ? { $or: [{ lastSeenAt: { $lt: anchor.lastSeenAt } }, { lastSeenAt: anchor.lastSeenAt, _id: { $lt: anchor._id } }] } : {}) },
    { projection: { discoveryListing: 0 } }).sort({ lastSeenAt: -1, _id: -1 }).limit(21).maxTimeMS(5000).toArray();
  const observations: typeof rows = []; let nextCursor: string | null = null;
  for (const row of rows) {
    if (observations.length === 20 || Buffer.byteLength(JSON.stringify({ observations: [...observations, row], nextCursor: row._id })) > OWNER_PAGE_BYTES - 1024) {
      if (!observations.length) throw new ConflictError('A whole observed job exceeds this page budget. Nothing was shortened or skipped. Use the complete current-observations JSONL export.');
      nextCursor = observations.at(-1)!._id; break;
    }
    observations.push(row);
  }
  return { observations, nextCursor, query, limit: 20, label: 'Title search covers all stored observations for this profile. Current observations are not all verified matches or an atomic snapshot. Rescans can change ordering; restart from newest after a scan.' };
}

export async function* exportObservedJobs(store: Store, profileId: string) {
  await store.profile(reportId(profileId));
  yield `${JSON.stringify({ type: 'observed-jobs', profileId, label: 'All current stored observations, not an atomic snapshot, immutable report, verified matches, newly published jobs or delivery receipt. No title filter applied. Discovery snapshots are excluded.' })}\n`;
  const cursor = store.observations.find({ profileId }, { projection: { discoveryListing: 0 } }).sort({ lastSeenAt: -1, _id: -1 }).batchSize(10);
  try { for await (const observation of cursor) yield `${JSON.stringify({ type: 'observed-job', observation })}\n`; }
  finally { await cursor.close(); }
}