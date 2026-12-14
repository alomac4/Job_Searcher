import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Source } from '../../domain/src/index.js';
import { SafeTransport } from './transport.js';

// Immutable image selected from the installed, matching Playwright release.
export const BROWSER_IMAGE = 'mcr.microsoft.com/playwright@sha256:47b510dd9230bf0b9bfc9b20102241e577ea7a99334ab4c3ca19f19770e9b8ea';
export interface InventoryRender { steps: number; maxSteps: number }
export async function renderIsolated(_source: Source, transport: SafeTransport, url: string, inventory?: InventoryRender): Promise<{ url: string; body: string; steps?: number; more?: boolean; traversalWarning?: string; requestFailed?: boolean; unsupportedTraversal?: boolean }> {
  transport.destination(url);
  transport.signal.throwIfAborted();
  const name = `job-monitor-render-${randomUUID()}`;
  const runner = path.resolve('packages/source-adapters/browser-runner.cjs');
  const require = createRequire(import.meta.url);
  const core = path.dirname(realpathSync(createRequire(require.resolve('playwright/package.json')).resolve('playwright-core/package.json')));
  const child = spawn('docker', ['run', '--rm', '--init', '--name', name, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${path.resolve('packages/source-adapters/sandbox/seccomp.json')}`, '--user', 'pwuser', '--pids-limit', '128', '--memory', '768m', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,size=256m', '--mount', `type=bind,src=${runner},dst=/opt/runner.cjs,readonly`, '--mount', `type=bind,src=${core},dst=/opt/playwright-core,readonly`, '-i', BROWSER_IMAGE, 'node', '/opt/runner.cjs'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let settled = false; let result: { url: string; body: string; steps?: number; more?: boolean; traversalWarning?: string; requestFailed?: boolean; unsupportedTraversal?: boolean } | undefined; let bytes = 0; let chain = Promise.resolve(); let requestFailed = false;
    const abort = () => finish(new Error('Rendering cancelled or run deadline exceeded'));
    const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); transport.signal.removeEventListener('abort', abort); if (error) { child.kill(); const cleanup = spawn('docker', ['rm', '-f', name], { stdio: 'ignore', windowsHide: true }); cleanup.on('error', () => {}); reject(error); } else resolve(result!); };
    const timer = setTimeout(() => finish(new Error('Isolated rendering deadline exceeded')), 25000);
    transport.signal.addEventListener('abort', abort, { once: true });
    const lines = createInterface({ input: child.stdout });
    child.stdout.on('data', (data: Buffer) => { bytes += data.length; if (bytes > 4000000) finish(new Error('Browser protocol size limit')); });
    child.stderr.on('data', data => { if (process.env.JOB_MONITOR_BROWSER_DIAGNOSTIC === '1') process.stderr.write(data); });
    lines.on('line', line => {
      chain = chain.then(async () => {
        if (settled) return;
        const message = JSON.parse(line) as { type: string; id: number; url: string; body: string; steps?: number; more?: boolean; traversalWarning?: string; unsupportedTraversal?: boolean };
        if (message.type === 'request') {
          let authorized = false;
          try {
            transport.destination(message.url); authorized = true;
            const response = await transport.get(message.url);
            if (response.url !== message.url) throw new Error('Browser redirects require explicit source configuration');
            child.stdin.write(`${JSON.stringify({ id: message.id, ok: true, contentType: response.contentType, body: Buffer.from(response.body).toString('base64') })}\n`);
          } catch { if (authorized) requestFailed = true; child.stdin.write(`${JSON.stringify({ id: message.id, ok: false })}\n`); }
        } else if (message.type === 'result') {
          transport.destination(message.url);
          if (typeof message.body !== 'string' || Buffer.byteLength(message.body) > 2000000) throw new Error('Invalid rendered body');
          result = { url: message.url, body: message.body, ...(inventory ? { steps: message.steps ?? 0, more: message.more ?? false, requestFailed, unsupportedTraversal: !!message.unsupportedTraversal,
            ...(message.traversalWarning ? { traversalWarning: message.traversalWarning } : {}) } : {}) };
        } else throw new Error('Isolated browser unavailable');
      }).catch(() => finish(new Error('Invalid or failed browser protocol')));
    });
    child.on('error', () => finish(new Error('Docker rendering prerequisite unavailable')));
    child.on('close', code => { void chain.then(() => { if (code !== 0 || !result) finish(new Error('Isolated browser failed; no insecure fallback')); else finish(); }); });
    child.stdin.on('error', () => {});
    child.stdin.write(`${JSON.stringify({ type: 'start', url, ...(inventory ? { inventory } : {}) })}\n`);
  });
}