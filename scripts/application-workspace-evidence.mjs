import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { verifiedSources, sha256, verifyReleaseZip } from './lib/release.mjs';
import { verificationLogs } from './lib/verification.mjs';

// Local read-only acceptance collection. Writes a new evidence block only;
// never runs workers/collectors, sends employer requests or modifies DB state.
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  if (process.argv.length !== 2 || !process.env.MONGO_URI) throw new Error();
  const local = path.join(root, '.local'); const verification = JSON.parse(await readFile(path.join(local, 'verification.json'), 'utf8'));
  await verifiedSources(root, verification);
  const logs = await verificationLogs(root, verification);
  if (verification.checks.length !== 8 || verification.checks.some(check => check.exitCode !== 0)) throw new Error();
  const baseline = JSON.parse(await readFile(path.join(local, 'application-workspace-historical-before.json'), 'utf8'));
  const allowed = ['checkpoint-062', 'public-inventory-block', 'subagent-block', 'application-contacts-block', 'recovery-autofill-block', 'autofill-team-block', 'portable-release-block'].map(name => path.join(local, name) + path.sep);
  if (!Array.isArray(baseline) || !baseline.length) throw new Error(); const seen = new Set();
  for (const file of baseline) {
    const filename = path.resolve(file.path);
    if (!allowed.some(prefix => filename.startsWith(prefix)) || seen.has(filename) || sha256(await readFile(filename)) !== file.sha256) throw new Error(); seen.add(filename);
  }
  const previousValidation = JSON.parse(await readFile(path.join(local, 'portable-release-block/validation.json'), 'utf8'));
  const previousVerification = JSON.parse(await readFile(path.join(local, 'portable-release-block/verification.json'), 'utf8'));
  const previousArtifact = JSON.parse(await readFile(path.join(local, 'portable-release-artifact.json'), 'utf8'));
  const priorArchive = await readFile(path.join(local, 'job-monitor-portable.zip')); const priorManifest = verifyReleaseZip(priorArchive).manifest;
  if (previousValidation.success !== true || previousVerification.success !== true || sha256(priorArchive) !== previousArtifact.sha256 || priorManifest.sourceRevision !== previousVerification.revision) throw new Error();
  const previousRelease = { sha256: previousArtifact.sha256, revision: previousVerification.revision, immutableHistoricalSnapshot: true, matchesCurrentSources: priorManifest.sourceRevision === verification.revision };
  const teams = [];
  for (const name of ['application-workspace-team', 'application-workspace-review-team', 'application-workspace-final-team']) {
    const log = await readFile(path.join(local, `${name}.log`), 'utf8'); const directory = log.split(/\r?\n/)[0]?.replace(/^Team evidence: /, '');
    if (!directory || !path.isAbsolute(directory) || path.dirname(directory) !== path.join(local, 'agent-teams') || !/^[a-f0-9-]{36}$/.test(path.basename(directory))) throw new Error();
    const filename = path.join(directory, 'results.json'); const bytes = await readFile(filename); const result = JSON.parse(bytes.toString());
    if (!Array.isArray(result.results) || result.results.length < 2 || result.results.some(item => !['completed', 'failed', 'cancelled'].includes(item.result.status))) throw new Error();
    teams.push({ path: filename, sha256: sha256(bytes), completed: result.completed, tasks: result.results.map(item => ({ name: item.name, status: item.result.status, sources: item.result.sources, findings: item.result.findings?.length ?? 0 })) });
  }
  const assessment = JSON.parse(await readFile(path.join(local, 'application-workspace-review-assessment.json'), 'utf8'));
  if (assessment.advisoryOnly !== true || !Array.isArray(assessment.assessments)) throw new Error();
  const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 }); let runtime;
  try {
    await client.connect(); const db = client.db('job_monitor');
    runtime = { database: 'job_monitor', researchProjects: await db.collection('researchProjects').countDocuments(), candidates: await db.collection('researchCandidates').countDocuments(),
      enabledSchedules: await db.collection('profiles').countDocuments({ 'schedule.enabled': true }), activeRuns: await db.collection('runs').countDocuments({ active: true }),
      inventoryAuthorizations: await db.collection('inventoryRuns').countDocuments(), employerRequestsPerformedByEvidenceScript: 0, recordsWrittenByEvidenceScript: 0 };
  } finally { await client.close(); }
  const destination = path.join(local, 'application-workspace-block'); await mkdir(destination); // intentionally refuses re-sealing
  await writeFile(path.join(destination, 'verification.json'), JSON.stringify(verification, null, 2), { flag: 'wx' });
  await cp(path.join(local, 'application-workspace-review-assessment.json'), path.join(destination, 'review-assessment.json'));
  for (const [name, bytes] of logs) await writeFile(path.join(destination, name), bytes, { flag: 'wx' });
  await writeFile(path.join(destination, 'historical-integrity.json'), JSON.stringify({ success: true, filesChecked: seen.size, mismatches: [], previousRelease }, null, 2));
  await writeFile(path.join(destination, 'runtime-state.json'), JSON.stringify(runtime, null, 2));
  const evidence = []; for (const name of (await readdir(destination)).sort()) evidence.push({ path: path.join(destination, name), sha256: sha256(await readFile(path.join(destination, name))) });
  const validation = { success: true, capturedAt: new Date().toISOString(), revision: verification.revision, sourceFilesChecked: verification.files.length, checks: verification.checks, historicalFilesChecked: seen.size, previousRelease, runtime, teams, evidence,
    boundaries: ['Advisory source-only teams; failed initial dashboard review retained, retry separate. No delegated editing/test execution or independent security acceptance.',
      'Manual selected-contact review/clipboard preparation only. No trusted native host, integrated employer-page autofill or remote pairing delivered.',
      'No employer traffic, submissions, schedule activation, production restore, private-state migration or historical evidence resealing.',
      'Previous portable ZIP remains historical, not current-source release. No new native installer or fresh-machine/device acceptance claimed.'] };
  await writeFile(path.join(destination, 'validation.json'), JSON.stringify(validation, null, 2));
  console.log(JSON.stringify({ success: true, evidence: destination, revision: verification.revision, historicalFilesChecked: seen.size, previousRelease, runtime }, null, 2));
} catch { console.error('Manual workspace evidence refused: require current full verification, retained team outcomes/assessment, unchanged historical evidence and valid historical portable archive. No private error payload printed.'); process.exitCode = 1; }
