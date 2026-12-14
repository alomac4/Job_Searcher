import { employerOrigin, publicUrl } from '../../domain/src/index.js';
import { inArea, type Point, type SearchArea } from '../../geography/src/index.js';
import type { CandidateInput } from './index.js';

export interface PlaceRecord { id: string; point: Point; names?: { primary?: string }; websites?: string[]; operating_status?: string; sources?: { dataset?: string; license?: string; record_id?: string }[] }
export type PlaceConversion = { status: 'candidate'; candidate: CandidateInput; origin: string } | { status: 'closed' | 'outside' | 'invalid' | 'missing-website' | 'unsupported-website' };
export const PLACES_ATTRIBUTION = 'Overture Maps Foundation; Places per-record contributors/licenses retained in local dataset. Business identification only, not ownership/hiring proof.';
const nonEmployerHosts = ['facebook.com', 'instagram.com', 'yelp.com', 'google.com', 'maps.google.com', 'tripadvisor.com', 'linktr.ee', 'x.com', 'twitter.com', 'youtube.com'];
export function placeCandidate(record: PlaceRecord, area: SearchArea, release: string): PlaceConversion {
  if (!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(release) || !record || typeof record.id !== 'string' || record.id.length > 150 || !record.id.trim()
    || !Array.isArray(record.point) || record.point.length !== 2 || !record.point.every(Number.isFinite) || Math.abs(record.point[0]) > 180 || Math.abs(record.point[1]) > 85
    || typeof record.names?.primary !== 'string' || !record.names.primary.trim() || record.names.primary.length > 200) return { status: 'invalid' };
  if (!inArea(record.point, area)) return { status: 'outside' };
  if (record.operating_status === 'permanently_closed') return { status: 'closed' };
  if (!record.websites?.length) return { status: 'missing-website' };
  let origin: string | undefined;
  for (const website of record.websites.slice(0, 20)) {
    if (typeof website !== 'string' || website.length > 2000) continue;
    try { const u = publicUrl(website); if (nonEmployerHosts.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) continue; origin = employerOrigin(u.origin); break; } catch { /* No protocol upgrade, social or ATS fallback. */ }
  }
  if (!origin) return { status: 'unsupported-website' };
  const sources = (record.sources ?? []).slice(0, 8).map(s => [s.dataset ?? 'unknown', s.license ?? 'see release attribution'].join(':')).join('; ').slice(0, 450);
  return { status: 'candidate', origin, candidate: { name: record.names.primary.trim(), website: origin, point: record.point,
    provenance: `Overture Places ${release}, record ${record.id}; ${sources}. ${PLACES_ATTRIBUTION}`.slice(0, 1000) } };
}