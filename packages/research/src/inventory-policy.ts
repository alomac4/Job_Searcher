import { InputError, publicUrl, type Profile, type Listing, type Source } from '../../domain/src/index.js';
import { explainLocation } from '../../domain/src/locations.js';
import { approvedDestination } from '../../source-adapters/src/transport.js';
import { publicAtsDestination } from '../../source-adapters/src/public-ats.js';

export const INVENTORY_LABEL = 'Public inventory traversal, not a guarantee of all employer vacancies. Frontier exhaustion and advertised-count reconciliation are reported separately. No login or applications.';
export interface PublicScope { origin: string; path: string; evidence: string }
export interface InventoryOptions {
  sourceId: string; consent: boolean; requestKey: string; maxRequests: number; maxBytes: number;
  dynamic: boolean; intervalMinutes: number | null; delegated: PublicScope[];
}
export function readOnlyUrl(value: string): URL {
  const url = publicUrl(value);
  let decoded: string;
  try { decoded = decodeURIComponent(url.pathname); } catch { throw new InputError('Ambiguous public path'); }
  if (decoded !== url.pathname || /\\|\/\//.test(url.pathname)
    || /(?:^|[\/_-])(?:apply|application|applications|login|signin|sign-in|auth|oauth|account|register|subscription|logout|delete|submit)(?:[\/_-]|$)/i.test(url.pathname)
    || [...url.searchParams.keys()].some(key => /^(?:token|access_token|password|authorization|code|email|redirect_uri|action|method|submit|delete)$/i.test(key))) throw new InputError('Authentication, application or ambiguous routes are not inventory.');
  return publicAtsDestination(url.href) ?? url;
}
export function inventoryDestination(source: Source, delegated: PublicScope[], value: string): URL {
  const url = readOnlyUrl(value);
  if (url.origin === source.origin) return approvedDestination(source, url.href);
  if (!delegated.some(scope => url.origin === scope.origin && (url.pathname === scope.path || url.pathname.startsWith(`${scope.path.replace(/\/$/, '')}/`)))) throw new InputError('Outside approved employer/delegated public inventory scope');
  return url;
}
export function scopeSource(source: Source, url: string): Source {
  const target = readOnlyUrl(url);
  if (target.origin === source.origin) return source;
  // Parsing uses this projection only; all transport is still checked against
  // the original employer and separately attested delegated scope.
  return { ...source, origin: target.origin, careersPath: '/', live: { adapter: 'structured-html', entryUrl: target.href, paths: ['/'] } };
}
export function validateInventoryOptions(profile: Profile, input: InventoryOptions): Source {
  if (input.consent !== true || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(input.requestKey)
    || !Number.isInteger(input.maxRequests) || input.maxRequests < 1 || input.maxRequests > 100_000
    || !Number.isSafeInteger(input.maxBytes) || input.maxBytes < 2_000_000 || input.maxBytes > 10_000_000_000
    || typeof input.dynamic !== 'boolean' || input.intervalMinutes !== null && (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 5 || input.intervalMinutes > 10080)
    || !Array.isArray(input.delegated) || input.delegated.length > 20) throw new InputError('Invalid inventory authorization/budget.');
  const source = profile.sources.find(item => item.id === input.sourceId);
  if (!source?.approved || !source.live) throw new InputError('Choose a configured approved live employer source.');
  readOnlyUrl(source.live.entryUrl);
  if (source.live.adapter !== 'amazon-json' && [...new URL(source.live.entryUrl).searchParams.keys()].some(key => /^(?:keyword|keywords|query|q|title|location|country|city|category|department|searchTerm)$/i.test(key))) throw new InputError('Use an unfiltered public inventory entry; personal role/geographic filters belong after enumeration.');
  for (const scope of input.delegated) {
    const url = readOnlyUrl(`${scope.origin}${scope.path}`);
    if (new URL(scope.origin).origin !== scope.origin || url.origin !== scope.origin || !/^\/[a-zA-Z0-9/_-]+$/.test(scope.path) || scope.path === '/' || scope.path.endsWith('/')
      || !scope.evidence?.trim() || scope.evidence.length > 2000) throw new InputError('Delegated public careers scope requires an exact origin, safe path and employer-link evidence.');
    if (/(?:^|\.)(?:linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|monster\.com|handshake\.com|joinhandshake\.com)$/i.test(url.hostname)) throw new InputError('Aggregators and job boards are not employer-delegated recruitment inventories.');
    if (url.hostname === 'boards-api.greenhouse.io' && !/^\/v1\/boards\/[a-zA-Z0-9_-]+\/jobs$/.test(scope.path)
      || ['api.lever.co', 'api.eu.lever.co'].includes(url.hostname) && !/^\/v0\/postings\/[a-zA-Z0-9_-]+$/.test(scope.path)) throw new InputError('Approve the exact public ATS tenant inventory path, not a shared platform root.');
  }
  if (source.live.adapter === 'amazon-json') {
    const url = new URL(source.live.entryUrl);
    if ([...url.searchParams].some(([key, value]) => !['offset', 'result_limit', 'sort', 'base_query'].includes(key) || key === 'base_query' && !!value.trim())
      || source.live.partitions?.length) throw new InputError('Employer-wide Amazon inventory requires an unfiltered entry query, not a personal role/country query or selected partitions.');
  }
  return structuredClone(source);
}
export function inventoryMatch(profile: Profile, job: Listing) {
  const normalized = (value: string) => value.normalize('NFKC').toLowerCase();
  const title = normalized(job.title), text = normalized(`${job.title}\n${job.description}`);
  const reasons: string[] = [];
  if (!profile.titles.some(term => title.includes(normalized(term)))) reasons.push('title-not-matching');
  if (!profile.requiredKeywords.every(term => text.includes(normalized(term)))) reasons.push('required-keyword-missing');
  if (profile.excludedKeywords.some(term => text.includes(normalized(term)))) reasons.push('excluded-keyword');
  const location = explainLocation(profile, job);
  if (!(job.workMode === 'remote' && !profile.includeRemote) && [job.country, job.location].some(value => /^(?:unknown|unspecified)$/i.test(value.trim()))) {
    location.status = 'uncertain'; location.explanation = 'Public content did not establish country/location eligibility. Retained for review; no geographic match inferred.';
  }
  if (location.status === 'outside') reasons.push('location-outside');
  return { status: reasons.length ? 'not-matching' as const : location.status === 'uncertain' ? 'needs-review' as const : 'matching' as const,
    reasons, location, label: 'Search criteria and advertised location evidence, not a hiring guarantee. Resume overlap is advisory; unknown publication age never hides inventory.' };
}