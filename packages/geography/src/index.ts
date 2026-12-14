// Shared pure geometry: longitude/latitude coordinates, no network or platform APIs.
export type Point = [number, number];
export interface Region { name: string; kind: 'radius' | 'polygon'; center?: Point; radiusKm?: number; rings?: Point[][] }
export interface SearchArea { regions: Region[]; exclusions: Region[]; remoteCountry: string; confirmed: boolean; provenance: string }
const rad = Math.PI / 180;
export function distanceKm(a: Point, b: Point): number {
  const v = Math.sin((b[1] - a[1]) * rad / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((b[0] - a[0]) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, v)));
}
export function regionRings(region: Region): Point[][] {
  if (region.kind === 'polygon') return region.rings!;
  const [lon, lat] = region.center!; const angle = region.radiusKm! / 6371;
  const ring = Array.from({ length: 96 }, (_, i): Point => {
    const bearing = i % 96 / 96 * Math.PI * 2;
    const phi = Math.asin(Math.sin(lat * rad) * Math.cos(angle) + Math.cos(lat * rad) * Math.sin(angle) * Math.cos(bearing));
    return [lon + Math.atan2(Math.sin(bearing) * Math.sin(angle) * Math.cos(lat * rad), Math.cos(angle) - Math.sin(lat * rad) * Math.sin(phi)) / rad, phi / rad];
  }); ring.push([...ring[0]!] as Point); return [ring];
}
function validPoint(p: unknown): p is Point { return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85; }
function intersects(a: Point, b: Point, c: Point, d: Point): boolean {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
  const cross = (x: Point, y: Point, z: Point) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]);
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
}
export function validateArea(area: SearchArea): void {
  const fail = () => { throw new Error('Invalid search area: use 1–20 named regions, valid closed non-crossing rings, radius 0.1–100 km, and no antimeridian/polar shapes.'); };
  if (!area || !Array.isArray(area.regions) || !area.regions.length || area.regions.length > 20 || !Array.isArray(area.exclusions) || area.exclusions.length > 20
    || typeof area.confirmed !== 'boolean' || typeof area.remoteCountry !== 'string' || area.remoteCountry.length > 100 || typeof area.provenance !== 'string' || !area.provenance.trim() || area.provenance.length > 1000) fail();
  let count = 0;
  for (const r of [...area.regions, ...area.exclusions]) {
    if (!r || typeof r.name !== 'string' || !r.name.trim() || r.name.length > 200 || !['radius', 'polygon'].includes(r.kind)) fail();
    if (r.kind === 'radius' && (!validPoint(r.center) || !Number.isFinite(r.radiusKm) || r.radiusKm! < 0.1 || r.radiusKm! > 100)) fail();
    if (r.kind === 'polygon' && (!Array.isArray(r.rings) || !r.rings.length || r.rings.length > 20)) fail();
    for (const ring of regionRings(r)) {
      if (ring.length < 4 || ring.length > 2000 || ring.some(p => !validPoint(p)) || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))) fail();
      count += ring.length; if (count > 10000) fail();
      const xs = ring.map(p => p[0]); if (Math.max(...xs) - Math.min(...xs) > 180) fail();
      let sum = 0; for (let i = 0; i < ring.length - 1; i++) { const a = ring[i]!; const b = ring[i + 1]!; if (a[0] === b[0] && a[1] === b[1]) fail(); sum += a[0] * b[1] - b[0] * a[1]; }
      if (Math.abs(sum) < 1e-12) fail();
      // Reject self-intersections rather than silently interpreting invalid polygons.
      for (let i = 0; i < ring.length - 1; i++) for (let j = i + 2; j < ring.length - 1; j++) {
        if (i === 0 && j === ring.length - 2) continue;
        const a = ring[i]!, b = ring[i + 1]!, c = ring[j]!, d = ring[j + 1]!;
        if (intersects(a, b, c, d)) fail();
      }
    }
    if (r.kind === 'polygon') for (let k = 1; k < r.rings!.length; k++) {
      const hole = r.rings![k]!, outer = r.rings![0]!;
      if (!hole.every(p => inRing(p, outer))) fail();
      for (let prior = 0; prior < k; prior++) {
        const other = r.rings![prior]!;
        if (prior > 0 && (inRing(hole[0]!, other) || inRing(other[0]!, hole))) fail();
        for (let i = 0; i < hole.length - 1; i++) for (let j = 0; j < other.length - 1; j++) if (intersects(hole[i]!, hole[i + 1]!, other[j]!, other[j + 1]!)) fail();
      }
    }
  }
}
function inRing(point: Point, ring: Point[]): boolean {
  let inside = false; const [x, y] = point;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    const cross = (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0]);
    if (Math.abs(cross) < 1e-10 && x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && y >= Math.min(a[1], b[1]) && y <= Math.max(a[1], b[1])) return true;
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
export function inRegion(point: Point, region: Region): boolean {
  if (region.kind === 'radius') return distanceKm(point, region.center!) <= region.radiusKm! + 1e-8;
  return inRing(point, region.rings![0]!) && !region.rings!.slice(1).some(ring => inRing(point, ring));
}
export function inArea(point: Point, area: SearchArea): boolean { return area.regions.some(r => inRegion(point, r)) && !area.exclusions.some(r => inRegion(point, r)); }
export function areaBounds(area: SearchArea): [number, number, number, number] {
  const points = area.regions.flatMap(r => regionRings(r).flat());
  return [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))];
}
export function researchCells(area: SearchArea): [number, number, number, number][] {
  validateArea(area); const [west, south, east, north] = areaBounds(area); const x = Math.max(1, Math.ceil((east - west) / 0.15)); const y = Math.max(1, Math.ceil((north - south) / 0.15));
  if (x * y > 64) throw new Error('This area exceeds the public-service 64-cell limit. Use an approved regional dataset import or a smaller research area.');
  return Array.from({ length: x * y }, (_, i) => { const col = i % x, row = Math.floor(i / x); return [south + row * (north - south) / y, west + col * (east - west) / x, south + (row + 1) * (north - south) / y, west + (col + 1) * (east - west) / x]; });
}