import { createHash } from 'node:crypto';
import { wallClockNext } from './scheduling.js';
import { validateArea, type SearchArea } from '../../geography/src/index.js';
import { explainLocation, type JobLocation } from './locations.js';
export { explainLocation } from './locations.js';

export class InputError extends Error {}
export class ConflictError extends Error {}
export class MissingError extends Error {}
export class LeaseError extends Error {}

export interface Source {
  id: string;
  employer: string;
  origin: string;
  careersPath: string;
  ownershipEvidence: string;
  approved: true;
  live?: { adapter: 'structured-html' | 'amazon-static' | 'siemens-static' | 'amazon-json' | 'browser-html'; entryUrl: string; paths: string[]; partitions?: string[]; resources?: string[] };
}
export interface Schedule { enabled: boolean; intervalMinutes: number | null; wallClock?: { timezone: string; times: string[] } }
export interface ProfileInput {
  name: string;
  titles: string[];
  locations: string[];
  country: string;
  includeRemote: boolean;
  requiredKeywords: string[];
  excludedKeywords: string[];
  sources: Source[];
  schedule: Schedule;
  searchArea?: SearchArea;
}
export interface Profile extends ProfileInput {
  _id: string;
  revision: number;
  nextRunAt: string | null;
  createdAt: string;
}
export interface Listing {
  sourceId: string;
  employerJobId: string;
  sourceUrl: string;
  title: string;
  description: string;
  location: string;
  country: string;
  workMode: 'remote' | 'hybrid' | 'onsite' | 'unknown';
  locations?: JobLocation[];
  locationArrangement?: 'alternatives' | 'required-all' | 'uncertain';
  locationArrangementEvidence?: string;
  remoteEligibility?: { countries: string[]; evidence: string };
  locationObservations?: string[];
  applyUrl: string;
  postedAt?: string;
  publicationEvidence?: string;
  publicationObservation?: { value: string; field: string; precision: 'date-only' | 'unverified' };
}
export interface DiscoveryCheckpoint {
  adapter: 'amazon-json' | 'structured-html' | 'amazon-static' | 'siemens-static' | 'browser-html'; configurationHash: string; nextOffset: number; seenIds: string[];
  expectedCount: number | null; pages: number; cycleComplete: boolean; warnings: string[];
  pendingUrls?: string[];
  visitedUrls?: string[];
  reconcileOffset?: number;
  partitionIndex?: number;
}
export interface SourceCoverage {
  scope: 'selected-query-not-entire-employer'; expectedCount: number | null; uniqueJobs: number; pages: number;
  enumeration: 'in-progress' | 'query-end-reached' | 'blocked' | 'result-window-limit'; rejectedRecords: number; warnings: string[];
}
export interface Batch {
  sourceId: string;
  status: 'complete' | 'partial' | 'blocked';
  listings: Listing[];
  reason?: string;
  elapsedMs?: number;
  requests?: number;
  coverage?: SourceCoverage;
  checkpoint?: DiscoveryCheckpoint;
}
export interface Fixture { kind: 'synthetic-employer-direct' | 'employer-direct-live'; batches: Batch[] }
export interface SourceProgress { sourceId: string; status: 'pending' | 'running' | Batch['status']; elapsedMs: number; requests: number; reason?: string; coverage?: SourceCoverage }
export interface Run {
  _id: string;
  profileId: string;
  profile: Profile;
  fixture: Fixture;
  idempotencyKey: string;
  active: boolean;
  status: 'pending' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  requestedAt: string;
  referenceAt: string;
  availableAt: string;
  attempts: number;
  warnings: string[];
  leaseToken: string | null;
  leaseUntil: string | null;
  completedAt?: string;
  reportId?: string;
  error?: string;
  sourceProgress?: SourceProgress[];
}
export interface ReportItem extends Listing {
  _id: string;
  profileId: string;
  reportId: string;
  canonicalJobId: string;
  employer: string;
  freshness: 'verified-publication';
  reportedAt: string;
}
export interface Report {
  _id: string;
  runId: string;
  profileId: string;
  profileRevision: number;
  referenceAt: string;
  createdAt: string;
  newJobCount: number;
  discoveredJobCount?: number;
  warnings: string[];
  sourceStatuses: Omit<Batch, 'listings' | 'checkpoint'>[];
  diagnostics: { unknownPostingTime: number; tooOldOrFuture: number; notMatching: number };
  readAt: string | null;
}
export interface Outbox {
  _id: string;
  reportId: string;
  profileId: string;
  jobCount: number;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  availableAt: string;
  leaseToken: string | null;
  leaseUntil: string | null;
  recoveryRevision?: number;
}

export const FRESHNESS_MS = 3 * 60 * 60 * 1000;
export const MAX_BATCH_LISTINGS = 200;
export function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function normalize(value: string): string { return value.trim().replace(/\s+/g, ' ').toLowerCase(); }
export function instant(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const numeric = Date.parse(value);
  if (!Number.isFinite(numeric)) return null;
  // Date.parse normalizes invalid calendar dates such as February 30; reject them.
  const datePart = value.slice(0, 10);
  const [year, month, day] = datePart.split('-').map(Number);
  if (!year || !month || !day || new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== datePart) return null;
  return numeric;
}
export function intervalNext(schedule: Schedule, now: string): string | null {
  if (schedule.wallClock) return wallClockNext(schedule, now);
  const minutes = schedule.intervalMinutes;
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10_080)) throw new InputError('Interval must be an integer from 1 to 10080 minutes');
  if (!schedule.enabled) return null;
  if (minutes === null) throw new InputError('An enabled schedule requires your chosen interval');
  const reference = instant(now);
  if (reference === null) throw new InputError('Invalid clock');
  return new Date(reference + minutes * 60_000).toISOString();
}
export function publicUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new InputError('Invalid URL'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.hash || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)
      || /^(?:\d+\.){3}\d+$/.test(host) || ['localhost', 'local', 'internal', 'test', 'invalid'].some(suffix => host === suffix || host.endsWith(`.${suffix}`))) {
    throw new InputError('Only credential-free public HTTPS hostname URLs are allowed');
  }
  return url;
}
const excludedHosts = ['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'handshake.com', 'joinhandshake.com', 'greenhouse.io', 'greenhouse.com', 'lever.co', 'myworkdayjobs.com', 'workdayjobs.com', 'workday.com', 'smartrecruiters.com', 'ashbyhq.com', 'bamboohr.com', 'icims.com', 'workable.com', 'successfactors.com', 'taleo.net', 'jobvite.com'];
export function employerOrigin(value: string): string {
  const url = publicUrl(value);
  if (url.pathname !== '/' || url.search) throw new InputError('Source origin must not contain a path or query');
  if (excludedHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw new InputError('Job boards, aggregators and external ATS sources are excluded');
  return url.origin;
}
export function assertEmployerPage(source: Source, value: string): string {
  const url = publicUrl(value);
  if (/%|\\/.test(url.pathname)) throw new InputError('Encoded or ambiguous career paths are not supported');
  const origin = employerOrigin(source.origin);
  const prefix = source.careersPath.replace(/\/$/, '');
  if (!source.approved || url.origin !== origin || (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) throw new InputError('Page is outside the approved employer career path');
  return url.toString();
}
/** Exact observed employer read-only JSON search contract; no arbitrary API/resource permissions. */
export function amazonJsonDestination(source: Source, value: string): URL {
  const url = new URL(assertEmployerPage(source, value));
  if (!['https://www.amazon.jobs', 'https://amazon.jobs'].includes(source.origin) || source.careersPath !== '/en'
    || !source.live?.paths.includes('/en/search.json') || url.pathname !== '/en/search.json') throw new InputError('Unsupported Amazon JSON origin/path');
  const allowed = new Set(['base_query', 'normalized_country_code[]', 'normalized_state_name[]', 'normalized_city_name[]', 'category[]', 'offset', 'result_limit', 'sort']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new InputError('Unsupported or duplicate Amazon query');
  const offset = url.searchParams.get('offset');
  if (!offset || !/^(?:0|[1-9]\d*)$/.test(offset) || Number(offset) > 9990 || Number(offset) % 10 !== 0
    || url.searchParams.get('result_limit') !== '10' || url.searchParams.get('sort') !== 'recent'
    || (url.searchParams.get('base_query')?.length ?? 0) > 200
    || (url.searchParams.has('normalized_country_code[]') && !/^[A-Z]{3}$/.test(url.searchParams.get('normalized_country_code[]')!))
    || ['normalized_state_name[]', 'normalized_city_name[]', 'category[]'].some(key => url.searchParams.has(key) && !/^[a-zA-Z0-9 .,&()_-]{1,100}$/.test(url.searchParams.get(key)!))) throw new InputError('Invalid Amazon JSON pagination/filter');
  return url;
}
export const sourceConfigurationHash = (source: Source): string => hash(JSON.stringify(source));
export function validateProfile(input: ProfileInput, now: string): void {
  intervalNext(input.schedule, now);
  if (input.searchArea) { try { validateArea(input.searchArea); } catch { throw new InputError('Invalid geographic search area'); } if (!input.searchArea.confirmed) throw new InputError('Search boundaries must be confirmed.'); }
  if (!input.name.trim() || !input.country.trim() || !input.titles.some(title => title.trim()) || (!input.includeRemote && !input.locations.some(location => location.trim()))) throw new InputError('Provide a name, country, title and location (or enable remote)');
  if (input.sources.length < 1 || input.sources.length > 20) throw new InputError('Choose 1 to 20 approved employer sources');
  const ids = new Set<string>();
  for (const source of input.sources) {
    employerOrigin(source.origin);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(source.id) || ids.has(source.id)) throw new InputError('Source IDs must be unique safe identifiers');
    ids.add(source.id);
    if (!source.employer.trim() || !source.ownershipEvidence.trim() || !source.approved || !/^\/[a-zA-Z0-9/_-]*$/.test(source.careersPath)) throw new InputError('Explicit employer approval, evidence and a safe careers path are required');
    if (source.live) {
      const prefix = source.careersPath.replace(/\/$/, '');
      if (!['structured-html', 'amazon-static', 'siemens-static', 'amazon-json', 'browser-html'].includes(source.live.adapter)) throw new InputError('Unsupported live adapter');
      if (source.live.paths.length < 1 || source.live.paths.length > 10
        || source.live.paths.some(path => !(source.live!.adapter === 'amazon-json' && path === '/en/search.json') && (!/^\/[a-zA-Z0-9/_-]+$/.test(path) || (path !== prefix && !path.startsWith(`${prefix}/`))))) throw new InputError('Approve 1 to 10 explicit paths within the employer career path');
      assertEmployerPage(source, source.live.entryUrl);
      if (!source.live.paths.some(path => new URL(source.live!.entryUrl).pathname === path || new URL(source.live!.entryUrl).pathname.startsWith(`${path}/`))) throw new InputError('Entry page is outside approved live paths');
      if (source.live.adapter === 'amazon-static' && !['https://www.amazon.jobs', 'https://amazon.jobs'].includes(source.origin)) throw new InputError('Amazon adapter requires the exact approved Amazon Jobs origin');
      if (source.live.adapter === 'amazon-json') {
        const entry = amazonJsonDestination(source, source.live.entryUrl);
        if (entry.searchParams.get('offset') !== '0' || source.live.paths.some(path => path !== '/en/search.json')) throw new InputError('Amazon JSON source must start at zero with only its exact data path');
        if (source.live.partitions) {
          if (!source.live.partitions.length || source.live.partitions.length > 20 || new Set(source.live.partitions).size !== source.live.partitions.length) throw new InputError('Approve 1 to 20 distinct selected-query partitions');
          for (const value of source.live.partitions) {
            const partition = amazonJsonDestination(source, value);
            if (partition.searchParams.get('offset') !== '0' || partition.searchParams.get('base_query') !== entry.searchParams.get('base_query')
              || partition.searchParams.get('normalized_country_code[]') !== entry.searchParams.get('normalized_country_code[]')) throw new InputError('Partitions must retain the selected query and country and start at zero');
          }
        }
      }
      if (source.live.partitions && source.live.adapter !== 'amazon-json') throw new InputError('Partitions require an observed Amazon JSON query');
      if (source.live.resources) {
        if (source.live.adapter !== 'browser-html' || source.live.resources.length > 30 || new Set(source.live.resources).size !== source.live.resources.length) throw new InputError('Approve at most 30 exact browser resource URLs');
        const employerHost = new URL(source.origin).hostname.replace(/^www\./, '');
        for (const value of source.live.resources) {
          const resource = publicUrl(value); employerOrigin(resource.origin);
          if ((resource.hostname !== employerHost && !resource.hostname.endsWith(`.${employerHost}`)) || /%|\\/.test(resource.pathname)
            || /\/(?:apply|application|login|auth|account|subscription)(?:\/|$)/i.test(resource.pathname)) throw new InputError('Browser resources must be exact employer-domain public assets/data, never authentication or application routes');
        }
      }
      if (source.live.adapter === 'siemens-static' && (source.origin !== 'https://jobs.siemens.com' || source.careersPath !== '/en_US/externaljobs'
        || !/^\/en_US\/externaljobs\/(?:SearchJobs\/?|JobDetail\/\d+\/?)$/.test(new URL(source.live.entryUrl).pathname))) throw new InputError('Siemens adapter requires Siemens career search/detail pages');
    }
  }
}
export function validateFixture(profile: Profile, fixture: Fixture): void {
  if (!['synthetic-employer-direct', 'employer-direct-live'].includes(fixture.kind) || fixture.batches.length !== profile.sources.length) throw new InputError('A batch is required for every selected source');
  if (fixture.batches.reduce((sum, batch) => sum + batch.listings.length, 0) > MAX_BATCH_LISTINGS) throw new InputError('M1 imports are bounded to 200 total listings per run');
  const ids = new Set<string>();
  for (const batch of fixture.batches) {
    const source = profile.sources.find(item => item.id === batch.sourceId);
    if (!source || ids.has(batch.sourceId) || !['complete', 'partial', 'blocked'].includes(batch.status) || batch.listings.length > MAX_BATCH_LISTINGS) throw new InputError('Invalid source batches');
    ids.add(batch.sourceId);
    if (batch.status === 'blocked' && batch.listings.length) throw new InputError('Blocked sources cannot supply listings');
    const jobs = new Map<string, string>();
    for (const listing of batch.listings) {
      if (listing.sourceId !== batch.sourceId || !listing.employerJobId.trim() || !listing.title.trim() || !listing.description.trim()) throw new InputError('Incomplete listing');
      assertEmployerPage(source, listing.sourceUrl);
      publicUrl(listing.applyUrl); // Syntax check only: never request an external application URL.
      if (listing.locations && (!listing.locations.length || listing.locations.length > 50 || listing.locations.some(item => !item.location.trim() || !item.country.trim()
        || item.location.length > 200 || item.country.length > 100))) throw new InputError('Invalid listing locations');
      if (listing.locationArrangement && !['alternatives', 'required-all', 'uncertain'].includes(listing.locationArrangement)) throw new InputError('Invalid location arrangement');
      if (listing.locationArrangementEvidence !== undefined && (!listing.locationArrangementEvidence.trim() || listing.locationArrangementEvidence.length > 2000)) throw new InputError('Invalid location arrangement evidence');
      for (const item of listing.locations ?? []) {
        if (item.coordinates && (!Array.isArray(item.coordinates) || item.coordinates.length !== 2 || !item.coordinates.every(Number.isFinite) || Math.abs(item.coordinates[0]) > 180 || Math.abs(item.coordinates[1]) > 85)) throw new InputError('Invalid site coordinates');
        if (item.precision && !['site', 'city'].includes(item.precision) || item.evidence !== undefined && (!item.evidence.trim() || item.evidence.length > 2000)) throw new InputError('Invalid location precision/evidence');
      }
      if (listing.remoteEligibility && (!listing.remoteEligibility.countries.length || listing.remoteEligibility.countries.length > 100 || listing.remoteEligibility.countries.some(c => !c.trim() || c.length > 100) || !listing.remoteEligibility.evidence.trim() || listing.remoteEligibility.evidence.length > 2000)) throw new InputError('Invalid remote eligibility evidence');
      if (listing.locationObservations && (!listing.locationObservations.length || listing.locationObservations.length > 50 || listing.locationObservations.some(value => !value.trim() || value.length > 200))) throw new InputError('Invalid observed locations');
      const key = canonicalJobId(profile, listing);
      const content = JSON.stringify(listing);
      if (jobs.has(key) && jobs.get(key) !== content) throw new InputError('Conflicting duplicate job IDs in the same import');
      jobs.set(key, content);
    }
  }
}
export function scheduleWarnings(profile: Profile): string[] {
  if (profile.schedule.enabled && profile.schedule.wallClock) return ['Wall-clock slots can leave gaps longer than the three-hour publication window. Sleeping PCs and skipped DST slots cannot guarantee continuous coverage.'];
  return profile.schedule.enabled && (profile.schedule.intervalMinutes ?? 0) > 180
    ? ['Your chosen interval is longer than the publication freshness window. Jobs can age out between scans; continuous coverage is not guaranteed.'] : [];
}
export function canonicalJobId(profile: Profile, listing: Listing): string {
  const source = profile.sources.find(item => item.id === listing.sourceId);
  if (!source) throw new InputError('Unknown source');
  return hash(JSON.stringify([source.origin, source.careersPath, listing.employerJobId.trim()]));
}
export function contentHash(listing: Listing): string {
  return hash([listing.title, listing.description, listing.location, listing.country, listing.workMode,
    ...(listing.locations ? [JSON.stringify(listing.locations)] : []), ...(listing.locationObservations ? [JSON.stringify(listing.locationObservations)] : []),
    ...(listing.locationArrangement ? [listing.locationArrangement, listing.locationArrangementEvidence ?? ''] : []), ...(listing.remoteEligibility ? [JSON.stringify(listing.remoteEligibility)] : [])].map(normalize).join('\u0000'));
}
export function eligibility(profile: Profile, listing: Listing, referenceAt: string): 'eligible' | 'unknownPostingTime' | 'tooOldOrFuture' | 'notMatching' {
  const posted = listing.postedAt ? instant(listing.postedAt) : null;
  const reference = instant(referenceAt);
  if (reference === null) throw new InputError('Invalid run clock');
  if (posted === null || !listing.publicationEvidence?.trim()) return 'unknownPostingTime';
  if (posted > reference || posted < reference - FRESHNESS_MS) return 'tooOldOrFuture';
  return matchesProfile(profile, listing) ? 'eligible' : 'notMatching';
}
export function matchesProfile(profile: Profile, listing: Listing): boolean {
  const title = normalize(listing.title);
  const text = normalize(`${listing.title} ${listing.description}`);
  const matchingLocation = explainLocation(profile, listing).status === 'matching';
  if (!matchingLocation
      || !profile.titles.some(value => title.includes(normalize(value))) || !profile.requiredKeywords.every(value => text.includes(normalize(value)))
       || profile.excludedKeywords.some(value => text.includes(normalize(value)))) return false;
  return true;
}