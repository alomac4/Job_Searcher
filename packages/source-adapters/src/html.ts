import { instant, publicUrl, sourceConfigurationHash, type DiscoveryCheckpoint, type Listing, type Source } from '../../domain/src/index.js';
import { approvedDestination, SafeTransport } from './transport.js';
import { decode, plainText } from './markup.js';
import { parseSiemens } from './siemens.js';
import { renderIsolated } from './browser.js';
import { parseSpotify } from './spotify.js';
export { plainText } from './markup.js';

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
export function parsePage(source: Source, url: string, html: string, destination = (value: string) => approvedDestination(source, value), retainUnknownLocations = false): { listings: Listing[]; links: string[]; incomplete: boolean } {
  if (source.live?.adapter === 'browser-html' && source.origin === 'https://www.lifeatspotify.com' && source.careersPath === '/jobs') return parseSpotify(source, url, html);
  if (source.live?.adapter === 'siemens-static') return parseSiemens(source, url, html);
  const nodes: Record<string, unknown>[] = [];
  let incomplete = false;
  const visit = (value: unknown, depth = 0): void => {
    if (depth > 20 || nodes.length > 1000) { incomplete = true; return; }
    if (Array.isArray(value)) { for (const item of value.slice(0, 1000)) visit(item, depth + 1); return; }
    const node = object(value); if (!Object.keys(node).length) return;
    if (node['@type'] === 'JobPosting' || (Array.isArray(node['@type']) && node['@type'].includes('JobPosting'))) nodes.push(node);
    if (node['@graph']) visit(node['@graph'], depth + 1);
  };
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\btype\s*=\s*["']application\/ld\+json["']/i.test(script[1]!)) continue;
    try { visit(JSON.parse(script[2]!)); } catch { incomplete = true; }
  }
  const listings: Listing[] = [];
  for (const node of nodes) {
    try {
      const sourceUrl = destination(new URL(text(node.url) || url, url).toString()).toString();
      const employerJobId = text(object(node.identifier).value) || text(node.identifier);
      const title = plainText(text(node.title)); const description = plainText(text(node.description));
      const rawLocations = Array.isArray(node.jobLocation) ? node.jobLocation : [node.jobLocation];
      const locations = rawLocations.slice(0, 50).flatMap(raw => {
        const place = object(raw); const address = object(place.address);
        const country = text(address.addressCountry) || text(object(address.addressCountry).name); const location = text(address.addressLocality);
        if (!country || !location) return [];
        const geo = object(place.geo); const lon = Number(geo.longitude), lat = Number(geo.latitude);
        // A generic locality/centroid is never promoted to site precision. Require a street address.
        const precise = !!text(address.streetAddress) && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 85;
        return [{ location, country, ...(precise ? { coordinates: [lon, lat] as [number, number], precision: 'site' as const, evidence: 'Employer JobPosting.jobLocation streetAddress and GeoCoordinates; verify source location accuracy.' } : {}) }];
      });
      const address = object(object(rawLocations[0]).address);
      const remote = node.jobLocationType === 'TELECOMMUTE';
      const country = text(address.addressCountry) || text(object(address.addressCountry).name)
        || (remote ? text(object(node.applicantLocationRequirements).name) : '') || (retainUnknownLocations ? 'Unknown' : '');
      const location = text(address.addressLocality) || (remote ? 'Remote' : '') || (retainUnknownLocations ? 'Unknown' : '');
      const applyUrl = publicUrl(new URL(text(node.applicationUrl) || sourceUrl, url).toString()).toString();
      if (!employerJobId || employerJobId.length > 200 || !title || title.length > 500 || !description || description.length > 30_000 || !country || !location) { incomplete = true; continue; }
      const listing: Listing = { sourceId: source.id, employerJobId, sourceUrl, title, description, location, country, workMode: remote ? 'remote' : 'onsite', applyUrl };
      if (locations.length) listing.locations = locations;
      if (locations.length > 1) { listing.locationArrangement = 'uncertain'; listing.locationArrangementEvidence = 'Employer lists multiple JobPosting locations but independent selection versus required attendance is not established.'; }
      if (remote) {
        const raw = Array.isArray(node.applicantLocationRequirements) ? node.applicantLocationRequirements : [node.applicantLocationRequirements];
        const countries = raw.flatMap(value => { const item = object(value); return item['@type'] === 'Country' && text(item.name) ? [text(item.name)] : []; });
        if (countries.length && countries.length <= 100) listing.remoteEligibility = { countries: [...new Set(countries)], evidence: 'Employer JobPosting.applicantLocationRequirements explicitly typed Country; no conversion of unspecified region into country eligibility.' };
      }
      const posted = text(node.datePosted);
      if (instant(posted) !== null) { listing.postedAt = posted; listing.publicationEvidence = 'Employer embedded JobPosting.datePosted publication timestamp; not modified/first-observed time'; }
      else if (retainUnknownLocations && posted) listing.publicationObservation = { value: posted.slice(0, 200), field: 'Employer JobPosting.datePosted without verified timestamp', precision: /^\d{4}-\d{2}-\d{2}$/.test(posted) ? 'date-only' : 'unverified' };
      listings.push(listing);
    } catch { incomplete = true; }
  }
  const links: string[] = [];
  for (const anchor of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = anchor[1]!;
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(attrs)?.[2];
    if (!href) continue;
    try {
      const target = destination(new URL(decode(href), url).toString());
      // No generic crawling. Only explicit next links and stable job-detail routes.
      if (/\brel\s*=\s*["']next["']/i.test(attrs) || /\/(?:jobs?|positions)\/[a-zA-Z0-9_-]+(?:\/|$)/.test(target.pathname)) links.push(target.toString());
    } catch { /* External apply/account/subresource links are never requested. */ }
  }
  return { listings, links: [...new Set(links)], incomplete };
}
export async function extractSource(source: Source, transport: SafeTransport, prior?: DiscoveryCheckpoint, capacity = 200): Promise<{ listings: Listing[]; reason: string; checkpoint: DiscoveryCheckpoint }> {
  const configurationHash = sourceConfigurationHash(source);
  const resume = prior?.configurationHash === configurationHash && prior.adapter === source.live!.adapter && !prior.cycleComplete;
  const queue = resume ? [...(prior.pendingUrls ?? [])] : [source.live!.entryUrl];
  // Refresh the entry without throwing away outstanding detail/page work.
  if (resume && !queue.includes(source.live!.entryUrl)) queue.unshift(source.live!.entryUrl);
  const visited = new Set(resume ? prior.visitedUrls : []); const seen = new Set<string>(); const jobs = new Map<string, Listing>(); const conflicting = new Set<string>(); const overflow: string[] = [];
  let incomplete = false; let failedPage = false; const retry: string[] = [];
  while (queue.length && seen.size < 8 && !transport.signal.aborted) {
    const next = queue.shift()!; if (seen.has(next)) continue;
    let page: { url: string; body: string };
    try {
      const staticDetail = source.origin === 'https://www.lifeatspotify.com' && /^\/jobs\/[a-z0-9-]+$/.test(new URL(next).pathname);
      page = source.live!.adapter === 'browser-html' && !staticDetail ? await renderIsolated(source, transport, next) : await transport.get(next);
    }
    catch {
      seen.add(next); incomplete = true; failedPage = true; retry.push(next); continue;
    }
    let parsed: ReturnType<typeof parsePage>;
    try { parsed = parsePage(source, page.url, page.body); }
    catch { seen.add(next); incomplete = true; failedPage = true; retry.push(next); continue; }
    if (jobs.size + parsed.listings.filter(listing => !jobs.has(listing.employerJobId)).length > capacity) { queue.unshift(next); incomplete = true; break; }
    seen.add(next); visited.add(next);
    incomplete ||= parsed.incomplete;
    for (const listing of parsed.listings) {
      if (conflicting.has(listing.employerJobId)) continue;
      const previous = jobs.get(listing.employerJobId);
      if (previous && JSON.stringify(previous) !== JSON.stringify(listing)) {
        jobs.delete(listing.employerJobId); conflicting.add(listing.employerJobId); incomplete = true; continue;
      }
      if (jobs.size >= capacity) { incomplete = true; break; }
      jobs.set(listing.employerJobId, listing);
    }
    for (const link of parsed.links) if (!seen.has(link) && !visited.has(link) && !queue.includes(link)) {
      if (queue.length < 1000 && visited.size < 10000) queue.push(link); else { incomplete = true; visited.delete(next); overflow.push(next); }
    }
    if (parsed.incomplete || conflicting.size) { visited.delete(next); retry.push(next); incomplete = true; }
  }
  const checkpoint: DiscoveryCheckpoint = { adapter: source.live!.adapter as DiscoveryCheckpoint['adapter'], configurationHash,
    nextOffset: 0, seenIds: [], expectedCount: null, pages: (resume ? prior.pages : 0) + seen.size,
    cycleComplete: !queue.length && !incomplete, warnings: failedPage ? ['page-unavailable; retained-for-retry'] : incomplete ? ['bounded-or-incomplete-coverage'] : [],
    pendingUrls: [...new Set([...queue, ...retry, ...overflow])], visitedUrls: [...visited].slice(0, 10000) };
  // Static structured data cannot prove that a site's entire vacancy inventory was enumerated.
  return { listings: [...jobs.values()], checkpoint, reason: failedPage && !jobs.size ? 'policy-network-deadline-or-unsupported-source' : queue.length || incomplete ? 'bounded-or-incomplete-coverage'
    : jobs.size ? 'static-pages-only; employer-inventory-completeness-unverified' : source.live!.adapter === 'amazon-static'
      ? 'amazon-script-search-unsupported; no API/browser fallback authorized' : source.live!.adapter === 'siemens-static'
        ? 'no-supported-Siemens-job-data' : 'no-supported-JobPosting-data' };
}