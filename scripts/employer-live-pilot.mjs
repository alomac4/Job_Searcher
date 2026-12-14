import { mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMPLOYER_PILOTS, runEmployerPilot } from '../dist/packages/research/src/employer-pilot.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--consent-public-get' || !EMPLOYER_PILOTS.includes(args[1])) {
  throw new Error('Usage: node scripts/employer-live-pilot.mjs --consent-public-get amazon|siemens. Public GETs only; no DB, personal data, applications or schedules.');
}
const directory = resolve(root, '.local', 'checkpoint-062', `pilot-${args[1]}-${randomUUID()}`);
await mkdir(directory, { recursive: true });
async function save(name, value) {
  const path = resolve(directory, name);
  await writeFile(`${path}.partial`, JSON.stringify(value, null, 2));
  await rename(`${path}.partial`, path);
}
await save('state.json', { status: 'running', employer: args[1], startedAt: new Date().toISOString(), permission: 'explicit named public GET pilot only' });
try {
  const result = await runEmployerPilot(args[1], true, {}, requests => save('request-audit.json', { requests }));
  await save('result.json', result);
  await save('state.json', { status: result.status, finishedAt: result.finishedAt });
  console.log(JSON.stringify({ directory, status: result.status, requests: result.requests.length, bytes: result.receivedBytes, jobs: result.reviews.length,
    remoteUS: result.reviews.filter(job => job.remote === 'US-remote-advertised').length, label: result.label }, null, 2));
  if (result.status !== 'observed') process.exitCode = 1;
} catch {
  await save('state.json', { status: 'failed', finishedAt: new Date().toISOString(), reason: 'Pilot failed; inspect bounded request audit. No automatic restart.' });
  console.error(`Pilot failed; preserved audit: ${directory}`); process.exitCode = 1;
}