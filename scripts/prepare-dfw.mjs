// Local-only conversion; zero employer/ATS/network requests. Run after acquisition completes.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { placeCandidate, PLACES_ATTRIBUTION } from '../dist/packages/research/src/places.js';
import { validateArea } from '../dist/packages/geography/src/index.js';
import { dfwTestArea } from '../dist/packages/geography/src/dfw.js';
const root = '.local/dfw'; const acquired = JSON.parse(await readFile(`${root}/acquisition.json`));
if (!acquired.completeSelectedRows || acquired.release !== '2026-10-21.0') throw new Error('Complete reviewed release acquisition is required.');
const area = dfwTestArea();
if (JSON.stringify(area.regions[0].center) !== JSON.stringify(acquired.center) || area.regions[0].radiusKm !== acquired.radiusKm) throw new Error('Acquisition geometry differs from user-requested preset');
validateArea(area); await writeFile(`${root}/search-area.json`, JSON.stringify(area, null, 2));
const origins = new Map(); const counts = {}; let rows = 0; let duplicates = 0; const digest = createHash('sha256');
for await (const line of createInterface({ input: createReadStream(`${root}/places.jsonl`), crlfDelay: Infinity })) {
  if (line.length > 100000) throw new Error('Unexpected giant place record'); digest.update(line + '\n'); rows++;
  const result = placeCandidate(JSON.parse(line), area, acquired.release); counts[result.status] = (counts[result.status] ?? 0) + 1;
  if (result.status !== 'candidate') continue;
  if (origins.has(result.origin)) { duplicates++; continue; }
  origins.set(result.origin, result.candidate);
}
if (digest.digest('hex') !== acquired.sha256 || rows !== acquired.insideRadius) throw new Error('Downloaded dataset checksum/count mismatch');
// Partition by stable origin hash, not slices that reshuffle on rerun. <=10k/project checked.
const buckets = Array.from({ length: 16 }, () => []);
for (const [origin, candidate] of origins) buckets[parseInt(createHash('sha256').update(origin).digest('hex')[0], 16)].push(candidate);
await mkdir(`${root}/candidates`, { recursive: true }); const partitions = [];
for (let i = 0; i < buckets.length; i++) {
  const candidates = buckets[i].sort((a, b) => a.website.localeCompare(b.website)); if (candidates.length > 10000) throw new Error('Partition exceeds project cap; increase partition strategy before import');
  const body = JSON.stringify(candidates); const file = `candidates/part-${i.toString(16)}.json`; await writeFile(`${root}/${file}`, body);
  partitions.push({ key: i.toString(16), file, count: candidates.length, sha256: createHash('sha256').update(body).digest('hex') });
}
const evidence = { at: new Date().toISOString(), release: acquired.release, sourceSha256: acquired.sha256, area, counts, duplicates, uniqueOrigins: origins.size, partitions, attribution: PLACES_ATTRIBUTION,
  limitations: ['Missing/HTTP-only/known ATS or forbidden website entries not silently fetched or upgraded.', 'Exact origin dedup collapses chains/branches and is not employer/entity resolution.', 'Places are business candidates, not confirmed employers or role/remote hiring evidence.', 'US remote interest does not enumerate US-wide remote employers.', 'No origins approved and no schedules enabled by preparation.'], datasetBytes: acquired.outputBytes, rangeBytes: acquired.rangeBytes };
await writeFile(`${root}/prepared.json`, JSON.stringify(evidence, null, 2)); console.log(JSON.stringify(evidence, null, 2));