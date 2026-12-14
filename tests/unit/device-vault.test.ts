import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DeviceVault, validateDeviceCredential, type DeviceEncryption } from '../../packages/storage/src/device-vault.js';
import { deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { TEST_TLS_CERT, TEST_ROTATED_CERT } from '../device-tls-fixture.js';
import { deviceCertificate } from '../../packages/domain/src/device-transport.js';
const pin = (cert: Buffer) => new X509Certificate(cert).fingerprint256.replaceAll(':','').toLowerCase();
function encryption(): DeviceEncryption { const key = randomBytes(32); return { id: 'synthetic-authenticated-provider-not-dpapi',
  async encrypt(text) { const iv=randomBytes(12); const cipher=createCipheriv('aes-256-gcm',key,iv); return Buffer.concat([iv,cipher.update(text),cipher.final(),cipher.getAuthTag()]); },
  async decrypt(bytes) { const b=Buffer.from(bytes); const cipher=createDecipheriv('aes-256-gcm',key,b.subarray(0,12)); cipher.setAuthTag(b.subarray(-16)); return Buffer.concat([cipher.update(b.subarray(12,-16)),cipher.final()]).toString(); } }; }
const credential = () => ({ format: 'job-monitor-device-v1' as const, id:'test-device', origin:'https://127.0.0.1:8443',certificate:TEST_TLS_CERT.toString(),fingerprint:pin(TEST_TLS_CERT),secret:deviceSecret() });
test('device vault wraps an exact purpose/schema and fails closed on malformed, plaintext, tampered or wrong-provider envelopes', async () => {
  const dir=await mkdtemp(path.join(tmpdir(),'job-monitor-vault-unit-')); const provider=encryption(); const vault=new DeviceVault(provider); const c=credential(); const file=path.join(dir,'vault.json');
  try {
    await vault.save(file,c); const bytes=await readFile(file); assert.equal(bytes.includes(c.secret),false); assert.deepEqual(await vault.read(file),c);
    await assert.rejects(vault.save(file,c)); assert.deepEqual(await readFile(file),bytes);
    const bad=path.join(dir,'bad.json');
    for (const content of [JSON.stringify(c),JSON.stringify({...JSON.parse(bytes.toString()),provider:'other'}),JSON.stringify({...JSON.parse(bytes.toString()),extra:true}),JSON.stringify({...JSON.parse(bytes.toString()),sealed:'not base64'}),'[]']) { await writeFile(bad,content); await assert.rejects(vault.read(bad)); }
    const envelope=JSON.parse(bytes.toString()); const sealed=Buffer.from(envelope.sealed,'base64'); sealed[20]!^=1; await writeFile(bad,JSON.stringify({...envelope,sealed:sealed.toString('base64')})); await assert.rejects(vault.read(bad));
    await assert.rejects(new DeviceVault(encryption()).read(file));
    const invalid=new DeviceVault({...provider,async decrypt(){return JSON.stringify({purpose:'other',credential:c});}}); await assert.rejects(invalid.read(file),/purpose/);
    const unavailable=new DeviceVault({id:'unavailable',async encrypt(){throw Error('unavailable');},async decrypt(){throw Error('unavailable');}}); await assert.rejects(unavailable.save(path.join(dir,'never.json'),c));
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('device vault validates certificate/host/pin and exact connection fields without requiring old trust still be current', () => {
  const c=credential(); assert.deepEqual(validateDeviceCredential(c),c);
  for (const value of [{...c,extra:true},{...c,secret:'bad'},{...c,origin:'http://127.0.0.1:8443'},{...c,origin:'https://wrong.example:8443'},{...c,fingerprint:'0'.repeat(64)},{...c,certificate:'bad'},{...c,id:'../bad'}]) assert.throws(()=>validateDeviceCredential(value));
});
test('explicit migration and certificate re-trust preserve source identity and never overwrite either file', async () => {
  const dir=await mkdtemp(path.join(tmpdir(),'job-monitor-retrust-unit-')); const vault=new DeviceVault(encryption()); const c=credential(); const plain=path.join(dir,'plain.json'); const old=path.join(dir,'old.json'); const next=path.join(dir,'next.json');
  try {
    await writeFile(plain,JSON.stringify(c)); await assert.rejects(vault.importPlaintext(plain,old,false)); await vault.importPlaintext(plain,old,true); assert.equal((await readFile(plain)).toString(),JSON.stringify(c));
    const bytes=await readFile(old); await assert.rejects(vault.retrust(old,next,TEST_ROTATED_CERT.toString(),pin(TEST_ROTATED_CERT),false));
    await assert.rejects(vault.retrust(old,next,TEST_ROTATED_CERT.toString(),'0'.repeat(64),true)); await assert.rejects(vault.retrust(old,next,TEST_TLS_CERT.toString(),pin(TEST_TLS_CERT),true));
    const result=await vault.retrust(old,next,TEST_ROTATED_CERT.toString(),pin(TEST_ROTATED_CERT),true); assert.equal(result.networkRequests,0); const updated=await vault.read(next);
    assert.equal(updated.id,c.id);assert.equal(updated.secret,c.secret);assert.equal(updated.origin,c.origin);assert.equal(updated.fingerprint,pin(TEST_ROTATED_CERT));assert.deepEqual(await readFile(old),bytes);
    await assert.rejects(vault.retrust(old,next,TEST_ROTATED_CERT.toString(),pin(TEST_ROTATED_CERT),true));await assert.rejects(vault.retrust(old,old,TEST_ROTATED_CERT.toString(),pin(TEST_ROTATED_CERT),true));assert.deepEqual(await readFile(old),bytes);
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('replacement trust rejects wrong host, not-yet-valid and expired identities including invalid clocks', () => {
  const cert=new X509Certificate(TEST_ROTATED_CERT);const from=cert.validFromDate.getTime();const to=cert.validToDate.getTime();
  assert.throws(()=>deviceCertificate(TEST_ROTATED_CERT,'https://wrong.example:8443',from+1),/match/);
  for(const now of [from-1,to,Number.NaN,Number.POSITIVE_INFINITY])assert.throws(()=>deviceCertificate(TEST_ROTATED_CERT,'https://127.0.0.1:8443',now),/expired/);
});