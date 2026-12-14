import { readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const group = process.argv[2];
if (!['unit', 'integration', 'system'].includes(group)) throw new Error('Unknown test group');
const directory = path.resolve('dist', 'tests', group);
const files = (await readdir(directory)).filter(name => name.endsWith('.test.js')).map(name => path.join(directory, name));
if (files.length === 0) throw new Error('Zero test files: refusing a successful test exit');
const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', ...files], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
let output = '';
child.stdout.on('data', data => { output += data; process.stdout.write(data); });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => {
  const count = Number(output.match(/^# tests (\d+)$/m)?.[1] ?? 0);
  const passed = Number(output.match(/^# pass (\d+)$/m)?.[1] ?? 0);
  if (code !== 0 || count === 0 || passed === 0) process.exitCode = 1;
});