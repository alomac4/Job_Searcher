import type { SearchArea } from './index.js';
// Explicit user-requested test preset, never auto-applied to existing profiles/schedules.
export function dfwTestArea(): SearchArea {
  return { regions: [{ name: 'DFW test: 50 miles from Arlington City Hall (not entire metro)', kind: 'radius', center: [-97.107194277718, 32.735640816087], radiusKm: 80.4672 }], exclusions: [], remoteCountry: 'US', confirmed: false,
    provenance: 'User-selected test scope: 50 straight-line miles from Arlington, TX; public City Hall address (101 W Abram St) via US Census geocoder. Not entire administrative DFW. US remote interest requires separate employer evidence.' };
}