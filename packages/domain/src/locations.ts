import { inArea, type Point, type SearchArea } from '../../geography/src/index.js';
export interface JobLocation { location: string; country: string; coordinates?: Point; precision?: 'site' | 'city'; evidence?: string }
export interface LocationListing { location: string; country: string; workMode: string; locations?: JobLocation[]; locationArrangement?: 'alternatives' | 'required-all' | 'uncertain'; locationArrangementEvidence?: string; remoteEligibility?: { countries: string[]; evidence: string } }
export interface LocationProfile { country: string; locations: string[]; includeRemote: boolean; searchArea?: SearchArea }
const normal = (s: string) => s.normalize('NFKC').trim().toLowerCase();
export function explainLocation(profile: LocationProfile, listing: LocationListing) {
  const observed = listing.locations ?? [{ location: listing.location, country: listing.country }];
  const targetCountry = profile.searchArea?.remoteCountry || profile.country;
  if (listing.workMode === 'remote') {
    const explicit = listing.remoteEligibility;
    // Legacy country-labeled remote listings retain their existing country evidence contract.
    const eligible = explicit ? explicit.evidence.trim().length > 0 && explicit.countries.some(c => normal(c) === normal(targetCountry)) : !profile.searchArea && observed.some(l => normal(l.country) === normal(profile.country));
    return { status: !profile.includeRemote ? 'outside' : eligible ? 'matching' : 'uncertain', mode: 'remote-country-not-green-polygon', locations: observed.map(l => ({ ...l, status: eligible ? 'matching' : 'uncertain' })), explanation: 'Remote eligibility requires country evidence. A city pin or a remote label alone does not establish country-wide eligibility.' };
  }
  const locations = observed.map(item => {
    if (normal(item.country) !== normal(profile.country)) return { ...item, status: 'outside' };
    if (profile.searchArea) {
      if (!item.coordinates || item.precision !== 'site' || !item.evidence?.trim()) return { ...item, status: 'uncertain' };
      return { ...item, status: inArea(item.coordinates, profile.searchArea) ? 'matching' : 'outside' };
    }
    return { ...item, status: profile.locations.some(city => normal(city) === normal(item.location)) ? 'matching' : 'outside' };
  });
  const allRequired = listing.locationArrangement === 'required-all';
  const ambiguous = listing.locationArrangement === 'uncertain' || allRequired && !listing.locationArrangementEvidence?.trim();
  const status = ambiguous ? 'uncertain' : allRequired ? locations.every(l => l.status === 'matching') ? 'matching' : locations.some(l => l.status === 'outside') ? 'outside' : 'uncertain'
    : locations.some(l => l.status === 'matching') ? 'matching' : locations.some(l => l.status === 'uncertain') ? 'uncertain' : 'outside';
  return { status, mode: allRequired ? 'all-required-sites' : ambiguous ? 'uncertain-location-arrangement' : 'selectable-alternatives', locations,
    explanation: allRequired ? 'All required attendance sites must satisfy the area, not just one.' : 'One confirmed selectable location is sufficient. All alternative locations remain visible; city-only evidence cannot prove radius eligibility.' };
}