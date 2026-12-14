import { publicUrl, type Listing, type Source } from '../../domain/src/index.js';
import { decode, plainText } from './markup.js';

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export interface AtsInventoryPage { listings: Listing[]; links: string[]; expectedCount: number | null; incomplete: boolean }
/** Public read-only contracts. Never use Harvest, authenticated Lever Data API, or application POSTs. */
export function publicAtsDestination(value: string): URL | null {
  const url = publicUrl(value);
  if (url.hostname === 'boards-api.greenhouse.io' && /^\/v1\/boards\/[a-zA-Z0-9_-]+\/jobs(?:\/\d+)?$/.test(url.pathname)) {
    if ([...url.searchParams].some(([key, val]) => key !== 'content' || val !== 'true')) throw new Error('Filtered/unsupported Greenhouse public API query');
    url.searchParams.set('content', 'true'); return url;
  }
  if (['api.lever.co', 'api.eu.lever.co'].includes(url.hostname) && /^\/v0\/postings\/[a-zA-Z0-9_-]+(?:\/[a-f0-9-]+)?$/.test(url.pathname)) {
    if ([...url.searchParams].some(([key, val]) => !['mode', 'skip', 'limit'].includes(key) || key === 'mode' && val !== 'json'
      || ['skip', 'limit'].includes(key) && !/^\d{1,7}$/.test(val))) throw new Error('Filtered/unsupported Lever public API query');
    url.searchParams.set('mode', 'json');
    if (url.pathname.split('/').length === 4) { url.searchParams.set('limit', '50'); if (!url.searchParams.has('skip')) url.searchParams.set('skip', '0'); }
    return url;
  }
  return null;
}
export function publicAtsLink(value: string): string | null {
  const url = publicUrl(value);
  const greenhouse = /^\/([a-zA-Z0-9_-]+)(?:\/jobs\/\d+)?\/?$/.exec(url.pathname);
  if (['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(url.hostname) && greenhouse) return `https://boards-api.greenhouse.io/v1/boards/${greenhouse[1]}/jobs?content=true`;
  const lever = /^\/([a-zA-Z0-9_-]+)(?:\/[a-f0-9-]+)?\/?$/.exec(url.pathname);
  if (['jobs.lever.co', 'jobs.eu.lever.co'].includes(url.hostname) && lever) return `https://${url.hostname === 'jobs.eu.lever.co' ? 'api.eu.lever.co' : 'api.lever.co'}/v0/postings/${lever[1]}?mode=json&limit=50&skip=0`;
  return null;
}
export function parsePublicAts(source: Source, value: string, body: string): AtsInventoryPage | null {
  const url = publicAtsDestination(value); if (!url) return null;
  const raw: unknown = JSON.parse(body); const root = object(raw); const greenhouse = url.hostname === 'boards-api.greenhouse.io';
  const isList = greenhouse ? /\/jobs$/.test(url.pathname) : url.pathname.split('/').length === 4;
  const records = isList ? greenhouse ? root.jobs : raw : [raw];
  if (!Array.isArray(records) || records.length > 10000) throw new Error('Unsupported public ATS inventory response');
  const listings: Listing[] = []; let incomplete = false;
  for (const record of records) {
    try {
      const job = object(record); const categories = object(job.categories);
      const employerJobId = greenhouse && Number.isSafeInteger(job.id) ? String(job.id) : text(job.id);
      const title = plainText(text(greenhouse ? job.title : job.text));
      let description: string;
      if (greenhouse) { if (typeof job.content !== 'string') throw new Error('Greenhouse content=true required'); description = plainText(decode(job.content)); }
      else {
        if (typeof job.description !== 'string' || !Array.isArray(job.lists) || job.additional !== undefined && typeof job.additional !== 'string') throw new Error('Lever full description sections required');
        const sections = job.lists.map(rawSection => { const section = object(rawSection); if (typeof section.text !== 'string' || typeof section.content !== 'string') throw new Error('Invalid Lever section'); return `${plainText(section.text)}\n${plainText(section.content)}`; });
        const salary = object(job.salaryRange);
        const salaryText = typeof salary.currency === 'string' && typeof salary.interval === 'string' && typeof salary.min === 'number' && typeof salary.max === 'number'
          ? `Published salary range: ${salary.min}–${salary.max} ${salary.currency} (${salary.interval})` : '';
        description = [plainText(job.description), ...sections, plainText(text(job.additional)), plainText(text(job.salaryDescription)), salaryText].filter(Boolean).join('\n\n');
      }
      const sourceUrl = publicUrl(text(greenhouse ? job.absolute_url : job.hostedUrl)).href;
      const location = text(greenhouse ? object(job.location).name : categories.location) || 'Unknown';
      const country = greenhouse ? 'Unknown' : /^[A-Z]{2}$/.test(text(job.country)) ? text(job.country) : 'Unknown';
      if (!employerJobId || employerJobId.length > 200 || !title || title.length > 500 || !description || description.length > 30000 || location.length > 200) throw new Error('Invalid public ATS listing');
      const workMode: Listing['workMode'] = greenhouse ? 'unknown' : job.workplaceType === 'remote' ? 'remote' : job.workplaceType === 'hybrid' ? 'hybrid' : job.workplaceType === 'on-site' ? 'onsite' : 'unknown';
      const listing: Listing = { sourceId: source.id, employerJobId: `${greenhouse ? 'greenhouse' : 'lever'}:${employerJobId}`, sourceUrl, title, description, location, country, workMode,
        applyUrl: publicUrl(text(job.applyUrl) || sourceUrl).href };
      if (!greenhouse && Array.isArray(categories.allLocations)) {
        if (categories.allLocations.length > 50 || categories.allLocations.some(entry => typeof entry !== 'string' || !entry.trim() || entry.length > 200)) throw new Error('Unsupported public location observations');
        listing.locationObservations = categories.allLocations as string[];
      }
      if (greenhouse && Array.isArray(job.offices)) {
        const observed = [...new Set([location, ...job.offices.flatMap(rawOffice => { const office = object(rawOffice); return [text(office.name), text(office.location)].filter(Boolean); })])];
        if (observed.length > 50 || observed.some(value => value.length > 200)) throw new Error('Too many/oversized published office observations');
        listing.locationObservations = observed;
      }
      if (workMode === 'remote') listing.remoteEligibility = { countries: ['Unknown'], evidence: 'ATS workplaceType says remote; applicant-country eligibility is not established by posting country.' };
      const observedTime = greenhouse ? text(job.updated_at) : job.createdAt === undefined ? '' : String(job.createdAt);
      if (observedTime) listing.publicationObservation = { value: observedTime.slice(0, 200), field: greenhouse ? 'Greenhouse updated_at; not publication' : 'Lever createdAt; publication semantics unverified', precision: 'unverified' };
      listings.push(listing);
    } catch { incomplete = true; }
  }
  const links: string[] = [];
  if (!greenhouse && isList && records.length === 50) { const next = new URL(url); next.searchParams.set('skip', String(Number(url.searchParams.get('skip')) + 50)); links.push(next.href); }
  const total = object(root.meta).total;
  const expectedCount = greenhouse && isList && Number.isSafeInteger(total) && Number(total) >= 0 ? Number(total) : null;
  if (greenhouse && expectedCount !== null && expectedCount !== listings.length) incomplete = true;
  return { listings, links, expectedCount, incomplete };
}