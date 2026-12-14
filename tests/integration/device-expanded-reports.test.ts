import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { buildDeviceGateway } from '../../apps/server/src/device-gateway.js';
import { DEVICE_EXPANDED_SCOPE, DEVICE_SCOPE, DevicePairings, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { DeviceClient } from '../../packages/storage/src/device-client.js';
import { DeviceReports, DEVICE_PAGE_BYTES } from '../../packages/storage/src/device-reports.js';
import { deviceCertificate } from '../../packages/domain/src/device-transport.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { TEST_TLS_CERT, TEST_TLS_KEY } from '../device-tls-fixture.js';
import { listing, NOW, TOKEN, profileInput, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';
async function port() { const s=createServer();await new Promise<void>(resolve=>s.listen(0,'127.0.0.1',resolve));const p=(s.address() as {port:number}).port;await new Promise<void>(resolve=>s.close(()=>resolve()));return p; }
test('legacy history pages have stable ties, complete byte-limited jobs and separately scoped first-observed discoveries without acknowledgment', async () => {
  const store=await testStore(); const p=await store.createProfile(profileInput(),NOW); const other=await store.createProfile(profileInput(),NOW);const reads=new DeviceReports(store);
  const base={runId:'fixture-run',profileId:p._id,profileRevision:1,referenceAt:NOW,createdAt:NOW,newJobCount:0,warnings:[],sourceStatuses:[],diagnostics:{unknownPostingTime:0,tooOldOrFuture:0,notMatching:0},readAt:null};
  try {
    await store.reports.insertMany(Array.from({length:53},(_,i)=>({...base,_id:`report-${String(i).padStart(3,'0')}`,runId:`fixture-run-${i}`})));
    await store.reports.insertOne({...base,_id:'foreign-report',runId:'foreign-run',profileId:other._id});
    const ids:string[]=[];let before:string|undefined;
    do {const page=await reads.summaries(p._id,'legacy',before);ids.push(...page.reports.map(row=>row.id));before=page.nextCursor??undefined;}while(before);
    assert.equal(ids.length,53);assert.equal(new Set(ids).size,53);assert.equal(ids[0],'report-052');assert.equal(ids.at(-1),'report-000');await assert.rejects(reads.summaries(p._id,'legacy','foreign-report'));
    const description='Full synthetic TypeScript description 界'.repeat(9000);
    await store.items.insertMany(Array.from({length:25},(_,i)=>({...listing({description,employerJobId:`J-${i}`}),_id:`job-${String(i).padStart(3,'0')}`,profileId:p._id,reportId:'report-052',canonicalJobId:`c-${i}`,employer:'Fixture',freshness:'verified-publication' as const,reportedAt:NOW})));
    await store.items.insertOne({...listing(),_id:'foreign-job',profileId:other._id,reportId:'foreign-report',canonicalJobId:'foreign',employer:'Foreign',freshness:'verified-publication',reportedAt:NOW});
    const jobs:string[]=[];let after:string|undefined;
    do {const page=await reads.detail(p._id,'report-052','legacy',after);assert.ok(Buffer.byteLength(JSON.stringify(page))<=DEVICE_PAGE_BYTES);assert.ok(page.jobs.length<20);for(const row of page.jobs){assert.equal(row.listing.description,description);jobs.push(row.id);}after=page.nextCursor??undefined;}while(after);
    assert.equal(jobs.length,25);assert.equal(new Set(jobs).size,25);await assert.rejects(reads.detail(p._id,'report-052','legacy','foreign-job'));await assert.rejects(reads.detail(p._id,'foreign-report','legacy'));
    const discoveryListing=listing({title:'Original discovery'});delete discoveryListing.postedAt;delete discoveryListing.publicationEvidence;
    await store.observations.insertOne({_id:'discovery',profileId:p._id,canonicalJobId:'discovered',listing:listing({title:'Changed live copy'}),discoveryListing,firstSeenAt:NOW,lastSeenAt:NOW,contentHash:'fixture',discoveredReportId:'report-052'});
    const found=await reads.detail(p._id,'report-052','discoveries');assert.equal(found.jobs.length,1);assert.equal(found.jobs[0]!.listing.title,'Original discovery');assert.equal(found.jobs[0]!.listing.postedAt,null);assert.match(String(found.label),/NOT necessarily newly published/);
    assert.equal((await store.reports.findOne({_id:'report-052'}))?.readAt,null);assert.equal(await store.outbox.countDocuments(),0);
    await store.items.updateOne({_id:'job-000'},{$set:{description:'x'.repeat(DEVICE_PAGE_BYTES)}});await assert.rejects(reads.detail(p._id,'report-052','legacy'),/no record was truncated/);
  } finally {await store.close();}
});
test('expanded inventory TLS reads require fresh scope, expose only ready scoped DTOs, and fence revocation after a read', {timeout:60000}, async () => {
  const store=await testStore();const p=await store.createProfile(inventoryInput(),NOW);const other=await store.createProfile(profileInput(),NOW);const inventory=new InventoryService(store,()=>NOW);
  await inventory.authorize(p._id,options());await inventory.tick({resolve:resolvePublic,dispatch:async()=>response(posting(2,{url:'/careers'}))});
  const reports=new InventoryReports(store,()=>NOW);const report=await reports.reports.findOne({profileId:p._id});assert.ok(report);
  await reports.reports.insertMany([{...report,_id:'building-report',status:'building'},{...report,_id:'foreign-report',profileId:other._id}]);
  const original=await reports.items.findOne({reportId:report._id});assert.ok(original);await reports.items.insertOne({...original,_id:'foreign-item',profileId:other._id,reportId:'foreign-report'});
  const before=await reports.reports.findOne({_id:report._id});const origin=`https://127.0.0.1:${await port()}`;const app=await buildDeviceGateway(store,TOKEN,{origin,cert:TEST_TLS_CERT,key:TEST_TLS_KEY});await app.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});
  const client=new DeviceClient({origin,certificate:TEST_TLS_CERT.toString(),fingerprint:deviceCertificate(TEST_TLS_CERT,origin).fingerprint});const devices=new DevicePairings(store,TOKEN);
  const status=(url:string,id:string,secret:string):Promise<number>=>new Promise((resolve,reject)=>{const req=request(origin+url,{ca:TEST_TLS_CERT,headers:{authorization:`Device ${id}.${secret}`}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});req.on('error',reject);req.end();});
  try {
    const legacy=await devices.invite(p._id,'Legacy only',true);const legacySecret=deviceSecret();const old=await devices.enroll(legacy.device.id,legacy.invitation,legacySecret);await devices.approve(old.id,old.fingerprint,true);assert.equal((await devices.authenticate(old.id,legacySecret)).scope,DEVICE_SCOPE);
    assert.equal(await status('/device/v1/inventory-reports',old.id,legacySecret),403);assert.equal(await status('/device/v1/reports/any/discoveries',old.id,legacySecret),403);
    const invitation=await devices.invite(p._id,'Expanded report reader',true,true);const secret=deviceSecret();const enrolled=await client.enroll(invitation.device.id,invitation.invitation,secret) as {fingerprint:string};await devices.approve(invitation.device.id,enrolled.fingerprint,true);assert.equal((await devices.authenticate(invitation.device.id,secret)).scope,DEVICE_EXPANDED_SCOPE);
    const summaries=await client.inventoryReports(invitation.device.id,secret) as {reports:{id:string}[]};assert.deepEqual(summaries.reports.map(row=>row.id),[report._id]);
    const detail=await client.inventoryReport(invitation.device.id,secret,report._id) as {jobs:{listing:{description:string;postedAt:null};match:{status:string};firstSeenAt:string;descriptionEvidence:string}[]};assert.equal(detail.jobs.length,1);assert.equal(detail.jobs[0]!.listing.description,original.listing.description);assert.equal(detail.jobs[0]!.listing.postedAt,null);assert.ok(detail.jobs[0]!.match.status);assert.equal(detail.jobs[0]!.firstSeenAt,NOW);assert.ok(detail.jobs[0]!.descriptionEvidence);
    const serialized=JSON.stringify({summaries,detail});for(const key of ['"profile"','"profileId"','"analysis"','"delivery"','"deliveryToken"','"file"','"browserReceiptAt"','"resume"','"fetchedEvidence"'])assert.equal(serialized.includes(key),false,key);
    for(const id of ['building-report','foreign-report'])await assert.rejects(client.inventoryReport(invitation.device.id,secret,id));await assert.rejects(client.inventoryReports(invitation.device.id,secret,'foreign-report'));await assert.rejects(client.inventoryReport(invitation.device.id,secret,report._id,'foreign-item'));
    assert.deepEqual(await reports.reports.findOne({_id:report._id}),before);
    const find=DeviceReports.prototype.detail;DeviceReports.prototype.detail=async function(...args){const result=await find.apply(this,args);await devices.revoke(invitation.device.id,true);return result;};
    try {assert.equal(await status(`/device/v1/inventory-reports/${report._id}`,invitation.device.id,secret),401);}finally{DeviceReports.prototype.detail=find;}
    assert.equal((await store.profile(p._id)).schedule.enabled,false);
  } finally {client.close();await app.close();await store.close();}
});
test('ready inventory summary and detail cursors traverse complete count/byte pages without cross-report reuse',async()=>{
  const store=await testStore();const p=await store.createProfile(inventoryInput(),NOW);const inventory=new InventoryService(store,()=>NOW);await inventory.authorize(p._id,options());await inventory.tick({resolve:resolvePublic,dispatch:async()=>response(posting(2,{url:'/careers'}))});const reports=new InventoryReports(store,()=>NOW);const source=await reports.reports.findOne({profileId:p._id});assert.ok(source);const item=await reports.items.findOne({reportId:source._id});assert.ok(item);const reader=new DeviceReports(store);
  try{
    await reports.reports.insertMany(Array.from({length:52},(_,i)=>({...source,_id:`inventory-${String(i).padStart(3,'0')}`,runId:`synthetic-${i}`})));const ids:string[]=[];let before:string|undefined;
    do{const page=await reader.summaries(p._id,'inventory',before);ids.push(...page.reports.map(row=>row.id));before=page.nextCursor??undefined;}while(before);assert.equal(ids.length,53);assert.equal(new Set(ids).size,53);
    const description='Complete inventory TypeScript 界'.repeat(10000);await reports.items.insertMany(Array.from({length:23},(_,i)=>({...item,_id:`inventory-item-${String(i).padStart(3,'0')}`,reportId:'inventory-051',listing:{...item.listing,description,employerJobId:`I-${i}`}})));const seen:string[]=[];let after:string|undefined;
    do{const page=await reader.detail(p._id,'inventory-051','inventory',after);assert.ok(Buffer.byteLength(JSON.stringify(page))<=DEVICE_PAGE_BYTES);for(const row of page.jobs){seen.push(row.id);assert.equal(row.listing.description,description);}after=page.nextCursor??undefined;}while(after);assert.equal(seen.length,23);assert.equal(new Set(seen).size,23);await assert.rejects(reader.detail(p._id,'inventory-051','inventory',item._id));assert.equal((await reader.detail(p._id,'inventory-050','inventory')).jobs.length,0);
  }finally{await store.close();}
});