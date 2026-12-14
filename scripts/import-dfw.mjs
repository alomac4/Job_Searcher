// Explicit local dataset import. No employer websites or monitoring runs are requested.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Store } from '../dist/packages/storage/src/index.js';
import { runtimeConfig } from '../dist/packages/domain/src/config.js';
import { ResearchService } from '../dist/packages/research/src/index.js';
if (!process.argv.includes('--confirmed-test-scope')) throw new Error('Explicit --confirmed-test-scope needed for the user-authorized Arlington test scope; never applies it to job matching.');
const profileArg = process.argv.find(a => a.startsWith('--profile='))?.slice('--profile='.length);
if (!profileArg) throw new Error('Select an existing --profile=ID explicitly; this script never guesses a profile.');
const root = '.local/dfw'; const prepared = JSON.parse(await readFile(`${root}/prepared.json`));
const config = runtimeConfig(); const store = await Store.connect(config.uri, config.db); const service = new ResearchService(store);
let ledger;
try { ledger = JSON.parse(await readFile(`${root}/import-ledger.json`)); } catch (error) { if (error.code !== 'ENOENT') throw error; ledger = { sourceSha256: prepared.sourceSha256, profileId: profileArg, partitions: {}, status: 'paused' }; }
if (ledger.sourceSha256 !== prepared.sourceSha256 || ledger.profileId !== profileArg) throw new Error('Existing import checkpoint belongs to a different source/profile; do not overwrite.');
const save = () => writeFile(`${root}/import-ledger.json`, JSON.stringify(ledger, null, 2));
try {
  const before = await store.profile(profileArg); const beforeSnapshot = JSON.stringify(before); const start = performance.now();
  for (const partition of prepared.partitions.filter(p => p.count > 0)) {
    const body = await readFile(`${root}/${partition.file}`); assert.equal(createHash('sha256').update(body).digest('hex'), partition.sha256);
    const candidates = JSON.parse(body); assert.equal(candidates.length, partition.count);
    let item = ledger.partitions[partition.key];
    if (!item) {
      const area = structuredClone(prepared.area); area.confirmed = true; area.regions[0].name = `DFW test 50 mi Arlington · dataset partition ${partition.key}`;
      area.provenance += ` User-authorized test import, fixed source ${prepared.release}; partition ${partition.key} is a stable website-origin hash subset, NOT a geographic subdivision. Not applied to job matching.`;
      const project = await service.create(profileArg, area, new Date().toISOString());
      item = ledger.partitions[partition.key] = { projectId: project._id, nextInput: 0, count: candidates.length }; await save();
    }
    for (let offset = item.nextInput; offset < candidates.length; offset += 500) {
      await service.add(item.projectId, candidates.slice(offset, offset + 500), new Date().toISOString());
      item.nextInput = Math.min(offset + 500, candidates.length); await save();
    }
    assert.equal(await service.candidates.countDocuments({ researchId: item.projectId }), item.count);
    assert.equal(await service.candidates.countDocuments({ researchId: item.projectId, status: { $ne: 'needs-approval' } }), 0);
    console.log(`Partition ${partition.key}: ${item.count} candidates imported; no employer origin approved.`);
  }
  assert.equal(JSON.stringify(await store.profile(profileArg)), beforeSnapshot, 'Existing profile settings changed unexpectedly');
  ledger.status = 'completed-local-import-not-employer-research'; ledger.completedAt = new Date().toISOString(); ledger.elapsedMs = Math.round(performance.now() - start); ledger.candidateCount = Object.values(ledger.partitions).reduce((n, p) => n + p.count, 0); ledger.profileUnchanged = true; ledger.monitoringEnabled = false; ledger.remoteHiringEvidence = 'not-established-by-places-data'; await save();
  console.log(JSON.stringify(ledger, null, 2));
} finally { await store.close(); }