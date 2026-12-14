import { InputError } from '../../domain/src/index.js';
import { AGENT_ROLES, SubagentTools, type AgentCall, type AgentResult, type AgentRole } from './index.js';
import { snapshotSources, sourcePath } from './workspace.js';

export interface TeamAssignment { name: string; role: AgentRole; objective: string; files: string[] }
export interface TeamManifest { version: 1; tasks: TeamAssignment[] }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function keys(value: Record<string, unknown>, expected: string[]) { return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key)); }
export function validateTeamManifest(input: unknown): TeamManifest {
  if (!object(input) || !keys(input, ['version', 'tasks']) || input.version !== 1 || !Array.isArray(input.tasks) || input.tasks.length < 2 || input.tasks.length > 6) throw new InputError('Use a version-1 team manifest with two to six explicit assignments.');
  const names = new Set<string>();
  const tasks: TeamAssignment[] = input.tasks.map(task => {
    if (!object(task) || !keys(task, ['name', 'role', 'objective', 'files']) || typeof task.name !== 'string' || !/^[a-z][a-z0-9-]{0,59}$/.test(task.name) || names.has(task.name)
      || ['assignment', 'results', 'con', 'prn', 'aux', 'nul'].includes(task.name) || /^(?:com|lpt)[1-9]$/.test(task.name)
      || !AGENT_ROLES.includes(task.role as AgentRole) || typeof task.objective !== 'string' || !task.objective.trim() || task.objective.length > 2000
      || !Array.isArray(task.files) || !task.files.length || task.files.length > 16 || new Set(task.files).size !== task.files.length || task.files.some((file: unknown) => typeof file !== 'string')) throw new InputError('Invalid, duplicate or unsupported team assignment.');
    names.add(task.name);
    return { name: task.name, role: task.role as AgentRole, objective: task.objective, files: task.files.map((file: string) => sourcePath(file)) };
  });
  return { version: 1, tasks };
}
export async function runAgentTeam(root: string, input: unknown, options: { model: string; consent: boolean; concurrency?: number; call?: AgentCall },
  onResult?: (name: string, result: AgentResult) => Promise<void>, signal?: AbortSignal) {
  const manifest = validateTeamManifest(input);
  const tools = new SubagentTools({ ...options, timeoutMs: 180000, maxTurns: 8 });
  let dispatched = false;
  const cancel = () => { if (dispatched) void tools.close(); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    // Snapshot every assignment before starting inference; an invalid source in
    // a later assignment cannot leave a partially dispatched team.
    const selected = await Promise.all(manifest.tasks.map(async task => ({ task, sources: await snapshotSources(root, task.files) })));
    signal?.throwIfAborted();
    const tasks = selected.map(({ task, sources }) => ({ name: task.name, id: tools.spawnAgent({ role: task.role, objective: task.objective, sources }) }));
    dispatched = true; if (signal?.aborted) cancel();
    const results = await Promise.all(tasks.map(async task => {
      const result = await tools.waitAgent(task.id); await onResult?.(task.name, result); return { name: task.name, result };
    }));
    return { results, completed: results.every(item => item.result.status === 'completed'), label: 'Bounded local source-review team; no agent shell, writes or test execution. Integrator must reproduce findings. Failures retained.' };
  } finally { signal?.removeEventListener('abort', cancel); await tools.close(); }
}