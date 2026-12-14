import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runAgentTeam, validateTeamManifest } from '../../packages/agents/src/team.js';
import type { AgentCall } from '../../packages/agents/src/index.js';

const assignment = (name: string) => ({ name, role: 'correctness', objective: 'Read the synthetic source; produce grounded advisory review only.', files: ['packages/example.ts'] });
const manifest = () => ({ version: 1, tasks: [assignment('first'), { ...assignment('second'), role: 'security' }] });
test('team assignments are explicit, distinct, bounded and cannot select secret paths or command capabilities', () => {
  assert.equal(validateTeamManifest(manifest()).tasks.length, 2);
  for (const invalid of [null, {}, { ...manifest(), version: 2 }, { ...manifest(), command: 'run-shell' }, { version: 1, tasks: [assignment('one')] },
    { version: 1, tasks: [assignment('same'), assignment('same')] }, { version: 1, tasks: [assignment('ok'), { ...assignment('bad'), role: 'shell' }] },
    ...['assignment', 'results', 'con', 'nul', 'com1', 'lpt9'].map(name => ({ version: 1, tasks: [assignment('ok'), assignment(name)] })),
    { version: 1, tasks: [assignment('ok'), { ...assignment('bad'), files: ['.env'] }] }, { version: 1, tasks: Array.from({ length: 7 }, (_value, index) => assignment(`task-${index}`)) }]) {
    assert.throws(() => validateTeamManifest(invalid));
  }
  const input = manifest(); const validated = validateTeamManifest(input); input.tasks[0]!.files[0] = '.env'; assert.equal(validated.tasks[0]!.files[0], 'packages/example.ts');
});
async function workspace() { const root = await mkdtemp(path.join(tmpdir(), 'job-monitor-team-')); await mkdir(path.join(root, 'packages')); await writeFile(path.join(root, 'packages', 'example.ts'), 'export const synthetic = true;'); return root; }
test('multiple delegated conversations retain separate identities/results and publish each outcome', async () => {
  const root = await workspace(); let calls = 0; const published: string[] = [];
  const call: AgentCall = async (route, body) => {
    calls++;
    if (route === '/api/tags') return { models: [{ name: 'synthetic:local' }] };
    if (route === '/api/show') return { capabilities: ['completion'] };
    const prompt = (body as { prompt: string }).prompt;
    const response = prompt.includes('toolResult') ? { summary: 'Read synthetic source only; no tests executed.', findings: [] } : { tool: { name: 'read_file', path: 'packages/example.ts', startLine: 1, endLine: 1 } };
    return { done: true, done_reason: 'stop', response: JSON.stringify(response) };
  };
  try {
    const outcome = await runAgentTeam(root, manifest(), { model: 'synthetic:local', consent: true, concurrency: 2, call }, async name => { published.push(name); });
    assert.equal(outcome.completed, true); assert.equal(outcome.results.length, 2); assert.equal(new Set(outcome.results.map(item => item.result.id)).size, 2);
    assert.deepEqual(published.sort(), ['first', 'second']); assert.equal(calls, 8); assert.ok(outcome.results.every(item => item.result.tools.length === 1));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('invalid later assignment dispatches no inference and failed/cancelled tasks are retained honestly', async () => {
  const root = await workspace(); let calls = 0;
  try {
    const invalid = manifest(); invalid.tasks[1]!.files = ['packages/missing.ts'];
    await assert.rejects(runAgentTeam(root, invalid, { model: 'synthetic:local', consent: true, call: async () => { calls++; return {}; } })); assert.equal(calls, 0);
    const failed = await runAgentTeam(root, manifest(), { model: 'synthetic:local', consent: true, call: async () => { throw new Error('synthetic unavailable'); } });
    assert.equal(failed.completed, false); assert.ok(failed.results.every(item => item.result.status === 'failed'));
    const controller = new AbortController(); const pending = runAgentTeam(root, manifest(), { model: 'synthetic:local', consent: true, call: async () => { controller.abort(); return new Promise(() => {}); } }, undefined, controller.signal);
    const cancelled = await pending; assert.equal(cancelled.completed, false); assert.ok(cancelled.results.every(item => item.result.status === 'cancelled'));
  } finally { await rm(root, { recursive: true, force: true }); }
});