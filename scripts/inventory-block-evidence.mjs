import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { sourceInventory, verificationLogs } from './lib/verification.mjs';

// Local read-only runtime snapshot and source/evidence integrity checks. This
// script never executes an employer request or changes production records.
if (process.argv.slice(2).some(arg => !['--subagent-block', '--continuation-block', '--release-block', '--team-block'].includes(arg)) || process.argv.length > 3) throw new Error('Supported options: --subagent-block, --continuation-block, --release-block or --team-block (preserves previous block evidence).');
const subagentBlock = process.argv.includes('--subagent-block');
const continuationBlock = process.argv.includes('--continuation-block');
const releaseBlock = process.argv.includes('--release-block');
const teamBlock = process.argv.includes('--team-block');
const root = path.resolve(teamBlock ? '.local/autofill-team-block' : releaseBlock ? '.local/recovery-autofill-block' : continuationBlock ? '.local/application-contacts-block' : subagentBlock ? '.local/subagent-block' : '.local/public-inventory-block'); await mkdir(root);
const verification = JSON.parse(await readFile('.local/verification.json', 'utf8'));
const checkNames = ['typecheck', 'build', 'web-typecheck', 'web-build', 'unit', 'integration', 'system', 'production-audit'];
if (!verification.success || verification.checks.length !== checkNames.length || checkNames.some(name => {
  const checks = verification.checks.filter(check => check.name === name);
  return checks.length !== 1 || checks[0].exitCode !== 0 || ['unit', 'integration', 'system'].includes(name) && (!checks[0].tests || checks[0].tests !== checks[0].passed || checks[0].skipped);
})) throw new Error('A completed successful full sequential verification is required.');
const logs = await verificationLogs(process.cwd(), verification);
const mismatches = [];
const currentFiles = (await sourceInventory(process.cwd())).map(file => file.path);
const expectedPaths = new Set(verification.files.map(file => file.path));
for (const filename of currentFiles) if (!expectedPaths.has(filename)) mismatches.push(`unverified-added-file:${filename}`);
for (const file of verification.files) {
  if (!currentFiles.includes(file.path)) { mismatches.push(`missing-file:${file.path}`); continue; }
  const digest = createHash('sha256').update(await readFile(path.resolve(file.path))).digest('hex'); if (digest !== file.sha256) mismatches.push(file.path);
}
if (createHash('sha256').update(JSON.stringify(verification.files)).digest('hex') !== verification.revision) mismatches.push('verification-revision-mismatch');
const before = JSON.parse(await readFile('.local/checkpoint-062/final-verified.json', 'utf8'));
const previousEvidence = [];
async function inspect(value) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.path === 'string' && typeof value.sha256 === 'string' && value.path.startsWith('.local/checkpoint-062/')) {
    const bytes = await readFile(path.resolve(value.path));
    previousEvidence.push({ path: value.path, matches: createHash('sha256').update(bytes).digest('hex') === value.sha256 });
  }
  for (const child of Object.values(value)) if (child && typeof child === 'object') await inspect(child);
}
await inspect(before);
if (!previousEvidence.length) throw new Error('Historical manifest contained no checkpoint evidence; refusing vacuous integrity success.');
const client = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
let snapshot;
try {
  await client.connect(); const db = client.db('job_monitor');
  snapshot = { capturedAt: new Date().toISOString(), database: 'job_monitor',
    projects: await db.collection('researchProjects').countDocuments(), candidates: await db.collection('researchCandidates').countDocuments(),
    approvedOrigins: await db.collection('researchCandidates').countDocuments({ approvedOrigin: { $exists: true } }),
    enabledSchedules: await db.collection('profiles').countDocuments({ 'schedule.enabled': true }), activeRuns: await db.collection('runs').countDocuments({ active: true }),
    projectStages: await db.collection('researchProjects').aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    livePilotRecords: await db.collection('employerPilots').countDocuments(), inventoryAuthorizations: await db.collection('inventoryRuns').countDocuments(),
    inventoryReports: await db.collection('inventoryReports').countDocuments(), employerRequestsPerformedByEvidenceScript: 0 };
} finally { await client.close(); }
await writeFile(path.join(root, 'runtime-state.json'), JSON.stringify(snapshot, null, 2));
await writeFile(path.join(root, 'verification.json'), JSON.stringify(verification, null, 2), { flag: 'wx' });
for (const [name, bytes] of logs) await writeFile(path.join(root, name), bytes, { flag: 'wx' });
let subagentReviews;
let teamReviews;
if (teamBlock) {
  const reviews = [];
  for (const folder of ['agent-teams', 'continuation-team']) {
    for (const directory of (await readdir(path.join('.local', folder))).filter(name => /^[a-f0-9-]{36}$/.test(name)).sort()) {
      const filename = path.resolve('.local', folder, directory, 'results.json');
      const bytes = await readFile(filename); const parsed = JSON.parse(bytes.toString());
      if (!Array.isArray(parsed.results) || !parsed.results.length) throw new Error('Empty or malformed delegated-team evidence.');
      reviews.push({ path: filename, sha256: createHash('sha256').update(bytes).digest('hex'), tasks: parsed.results.map(item => {
        if (!item.name || !item.result || !['completed', 'failed', 'cancelled'].includes(item.result.status)) throw new Error('Incomplete delegated-team evidence.');
        return { name: item.name, role: item.result.role, status: item.result.status, sources: item.result.sources, findings: item.result.findings?.length ?? 0 };
      }) });
    }
  }
  if (!reviews.length) throw new Error('No actual delegated-team evidence available.');
  teamReviews = { reviews, label: 'Actual local advisory task outcomes, including failures; not independent acceptance or executed tests. No unanimous review requirement or success relabeling.' };
  await writeFile(path.join(root, 'team-reviews.json'), JSON.stringify(teamReviews, null, 2));
  await cp('.local/autofill-team-review-assessment.json', path.join(root, 'review-assessment.json'));
  const historical = JSON.parse(await readFile('.local/autofill-team-historical-before.json', 'utf8'));
  if (!Array.isArray(historical) || !historical.length) throw new Error('Missing preserved block evidence baseline.');
  const allowed = ['checkpoint-062', 'public-inventory-block', 'subagent-block', 'application-contacts-block', 'recovery-autofill-block'].map(name => path.resolve('.local', name) + path.sep);
  const seen = new Set();
  for (const item of historical) {
    const filename = path.resolve(item.path);
    if (seen.has(filename) || !allowed.some(prefix => filename.startsWith(prefix)) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Invalid historical evidence baseline entry.');
    seen.add(filename);
    if (createHash('sha256').update(await readFile(filename)).digest('hex') !== item.sha256) throw new Error('Historical block evidence changed.');
  }
  await writeFile(path.join(root, 'historical-integrity.json'), JSON.stringify({ success: true, filesChecked: seen.size, mismatches: [] }, null, 2));
}
if (subagentBlock) {
  const reviews = [];
  for (const name of (await readdir('.local/subagents')).filter(name => /^[a-f0-9-]+\.json$/.test(name)).sort()) {
    const filename = path.resolve('.local/subagents', name); const bytes = await readFile(filename); const parsed = JSON.parse(bytes.toString());
    reviews.push({ path: filename, sha256: createHash('sha256').update(bytes).digest('hex'), capturedAt: parsed.capturedAt,
      tasks: parsed.results.map(result => ({ role: result.role, status: result.status, turns: result.turns, sourceSnapshots: result.sources, findings: result.findings?.length ?? 0 })),
      note: 'Source snapshots describe only that review; failed attempts retained; findings are advisory, not independent acceptance or executed tests.' });
  }
  subagentReviews = { reviews, hasThreeCompletedReviewers: reviews.some(review => ['correctness', 'security', 'tests'].every(role => review.tasks.some(task => task.role === role && task.status === 'completed'))) };
  await writeFile(path.join(root, 'subagent-reviews.json'), JSON.stringify(subagentReviews, null, 2));
}
const evidence = [];
for (const name of (await readdir(root)).sort()) {
  if (name === 'validation.json') continue;
  const bytes = await readFile(path.join(root, name)); evidence.push({ path: path.join(root, name), sha256: createHash('sha256').update(bytes).digest('hex') });
}
const result = { success: verification.success && !mismatches.length && previousEvidence.every(item => item.matches) && (!subagentBlock || subagentReviews.hasThreeCompletedReviewers), capturedAt: new Date().toISOString(),
  revision: verification.revision, sourceFilesChecked: verification.files.length, sourceMismatches: mismatches, historicalEvidence: previousEvidence, checks: verification.checks,
  runtime: snapshot, evidence, ...(subagentReviews ? { subagentReviews } : {}), ...(teamReviews ? { teamReviews } : {}), boundaries: ['No live employer/ATS requests during implementation/validation', 'No new standing authorization or automatic pilot rerun',
    'No provider login, credential-store integration, Search service or production data migration', 'Local file and synthetic browser receipt validated; email/mobile push unconfigured',
    teamBlock ? 'One coding integrator plus bounded local advisory team tasks; failures retained separately under .local/agent-teams and .local/continuation-team. Saved-contact session binding tested with synthetic browser/DB fixtures; no trusted native host, production recovery or live ATS/device acceptance.' : releaseBlock ? 'Bounded encrypted backup/recovery rehearsed only on synthetic test data; browser-only contact page agent fixture-tested, no trusted native host or real ATS/device acceptance; no new local-model review claimed' : continuationBlock ? 'Application contact preparation and worker delivery isolation; no native autofill or new local-model review claimed; previous reviews cover only their recorded source snapshots' : subagentBlock ? 'One coding integrator; local-model source-review tools added, advisory reviews are not independent acceptance or executed tests' : 'Original block used one integrator; no independent subagent tool was available then'] };
await writeFile(path.join(root, 'validation.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ success: result.success, sourceFilesChecked: result.sourceFilesChecked, mismatches, previousEvidenceChecked: previousEvidence.length, runtime: snapshot }, null, 2));
if (!result.success) process.exitCode = 1;
