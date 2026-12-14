import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { verifiedSources, sha256, verifyReleaseZip } from './lib/release.mjs';
import { verificationLogs } from './lib/verification.mjs';

// Separate, read-only acceptance collection. Never overwrites earlier blocks,
// never sends employer traffic, never starts workers or alters production data.
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  if (process.argv.length !== 2) throw new Error();
  const verification = JSON.parse(await readFile(path.join(root, '.local/verification.json'), 'utf8')); await verifiedSources(root, verification);
  const logs = await verificationLogs(root, verification);
  const receipt = JSON.parse(await readFile(path.join(root, '.local/portable-release-artifact.json'), 'utf8'));
  const archive = path.resolve(root, '.local', 'job-monitor-portable.zip');
  if (receipt.file !== archive || receipt.installedRehearsal !== true || !/^[a-f0-9]{64}$/.test(receipt.sha256)) throw new Error();
  const bytes = await readFile(archive); const { manifest } = verifyReleaseZip(bytes);
  if (sha256(bytes) !== receipt.sha256 || manifest.sourceRevision !== verification.revision) throw new Error();
  const historical = JSON.parse(await readFile(path.join(root, '.local/portable-release-historical-before.json'), 'utf8'));
  if (!Array.isArray(historical) || !historical.length) throw new Error();
  const allowed = ['checkpoint-062', 'public-inventory-block', 'subagent-block', 'application-contacts-block', 'recovery-autofill-block', 'autofill-team-block'].map(name => path.resolve(root, '.local', name) + path.sep); const seen = new Set();
  for (const file of historical) {
    const filename = path.resolve(file.path);
    if (!allowed.some(prefix => filename.startsWith(prefix)) || seen.has(filename) || sha256(await readFile(filename)) !== file.sha256) throw new Error(); seen.add(filename);
  }
  const teams = [];
  for (const relative of ['.local/release-work-team.log', '.local/release-validation-team.log']) {
    const log = await readFile(path.join(root, relative), 'utf8'); const directory = log.split(/\r?\n/)[0]?.replace(/^Team evidence: /, '');
    if (!directory || !path.isAbsolute(directory) || path.dirname(directory) !== path.join(root, '.local', 'agent-teams') || !/^[a-f0-9-]{36}$/.test(path.basename(directory))) throw new Error();
    const filename = path.join(directory, 'results.json'); const result = JSON.parse(await readFile(filename, 'utf8'));
    if (!Array.isArray(result.results) || result.results.length !== 3 || result.results.some(item => !['completed', 'failed', 'cancelled'].includes(item.result.status))) throw new Error();
    teams.push({ path: filename, sha256: sha256(await readFile(filename)), tasks: result.results.map(item => ({ name: item.name, status: item.result.status, sources: item.result.sources, findings: item.result.findings?.length ?? 0 })) });
  }
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 }); let runtime;
  try {
    await client.connect(); const db = client.db('job_monitor');
    runtime = { database: 'job_monitor', projects: await db.collection('researchProjects').countDocuments(), candidates: await db.collection('researchCandidates').countDocuments(),
      enabledSchedules: await db.collection('profiles').countDocuments({ 'schedule.enabled': true }), activeRuns: await db.collection('runs').countDocuments({ active: true }),
      pausedProjects: await db.collection('researchProjects').countDocuments({ status: 'paused' }), inventoryAuthorizations: await db.collection('inventoryRuns').countDocuments(),
      employerRequestsPerformedByEvidenceScript: 0, recordsWrittenByEvidenceScript: 0 };
  } finally { await client.close(); }
  const destination = path.join(root, '.local', 'portable-release-block'); await mkdir(destination); // no silent re-sealing
  await writeFile(path.join(destination, 'verification.json'), JSON.stringify(verification, null, 2), { flag: 'wx' });
  await cp(path.join(root, '.local/portable-release-artifact.json'), path.join(destination, 'artifact.json'));
  await cp(path.join(root, '.local/portable-release-review-assessment.json'), path.join(destination, 'review-assessment.json'));
  for (const [name, bytes] of logs) await writeFile(path.join(destination, name), bytes, { flag: 'wx' });
  await writeFile(path.join(destination, 'historical-integrity.json'), JSON.stringify({ success: true, filesChecked: seen.size, mismatches: [] }, null, 2));
  await writeFile(path.join(destination, 'runtime-state.json'), JSON.stringify(runtime, null, 2));
  const evidence = [];
  for (const name of (await readdir(destination)).sort()) evidence.push({ path: path.join(destination, name), sha256: sha256(await readFile(path.join(destination, name))) });
  const result = { success: true, capturedAt: new Date().toISOString(), revision: verification.revision, sourceFilesChecked: verification.files.length, artifact: receipt, checks: verification.checks,
    historicalFilesChecked: seen.size, runtime, teams, evidence,
    boundaries: ['Local advisory reviewers, not independent security acceptance. Failures/limited review breadth retained.', 'Unsigned portable developer distribution, not native installer/client/pairing completion.', 'No live employer requests, application submission, schedule activation, production restore or private-state migration.', 'Extracted rehearsal reuses already-installed dependencies only; no fresh-machine/device acceptance.'] };
  await writeFile(path.join(destination, 'validation.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ success: true, evidence: destination, revision: result.revision, sourceFilesChecked: result.sourceFilesChecked, historicalFilesChecked: seen.size, runtime }, null, 2));
} catch { console.error('Portable release evidence refused: require final verification, matching inspected/rehearsed artifact, retained team outcomes and unchanged historical blocks. No private error payload printed.'); process.exitCode = 1; }
