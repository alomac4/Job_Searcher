import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parserCommand } from '../../packages/talent/src/parser.js';
const docker = (...args: string[]) => { const r = spawnSync('docker', args, { encoding: 'utf8', timeout: 10000 }); assert.equal(r.status, 0, `Docker ${args[0]} failed`); return r.stdout.trim(); };
test('actual resume parser namespace blocks network and secrets; killed Docker client cleans parser', { timeout: 30000 }, async () => {
  const name = `job-monitor-resume-${randomUUID()}`; const child = spawn('docker', parserCommand(name), { stdio: ['pipe', 'pipe', 'pipe'] }); child.stdout.resume(); child.stderr.resume();
  try {
    let id = ''; for (let i = 0; i < 40; i++) { id = docker('ps', '-q', '--filter', `name=${name}`); if (id) break; await sleep(100); } assert.ok(id);
    const config = JSON.parse(docker('inspect', id))[0]; assert.equal(config.HostConfig.NetworkMode, 'none'); assert.equal(config.HostConfig.ReadonlyRootfs, true); assert.equal(config.Config.User, 'pwuser'); assert.deepEqual(config.HostConfig.CapDrop, ['ALL']); assert.equal(config.HostConfig.Memory, 384 * 1024 * 1024); assert.ok(config.HostConfig.SecurityOpt.includes('no-new-privileges'));
    const binds = config.Mounts.filter((m: { Type: string }) => m.Type === 'bind'); assert.equal(binds.length, 3); assert.ok(binds.every((m: { RW: boolean; Source: string }) => !m.RW && !/\.env|docker\.sock/i.test(m.Source))); assert.equal(config.Config.Env.some((v: string) => /JOB_MONITOR_TOKEN|MONGO_URI/.test(v)), false);
    assert.equal(docker('exec', id, 'node', '-e', "const s=require('node:net').connect({host:'8.8.8.8',port:443});s.on('connect',()=>process.exit(3));s.on('error',()=>{console.log('blocked');process.exit(0)});setTimeout(()=>{console.log('blocked');process.exit(0)},500)"), 'blocked');
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
    let removed = false; for (let i = 0; i < 50; i++) { if (!docker('ps', '-aq', '--filter', `name=${name}`)) { removed = true; break; } await sleep(100); } assert.ok(removed, 'Parser survived client death');
  } finally { if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; } if (docker('ps', '-aq', '--filter', `name=${name}`)) docker('rm', '-f', name); }
});