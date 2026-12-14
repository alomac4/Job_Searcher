import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { DeviceVault } from '../../packages/storage/src/device-vault.js';
import { deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { TEST_TLS_CERT } from '../device-tls-fixture.js';
test('device vault uses real Windows CurrentUser DPAPI and private new-file publication with no plaintext fallback', {timeout:30000},async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'job-monitor-dpapi-device-'));const file=path.join(dir,'device.vault');const vault=new DeviceVault();const c={format:'job-monitor-device-v1' as const,id:'synthetic-device',secret:deviceSecret(),origin:'https://127.0.0.1:8443',certificate:TEST_TLS_CERT.toString(),fingerprint:new X509Certificate(TEST_TLS_CERT).fingerprint256.replaceAll(':','').toLowerCase()};
  try{if(process.platform!=='win32'){await assert.rejects(vault.save(file,c));return;}await vault.save(file,c);const bytes=await readFile(file);assert.equal(bytes.includes(c.secret),false);assert.equal(bytes.includes(c.origin),false);assert.equal(JSON.parse(bytes.toString()).provider,'job-monitor-windows-dpapi-current-user-v1');assert.deepEqual(await new DeviceVault().read(file),c);await assert.rejects(vault.save(file,c));assert.deepEqual(await readFile(file),bytes);}finally{await rm(dir,{recursive:true,force:true});}
});