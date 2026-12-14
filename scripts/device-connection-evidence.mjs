import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { verifiedSources, sha256, verifyReleaseZip } from './lib/release.mjs';
import { verificationLogs } from './lib/verification.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  if (process.argv.length !== 2 || !process.env.MONGO_URI) throw new Error();
  const local = path.join(root, '.local'); const verification = JSON.parse(await readFile(path.join(local, 'verification.json'), 'utf8'));
  await verifiedSources(root, verification);
  const logs = await verificationLogs(root, verification);
  if (verification.checks.length !== 8 || verification.checks.some(check => check.exitCode !== 0)) throw new Error();
  const baseline = JSON.parse(await readFile(path.join(local, 'device-connection-historical-before.json'), 'utf8'));
  const allowed = ['checkpoint-062', 'public-inventory-block', 'subagent-block', 'application-contacts-block', 'recovery-autofill-block', 'autofill-team-block', 'portable-release-block', 'application-workspace-block'].map(name => path.join(local, name) + path.sep);
  if (!Array.isArray(baseline) || !baseline.length) throw new Error(); const seen = new Set();
  for (const item of baseline) { const file = path.resolve(item.path); if (!allowed.some(prefix => file.startsWith(prefix)) || seen.has(file) || sha256(await readFile(file)) !== item.sha256) throw new Error(); seen.add(file); }
  const previous = JSON.parse(await readFile(path.join(local, 'application-workspace-block/validation.json'), 'utf8'));
  for (const item of previous.evidence) if (sha256(await readFile(item.path)) !== item.sha256) throw new Error();
  const priorArchive = await readFile(path.join(local, 'job-monitor-portable.zip')); const historicalManifest = verifyReleaseZip(priorArchive).manifest;
  const priorArtifact = JSON.parse(await readFile(path.join(local, 'portable-release-artifact.json'), 'utf8'));
  if (sha256(priorArchive) !== priorArtifact.sha256) throw new Error();
  const currentArchive = await readFile(path.join(local, 'job-monitor-device-foundation-portable.zip')); const currentManifest = verifyReleaseZip(currentArchive).manifest;
  if (currentManifest.sourceRevision !== verification.revision) throw new Error();
  const releases = { historical: { sha256: sha256(priorArchive), revision: historicalManifest.sourceRevision, matchesCurrentSources: historicalManifest.sourceRevision === verification.revision },
    current: { sha256: sha256(currentArchive), revision: currentManifest.sourceRevision, bytes: currentArchive.length, inspected: true, freshMachineAccepted: false, nativeInstaller: false } };
  const teams = [];
  for (const name of ['device-connection-work-team', 'device-connection-review-team']) {
    const log = await readFile(path.join(local, `${name}.log`), 'utf8'); const directory = log.split(/\r?\n/)[0]?.replace(/^Team evidence: /, '');
    if (!directory || !path.isAbsolute(directory) || path.dirname(directory) !== path.join(local, 'agent-teams') || !/^[a-f0-9-]{36}$/.test(path.basename(directory))) throw new Error();
    const file = path.join(directory, 'results.json'); const bytes = await readFile(file); const outcome = JSON.parse(bytes.toString());
    if (!Array.isArray(outcome.results) || outcome.results.length < 2 || outcome.results.some(item => !['completed', 'failed', 'cancelled'].includes(item.result.status))) throw new Error();
    teams.push({ path: file, sha256: sha256(bytes), completed: outcome.completed, tasks: outcome.results.map(item => ({ name: item.name, status: item.result.status, sources: item.result.sources, tools: item.result.tools, findings: item.result.findings?.length ?? 0 })) });
  }
  const assessment = JSON.parse(await readFile(path.join(local, 'device-connection-review-assessment.json'), 'utf8')); if (assessment.advisoryOnly !== true || !Array.isArray(assessment.assessments)) throw new Error();
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 }); let runtime;
  try {
    await client.connect(); const db = client.db('job_monitor');
    runtime = { database: 'job_monitor', enabledSchedules: await db.collection('profiles').countDocuments({ 'schedule.enabled': true }), activeRuns: await db.collection('runs').countDocuments({ active: true }),
      devicePairingRecords: await db.collection('devicePairings').countDocuments(), researchCandidates: await db.collection('researchCandidates').countDocuments(), employerRequestsPerformedByEvidenceScript: 0, recordsWrittenByEvidenceScript: 0 };
  } finally { await client.close(); }
  const destination = path.join(local, 'device-connection-block'); await mkdir(destination); // refuses resealing
  await writeFile(path.join(destination, 'verification.json'), JSON.stringify(verification, null, 2), { flag: 'wx' }); await cp(path.join(local, 'device-connection-review-assessment.json'), path.join(destination, 'review-assessment.json'));
  for (const [name, bytes] of logs) await writeFile(path.join(destination, name), bytes, { flag: 'wx' });
  await writeFile(path.join(destination, 'historical-integrity.json'), JSON.stringify({ success: true, filesChecked: seen.size, mismatches: [], releases }, null, 2));
  await writeFile(path.join(destination, 'runtime-state.json'), JSON.stringify(runtime, null, 2));
  const evidence = []; for (const name of (await readdir(destination)).sort()) evidence.push({ path: path.join(destination, name), sha256: sha256(await readFile(path.join(destination, name))) });
  await writeFile(path.join(destination, 'validation.json'), JSON.stringify({ success: true, capturedAt: new Date().toISOString(), revision: verification.revision, checks: verification.checks, historicalFilesChecked: seen.size, runtime, releases, teams, evidence,
    boundaries: ['Read-only pairing/TLS/Node client foundation; not native clients, OS secure storage, production remote-security or device acceptance.', 'Advisory teams, including retained failure and limited coverage; findings independently assessed, not independent security approval.',
      'No employer requests/submissions, schedule activation, production restore or automatically exposed listener.', 'New developer portable ZIP inspected; no fresh-machine install/native acceptance. Historical ZIP/evidence never overwritten.'] }, null, 2));
  console.log(JSON.stringify({ success: true, evidence: destination, revision: verification.revision, historicalFilesChecked: seen.size, releases, runtime }, null, 2));
} catch { console.error('Device evidence refused: require current complete verification, inspected current and historical archives, unchanged historical evidence and assessed team outcomes. No private error payload printed.'); process.exitCode = 1; }
