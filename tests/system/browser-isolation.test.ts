import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

const docker = (...args: string[]) => { const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 10000 }); assert.equal(r.status, 0, `Docker ${args[0]} failed`); return r.stdout.trim(); };
test('OS-killed renderer broker leaves no container; actual namespace has no network, capabilities, secrets or writable mounts', { timeout: 40000 }, async () => {
  const existing = new Set(docker('ps', '-q', '--filter', 'name=job-monitor-render-').split('\n').filter(Boolean));
  const child = spawn(process.execPath, ['dist/tests/system/browser-child.js'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let container: string | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Browser did not reach dispatch')), 15000);
      child.stdout.on('data', value => { if (String(value).includes('BROWSER_STARTED')) { clearTimeout(timer); resolve(); } });
      child.on('error', reject); child.on('exit', () => { clearTimeout(timer); reject(new Error('Browser child exited before kill')); });
    });
    container = docker('ps', '-q', '--filter', 'name=job-monitor-render-').split('\n').find(id => id && !existing.has(id)); assert.ok(container);
    const config = JSON.parse(docker('inspect', container))[0] as { Config: { User: string; Env: string[] }; HostConfig: { NetworkMode: string; ReadonlyRootfs: boolean; CapDrop: string[]; SecurityOpt: string[]; Memory: number }; Mounts: { Source: string; RW: boolean; Destination: string }[] };
    assert.equal(config.HostConfig.NetworkMode, 'none'); assert.equal(config.HostConfig.ReadonlyRootfs, true); assert.equal(config.Config.User, 'pwuser');
    assert.deepEqual(config.HostConfig.CapDrop, ['ALL']); assert.ok(config.HostConfig.SecurityOpt.some(value => value.startsWith('no-new-privileges'))); assert.ok(config.HostConfig.Memory <= 768 * 1024 * 1024);
    assert.equal(config.Mounts.length, 2); assert.ok(config.Mounts.every(m => !m.RW && !/\.env|docker\.sock/.test(m.Source)));
    assert.equal(config.Config.Env.some(value => /MONGO_URI|JOB_MONITOR_TOKEN|TEST_MONGO_URI/.test(value)), false);
    assert.equal(docker('exec', container, 'node', '-e', "const net=require('node:net');const s=net.connect({host:'8.8.8.8',port:443});s.on('connect',()=>process.exit(3));s.on('error',()=>{console.log('network-blocked');process.exit(0)});setTimeout(()=>{console.log('network-blocked');s.destroy();process.exit(0)},500)"), 'network-blocked');
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
    for (let i = 0; i < 100; i++) { if (!docker('ps', '-aq', '--filter', `id=${container}`)) return; await sleep(100); }
    assert.fail('Renderer container survived broker process death');
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; }
    if (container && docker('ps', '-aq', '--filter', `id=${container}`)) docker('rm', '-f', container);
  }
});