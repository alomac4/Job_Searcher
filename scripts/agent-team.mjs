import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { snapshotSources } from '../dist/packages/agents/src/workspace.js';
import { runAgentTeam, validateTeamManifest } from '../dist/packages/agents/src/team.js';
import { writePrivateBackupFile } from '../dist/packages/storage/src/backup-files.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log('node scripts/agent-team.mjs --consent --model INSTALLED_MODEL --tasks scripts/continuation-tasks.json [--concurrency 1|2]\nDelegates two to six explicit source-only local-model tasks; does not load .env, install models, execute commands or edit sources. Integrator implementation/testing remains required.');
} else {
  let directory;
  const controller = new AbortController(); const interrupt = () => controller.abort();
  try {
    if (args[0] !== '--consent' || args[1] !== '--model' || !args[2] || args[3] !== '--tasks' || !args[4]
      || ![5, 7].includes(args.length) || args.length === 7 && (args[5] !== '--concurrency' || !['1', '2'].includes(args[6]))) throw new Error('Invalid team command.');
    const selected = await snapshotSources(root, [args[4]]); const manifest = validateTeamManifest(JSON.parse(selected[0].text));
    directory = path.join(root, '.local', 'agent-teams', randomUUID()); await mkdir(directory, { recursive: true });
    const publish = (name, value) => writePrivateBackupFile(path.join(directory, `${name}.json`), Buffer.from(JSON.stringify(value, null, 2)));
    await publish('assignment', { startedAt: new Date().toISOString(), model: args[2], manifest, concurrency: Number(args[6] ?? '1'), manifestSource: { path: selected[0].path, sha256: selected[0].sha256 } });
    process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
    console.log(`Team evidence: ${directory}`);
    const outcome = await runAgentTeam(root, manifest, { consent: true, model: args[2], concurrency: Number(args[6] ?? '1') }, async (name, result) => {
      await publish(name, result); console.log(`${name}: ${result.status}`);
    }, controller.signal);
    await publish('results', { finishedAt: new Date().toISOString(), ...outcome });
    if (!outcome.completed) process.exitCode = 1;
  } catch { console.error('Team dispatch failed or was cancelled. Check explicit source paths, manifest, installed local model and task budgets. No sensitive error payload or automatic fallback.'); process.exitCode = 1; }
  finally { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); }
}