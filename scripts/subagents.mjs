import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AGENT_ROLES, SubagentTools } from '../dist/packages/agents/src/index.js';
import { snapshotSources } from '../dist/packages/agents/src/workspace.js';

// No .env loading, shell/model-supplied commands, provider credentials or automatic downloads.
const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node scripts/subagents.mjs --consent --model INSTALLED_MODEL --files relative/source.ts [relative/test.ts ...]\nRuns correctness, security and test reviewers against explicitly selected UTF-8 source files on local Ollama only. Results are advisory, never test-pass or project-completion evidence.');
} else {
  if (args[0] !== '--consent' || args[1] !== '--model' || !args[2] || args[3] !== '--files' || args.length < 5) throw new Error('Use --help for explicit local source-review consent and source selection.');
  const sources = await snapshotSources(root, args.slice(4));
  const tools = new SubagentTools({ model: args[2], consent: true });
  const interrupt = () => { void tools.close(); }; process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    const tasks = AGENT_ROLES.map(role => tools.spawnAgent({ role, sources, objective: `Review selected source for ${role} risks. Prioritize incomplete inventories producing reports, stale ownership, report immutability, failed delivery recovery and authorization bypass. Read exact relevant code before reporting. Identify suspected defects with source quotes and proposed regression tests. Do not invent missing context or assert test results.` }));
    const results = await Promise.all(tasks.map(id => tools.waitAgent(id)));
    const directory = path.join(root, '.local', 'subagents'); await mkdir(directory, { recursive: true });
    const filename = path.join(directory, `${randomUUID()}.json`); const file = await open(filename, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify({ capturedAt: new Date().toISOString(), results, label: 'Separate bounded local-model invocations, not independent human/security acceptance or executed tests.' }, null, 2)); await file.sync(); }
    finally { await file.close(); }
    console.log(JSON.stringify({ evidence: filename, results }, null, 2));
    if (results.some(result => result.status !== 'completed')) process.exitCode = 1;
  } finally { await tools.close(); process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); }
}