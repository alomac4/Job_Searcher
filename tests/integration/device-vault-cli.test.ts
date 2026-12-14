import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { X509Certificate } from 'node:crypto';
import { buildDeviceGateway } from '../../apps/server/src/device-gateway.js';
import { DevicePairings } from '../../packages/storage/src/device-pairings.js';
import { DeviceVault } from '../../packages/storage/src/device-vault.js';
import { writePrivateBackupFile } from '../../packages/storage/src/backup-files.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
import { TEST_TLS_CERT, TEST_TLS_KEY, TEST_ROTATED_CERT } from '../device-tls-fixture.js';
async function port(){const s=createServer();await new Promise<void>(resolve=>s.listen(0,'127.0.0.1',resolve));const p=(s.address() as {port:number}).port;await new Promise<void>(resolve=>s.close(()=>resolve()));return p;}
test('protected CLI persists DPAPI before enrollment, refuses clobber before consuming invitations, and re-trusts offline into a new file', {timeout:60000},async()=>{
  if(process.platform!=='win32')return;
  const store=await testStore();const p=await store.createProfile(profileInput(),NOW);const devices=new DevicePairings(store,TOKEN);const invitation=await devices.invite(p._id,'Protected CLI',true,true);const dir=await mkdtemp(path.join(tmpdir(),'job-monitor-protected-cli-'));const origin=`https://127.0.0.1:${await port()}`;
  const gateway=await buildDeviceGateway(store,TOKEN,{origin,cert:TEST_TLS_CERT,key:TEST_TLS_KEY});await gateway.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});let closed=false;
  const invoke=(...args:string[]):Promise<{code:number|null;output:string}>=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.resolve('scripts/device-vault.mjs'),...args],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,JOB_MONITOR_TOKEN:undefined}});let output='';child.stdout.on('data',b=>{output+=b;});child.stderr.on('data',b=>{output+=b;});child.on('error',reject);child.on('close',code=>resolve({code,output}));});
  const fingerprint=(cert:Buffer)=>new X509Certificate(cert).fingerprint256.replaceAll(':','').toLowerCase();
  try{
    const cert=path.join(dir,'cert.pem');const req=path.join(dir,'invitation.json');const vault=path.join(dir,'credential.vault');const occupied=path.join(dir,'occupied.vault');await writePrivateBackupFile(cert,TEST_TLS_CERT);await writePrivateBackupFile(req,Buffer.from(JSON.stringify({origin,certificateFile:cert,fingerprint:fingerprint(TEST_TLS_CERT),id:invitation.device.id,invitation:invitation.invitation,confirmed:true})));await writePrivateBackupFile(occupied,Buffer.from('preserve'));
    const failed=await invoke('enroll','--request',req,'--output',occupied);assert.equal(failed.code,1);assert.equal((await devices.rows.findOne({_id:invitation.device.id}))?.state,'invited');assert.equal((await readFile(occupied)).toString(),'preserve');
    const enrolled=await invoke('enroll','--request',req,'--output',vault);assert.equal(enrolled.code,0,enrolled.output);const credential=await new DeviceVault().read(vault);assert.equal(enrolled.output.includes(credential.secret),false);const pending=await invoke('session','--vault',vault);assert.equal(pending.code,1);
    const row=await devices.rows.findOne({_id:invitation.device.id});assert.ok(row?.fingerprint);await devices.approve(invitation.device.id,row.fingerprint,true);const read=await invoke('reports','--vault',vault);assert.equal(read.code,0,read.output);assert.deepEqual(JSON.parse(read.output).reports,[]);
    const oldBytes=await readFile(vault);await gateway.close();closed=true;
    const rotated=path.join(dir,'rotated.pem');const trust=path.join(dir,'trust.json');const next=path.join(dir,'next.vault');await writePrivateBackupFile(rotated,TEST_ROTATED_CERT);await writePrivateBackupFile(trust,Buffer.from(JSON.stringify({certificateFile:rotated,fingerprint:fingerprint(TEST_ROTATED_CERT),confirmed:true})));
    const retrusted=await invoke('retrust','--source',vault,'--request',trust,'--output',next);assert.equal(retrusted.code,0,retrusted.output);assert.equal(JSON.parse(retrusted.output).networkRequests,0);assert.deepEqual(await readFile(vault),oldBytes);const updated=await new DeviceVault().read(next);assert.equal(updated.secret,credential.secret);assert.equal(updated.id,credential.id);assert.equal(updated.origin,credential.origin);assert.equal(updated.fingerprint,fingerprint(TEST_ROTATED_CERT));assert.equal((await devices.rows.findOne({_id:invitation.device.id}))?.state,'approved');
    for(const result of [failed,enrolled,pending,read,retrusted])for(const value of [credential.secret,TOKEN,invitation.invitation])assert.equal(result.output.includes(value),false);
  }finally{if(!closed)await gateway.close();await store.close();await rm(dir,{recursive:true,force:true});}
});