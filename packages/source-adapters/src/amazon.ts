import { amazonJsonDestination, assertEmployerPage, sourceConfigurationHash, type DiscoveryCheckpoint, type Listing, type Source, type SourceCoverage } from '../../domain/src/index.js';
import { plainText } from './markup.js';
import { SafeTransport } from './transport.js';

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

export function parseAmazonPage(source: Source, body: string): { listings: Listing[]; hits: number; records: number; rejected: number } {
  if (Buffer.byteLength(body) > 2_000_000) throw new Error('Amazon JSON size limit');
  const root = object(JSON.parse(body));
  if (root.error !== null || !Number.isSafeInteger(root.hits) || (root.hits as number) < 0 || !Array.isArray(root.jobs) || root.jobs.length > 10) throw new Error('Unsupported Amazon search response');
  const listings: Listing[] = []; let rejected = 0;
  for (const value of root.jobs) {
    try {
      const job = object(value); const id = text(job.id_icims);
      if (!/^\d{1,20}$/.test(id)) throw new Error('Missing stable numeric job ID');
      const url = new URL(assertEmployerPage(source, new URL(text(job.job_path), source.origin).toString()));
      if (!new RegExp(`^/en/jobs/${id}(?:/[a-zA-Z0-9_-]+)?/?$`).test(url.pathname) || url.search) throw new Error('Conflicting job path/ID');
      const title = plainText(text(job.title));
      // Search tiles truncate description_short; description and both qualification sections are independent full fields.
      if (typeof job.description !== 'string' || typeof job.basic_qualifications !== 'string' || typeof job.preferred_qualifications !== 'string') throw new Error('Incomplete full description/qualifications');
      const description = [plainText(job.description), `Basic Qualifications\n${plainText(job.basic_qualifications)}`,
        `Preferred Qualifications\n${plainText(job.preferred_qualifications)}`].join('\n\n');
      if (!plainText(job.description) || !title || title.length > 500 || description.length > 30_000) throw new Error('Invalid description/title');
      if (!Array.isArray(job.locations) || !job.locations.length || job.locations.length > 50) throw new Error('Missing advertised locations');
      const modes: string[] = [];
      const locations = job.locations.map(raw => {
        const location = object(typeof raw === 'string' ? JSON.parse(raw) : raw);
        const city = text(location.city); const country = text(location.countryIso2a);
        const mode = text(location.type); modes.push(mode);
        const place = city || (mode === 'REMOTE' ? 'Remote' : '');
        if (!place || place.length > 200 || !/^[A-Z]{2}$/.test(country)) throw new Error('Ambiguous location');
        return { location: place, country };
      });
      const unique = [...new Map(locations.map(item => [JSON.stringify(item), item])).values()];
      const location = unique.map(item => item.location).join('; '); const country = [...new Set(unique.map(item => item.country))].join('; ');
      // Long combined summaries do not discard valid pairs; the authoritative locations array is retained in full.
      const summary = (value: string, limit: number) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
      const workMode: Listing['workMode'] = modes.every(mode => mode === 'REMOTE') ? 'remote' : modes.every(mode => mode === 'ONSITE') ? 'onsite'
        : modes.every(mode => ['ONSITE', 'REMOTE', 'HYBRID'].includes(mode)) ? 'hybrid' : 'unknown';
      const listing: Listing = { sourceId: source.id, employerJobId: id, sourceUrl: url.toString(), title, description,
        location: summary(location, 200), country: summary(country, 100), locations: unique, workMode, applyUrl: url.toString() };
      const posted = text(job.posted_date);
      if (posted && posted.length <= 200) listing.publicationObservation = { value: posted, field: 'Amazon search.posted_date', precision: 'unverified' };
      // posted_date is display text, not a verified offset-bearing instant. updated_time is explicitly not publication.
      listings.push(listing);
    } catch { rejected++; }
  }
  return { listings, hits: root.hits as number, records: root.jobs.length, rejected };
}

export async function extractAmazon(source: Source, transport: SafeTransport, prior?: DiscoveryCheckpoint, capacity = 80): Promise<{
  listings: Listing[]; reason: string; checkpoint: DiscoveryCheckpoint; coverage: SourceCoverage;
}> {
  if (capacity < 10) throw new Error('Insufficient remaining run capacity for a complete page');
  const configurationHash = sourceConfigurationHash(source);
  const partitions = source.live!.partitions ?? [source.live!.entryUrl];
  const nextPartition = prior?.configurationHash === configurationHash ? (prior.cycleComplete ? ((prior.partitionIndex ?? 0) + 1) % partitions.length : prior.partitionIndex ?? 0) : 0;
  const partitionIndex = nextPartition < partitions.length ? nextPartition : 0;
  const resume = prior?.adapter === 'amazon-json' && prior.configurationHash === configurationHash && !prior.cycleComplete
    && Number.isInteger(prior.nextOffset) && prior.nextOffset >= 0 && prior.nextOffset <= 9990 && prior.nextOffset % 10 === 0
    && prior.seenIds.length <= 10000;
  const checkpoint: DiscoveryCheckpoint = resume ? structuredClone(prior) : {
    adapter: 'amazon-json', configurationHash, nextOffset: 0, seenIds: [], expectedCount: null, pages: 0, cycleComplete: false, warnings: []
  };
  const seen = new Set(checkpoint.seenIds); const jobs = new Map<string, Listing>(); const conflicts = new Set<string>();
  const warn = (value: string) => { if (!checkpoint.warnings.includes(value)) checkpoint.warnings.push(value); };
  let enumeration: SourceCoverage['enumeration'] = 'in-progress'; let rejectedRecords = 0;
  const priorIds = new Set(resume ? prior.seenIds : []);
  let headDone = !resume || checkpoint.nextOffset === 0;
  let headOffset = 0; const continueHead = checkpoint.reconcileOffset ?? 0;
  for (let page = 0; page < Math.min(8, Math.floor(capacity / 10)); page++) {
    // Scan consecutive newest pages until overlap, not just ten records. Persist a
    // bounded reconciliation cursor under bursts; reserve half the pages for backfill.
    const headCheck = !headDone && page < 4;
    const url = amazonJsonDestination(source, partitions[partitionIndex]!); url.searchParams.set('offset', String(headCheck ? headOffset : checkpoint.nextOffset));
    let data: ReturnType<typeof parseAmazonPage>;
    try { data = parseAmazonPage(source, (await transport.get(url.toString())).body); }
    catch { enumeration = 'blocked'; warn('page-unavailable-or-invalid; cursor-not-advanced'); break; }
    if (checkpoint.expectedCount !== null && checkpoint.expectedCount !== data.hits) warn('result-count-changed-during-enumeration');
    checkpoint.expectedCount = data.hits;
    for (const job of data.listings) {
      if (seen.has(job.employerJobId) && !headCheck) warn('overlapping-job-ids; offset-pagination-can-shift');
      if (!seen.has(job.employerJobId) && seen.size >= 10000) { warn('tracked-id-cap-requires-query-partitioning'); rejectedRecords++; continue; }
      seen.add(job.employerJobId);
      if (conflicts.has(job.employerJobId)) continue;
      const previous = jobs.get(job.employerJobId);
      if (previous && JSON.stringify(previous) !== JSON.stringify(job)) {
        jobs.delete(job.employerJobId); conflicts.add(job.employerJobId); warn('conflicting-job-records'); rejectedRecords++; continue;
      }
      jobs.set(job.employerJobId, job);
    }
    rejectedRecords += data.rejected;
    if (data.rejected || conflicts.size || checkpoint.warnings.includes('tracked-id-cap-requires-query-partitioning')) { enumeration = 'blocked'; warn('invalid-records; cursor-not-advanced'); break; }
    checkpoint.pages++;
    if (headCheck) {
      if ((headOffset > 0 || continueHead === 0) && (data.listings.some(job => priorIds.has(job.employerJobId)) || headOffset + data.records >= data.hits)) {
        headDone = true; delete checkpoint.reconcileOffset;
      } else {
        headOffset = headOffset === 0 && continueHead > 0 ? continueHead : headOffset + 10;
        if (headOffset > 9990) { headDone = true; warn('reconciliation-window-requires-query-partitioning'); delete checkpoint.reconcileOffset; }
        else checkpoint.reconcileOffset = headOffset;
      }
      continue;
    }
    if (checkpoint.nextOffset + data.records >= data.hits) {
      checkpoint.cycleComplete = true; enumeration = 'query-end-reached';
      if (seen.size !== data.hits) warn('unique-job-count-does-not-match-source-count');
      break;
    }
    if (data.records !== 10) { enumeration = 'blocked'; warn('unexpected-short-page-before-source-count; cursor-not-advanced'); break; }
    if (checkpoint.nextOffset >= 9990) { enumeration = 'result-window-limit'; warn('source-result-window-requires-query-partitioning'); if (partitions.length > 1) { checkpoint.cycleComplete = true; warn('partition-truncated-at-result-window; subsequent-partition-not-completeness'); } break; }
    checkpoint.nextOffset += 10;
  }
  checkpoint.seenIds = [...seen]; checkpoint.partitionIndex = partitionIndex;
  if (partitions.length > 1) warn('explicit-selected-partitions; not-proof-of-entire-query-coverage');
  const coverage: SourceCoverage = { scope: 'selected-query-not-entire-employer', expectedCount: checkpoint.expectedCount, uniqueJobs: seen.size,
    pages: checkpoint.pages, enumeration, rejectedRecords, warnings: [...checkpoint.warnings] };
  return { listings: [...jobs.values()], checkpoint, coverage,
    reason: `amazon-dynamic-json; ${enumeration}; inventory-completeness-unverified` };
}