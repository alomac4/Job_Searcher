import { InputError, hash, type Fixture, type Listing, type Profile, type Source } from '../../domain/src/index.js';
import { discoverLive } from '../../source-adapters/src/index.js';
import { approvedDestination, dispatchPublicGet, publicAddress, type TransportHooks } from '../../source-adapters/src/transport.js';
import { isIP } from 'node:net';

export const EMPLOYER_PILOTS = ['amazon', 'siemens'] as const;
export type EmployerPilot = typeof EMPLOYER_PILOTS[number];
export const PILOT_LIMITS = { maxRequests: 10, maxBytes: 10_000_000, maxPasses: 2 } as const;
export interface PilotRequest { url: string; attemptedAt: string; status: number | null; bytes: number; contentHash: string | null; outcome: 'attempting' | 'received' | 'failed' }
export interface PilotJobReview {
  employerJobId: string; sourceUrl: string; title: string; role: 'title-term-match' | 'unknown';
  country: 'US-location-advertised' | 'unknown'; remote: 'US-remote-advertised' | 'unknown';
  freshness: 'timestamp-available' | 'date-only-or-unknown'; evidence: string[];
}
export interface PilotResult {
  employer: EmployerPilot; origin: string; startedAt: string; finishedAt: string;
  limits: typeof PILOT_LIMITS; requests: PilotRequest[]; receivedBytes: number; passes: Fixture[];
  reviews: PilotJobReview[]; duplicateObservations: number; status: 'observed' | 'blocked'; label: string;
}
export function pilotSource(employer: EmployerPilot): Source {
  if (employer === 'amazon') return {
    id: 'amazon', employer: 'Amazon', origin: 'https://www.amazon.jobs', careersPath: '/en',
    ownershipEvidence: 'Owner-authorized bounded public Amazon careers pilot; not blanket origin approval for monitoring.', approved: true,
    live: { adapter: 'amazon-json', entryUrl: 'https://www.amazon.jobs/en/search.json?base_query=software+engineer&normalized_country_code%5B%5D=USA&offset=0&result_limit=10&sort=recent', paths: ['/en/search.json'] }
  };
  if (employer === 'siemens') return {
    id: 'siemens', employer: 'Siemens', origin: 'https://jobs.siemens.com', careersPath: '/en_US/externaljobs',
    ownershipEvidence: 'Owner-authorized bounded public Siemens careers pilot; not blanket origin approval for monitoring.', approved: true,
    live: { adapter: 'siemens-static', entryUrl: 'https://jobs.siemens.com/en_US/externaljobs/SearchJobs/?folderOffset=0', paths: ['/en_US/externaljobs/SearchJobs', '/en_US/externaljobs/JobDetail'] }
  };
  throw new InputError('Only the named Amazon and Siemens employer pilots are approved.');
}
export function reviewPilotJob(job: Listing): PilotJobReview {
  const locations = job.locations ?? [{ country: job.country, location: job.location }];
  const us = (country: string) => /^(?:US|USA|United States|United States of America)$/i.test(country.trim());
  const country = locations.some(location => us(location.country));
  // US office presence or the word "remote" in free text never proves remote-country eligibility.
  const remote = job.workMode === 'remote' && !!job.remoteEligibility?.countries.some(us);
  return {
    employerJobId: job.employerJobId, sourceUrl: job.sourceUrl, title: job.title,
    role: /\b(?:software|developer|engineer)\b/i.test(job.title) ? 'title-term-match' : 'unknown',
    country: country ? 'US-location-advertised' : 'unknown', remote: remote ? 'US-remote-advertised' : 'unknown',
    freshness: job.postedAt ? 'timestamp-available' : 'date-only-or-unknown',
    evidence: [job.title, ...(country ? ['Parsed employer location fields advertise a US location; not independently verified workplace coordinates.'] : []),
      ...(remote ? [job.remoteEligibility!.evidence] : []), ...(job.publicationEvidence ? [job.publicationEvidence] : [])]
  };
}
export async function runEmployerPilot(employer: EmployerPilot, consent: boolean, hooks: TransportHooks = {},
  audit: (requests: readonly PilotRequest[]) => Promise<void> = async () => {}): Promise<PilotResult> {
  if (!consent) throw new InputError('Explicit consent to the named bounded public GET pilot is required.');
  const source = pilotSource(employer); const startedAt = new Date().toISOString();
  const requests: PilotRequest[] = []; let receivedBytes = 0; const passes: Fixture[] = [];
  let persistenceFailed = false;
  let halted = false;
  const persist = async () => {
    try { await audit(structuredClone(requests)); } catch { persistenceFailed = true; throw new InputError('Pilot audit unavailable; further requests stopped.'); }
  };
  const transport: TransportHooks = {
    ...hooks,
    beforeRequest: async () => {
      if (halted || persistenceFailed || requests.length >= PILOT_LIMITS.maxRequests || receivedBytes >= PILOT_LIMITS.maxBytes) throw new InputError('Pilot request/byte budget exhausted, halted or audit unavailable.');
      await hooks.beforeRequest?.();
    },
    dispatch: async (url, address, signal) => {
      approvedDestination(source, url.href);
      if (url.origin !== source.origin || !publicAddress(address.address) || isIP(address.address) !== address.family) throw new InputError('Pilot destination refused.');
      if (halted || persistenceFailed || requests.length >= PILOT_LIMITS.maxRequests || receivedBytes >= PILOT_LIMITS.maxBytes) throw new InputError('Pilot budget exhausted, halted or audit unavailable.');
      const row: PilotRequest = { url: url.href, attemptedAt: new Date().toISOString(), status: null, bytes: 0, contentHash: null, outcome: 'attempting' };
      requests.push(row); await persist(); signal.throwIfAborted();
      try {
        const response = await (hooks.dispatch ? hooks.dispatch(url, address, signal)
          : dispatchPublicGet(url, address, signal, PILOT_LIMITS.maxBytes - receivedBytes));
        row.status = response.status; row.bytes = Buffer.byteLength(response.body); receivedBytes += row.bytes;
        row.contentHash = hash(response.body); row.outcome = 'received'; await persist();
        // Access controls, redirects and unsupported responses terminate the
        // whole pilot, not merely one detail URL inside an adapter's queue.
        if (response.status !== 200 || !/^(?:text\/html|application\/(?:json|ld\+json))(?:;|$)/i.test(response.headers['content-type'] ?? '')
          || response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') halted = true;
        if (receivedBytes > PILOT_LIMITS.maxBytes) throw new InputError('Pilot byte budget exhausted.');
        return response;
      } catch (error) { halted = true; if (row.outcome === 'attempting') row.outcome = 'failed'; await persist(); throw error; }
    }
  };
  const profile: Profile = { _id: `public-pilot-${employer}`, revision: 1, createdAt: startedAt, nextRunAt: null,
    name: 'Explicit public employer pilot, not a saved monitoring profile', titles: ['software', 'developer', 'engineer'], locations: [], country: 'US', includeRemote: true,
    requiredKeywords: [], excludedKeywords: [], sources: [source], schedule: { enabled: false, intervalMinutes: null } };
  for (let pass = 0; pass < PILOT_LIMITS.maxPasses && requests.length < PILOT_LIMITS.maxRequests && !persistenceFailed && !halted; pass++) {
    const previous = passes.at(-1)?.batches[0]?.checkpoint;
    const result = await discoverLive(profile, transport, undefined, previous ? { [source.id]: previous } : {});
    passes.push(result);
    // No new run after access denial, redirect rejection or unsupported/invalid content.
    if (!result.batches[0]?.listings.length || result.batches[0]?.coverage?.enumeration === 'blocked') break;
  }
  if (persistenceFailed) throw new InputError('Pilot audit unavailable; no successful pilot result.');
  const observations = passes.flatMap(pass => pass.batches.flatMap(batch => batch.listings));
  const jobs = new Map(observations.map(job => [job.employerJobId, job]));
  return { employer, origin: source.origin, startedAt, finishedAt: new Date().toISOString(), limits: PILOT_LIMITS,
    requests, receivedBytes, passes, reviews: [...jobs.values()].map(reviewPilotJob), duplicateObservations: observations.length - jobs.size,
    status: jobs.size ? 'observed' : 'blocked',
    label: 'Bounded public employer observations only. Title matching and advertised locations are not qualification, current hiring guarantees, US-remote coverage or three-hour publication proof. No saved profile, approval, application, resume, model or schedule changed.' };
}