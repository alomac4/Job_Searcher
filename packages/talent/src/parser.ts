import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { InputError } from '../../domain/src/index.js';
import { BROWSER_IMAGE } from '../../source-adapters/src/browser.js';

let active = false;
export function parserCommand(name: string) {
  if (!/^job-monitor-resume-[a-zA-Z0-9-]+$/.test(name)) throw new InputError('Unsafe parser container name.');
  const require = createRequire(import.meta.url);
  const pdf = path.dirname(realpathSync(require.resolve('pdfjs-dist/package.json'))); const fflate = path.dirname(realpathSync(require.resolve('fflate/package.json')));
  const args = ['run', '--rm', '--init', '--name', name, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', 'pwuser', '--pids-limit', '32', '--memory', '384m', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,noexec,size=16m'];
  for (const [src, dst] of [[path.resolve('packages/talent/resume-runner.mjs'), '/opt/runner.mjs'], [pdf, '/opt/pdfjs'], [fflate, '/opt/fflate']]) args.push('--mount', `type=bind,src=${src},dst=${dst},readonly`);
  args.push('-i', BROWSER_IMAGE, 'timeout', '--signal=KILL', '18s', 'node', '--max-old-space-size=192', '/opt/runner.mjs'); return args;
}
export async function extractResume(kind: 'pdf' | 'docx', data: string): Promise<{ text: string; warning: string }> {
  if (!['pdf', 'docx'].includes(kind) || typeof data !== 'string' || data.length > 1333340 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) throw new InputError('Invalid file. PDF/DOCX only, maximum 1 MB.');
  const bytes = Buffer.from(data, 'base64'); if (bytes.length < 8 || bytes.length > 1000000) throw new InputError('File size must be between 8 bytes and 1 MB.');
  if (active) throw new InputError('Another document is being extracted; try again shortly.'); active = true;
  const name = `job-monitor-resume-${randomUUID()}`;
  try {
    return await new Promise((resolve, reject) => {
      const args = parserCommand(name);
      const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); let output = ''; let finished = false;
      const finish = (error?: string) => {
        if (finished) return; finished = true; clearTimeout(timer);
        if (error) { child.kill(); const cleanup = spawn('docker', ['rm', '-f', name], { stdio: 'ignore', windowsHide: true }); cleanup.on('error', () => {}); reject(new InputError(error)); return; }
        try { const value = JSON.parse(output); if (value.error || typeof value.text !== 'string' || value.text.length > 60000) throw new Error(); resolve(value); }
        catch { reject(new InputError('Unable to extract this document. Paste text instead; encrypted/scanned/malformed files are unsupported.')); }
      };
      const timer = setTimeout(() => finish('Document extraction timed out; paste text instead.'), 20000);
      child.stdout.on('data', chunk => { output += chunk.toString(); if (Buffer.byteLength(output) > 300000) finish('Document output limit.'); });
      child.stderr.on('data', data => { if (process.env.JOB_MONITOR_PARSER_DIAGNOSTIC === '1') process.stderr.write(data); }); child.stdin.on('error', () => {}); child.on('error', () => finish('Docker parser prerequisite unavailable; no unsafe fallback.')); child.on('close', code => finish(code === 0 ? undefined : 'Document extraction failed; encrypted/scanned/malformed files need manual text input.'));
      child.stdin.end(JSON.stringify({ kind, data }));
    });
  } finally { active = false; }
}