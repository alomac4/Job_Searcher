import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { chromium } from 'playwright';
import { buildDeviceCompanion } from '../../apps/server/src/device-companion.js';
import { buildDeviceGateway } from '../../apps/server/src/device-gateway.js';
import { DeviceReports } from '../../packages/storage/src/device-reports.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';
import { DevicePairings, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { deviceCertificate } from '../../packages/domain/src/device-transport.js';
import { TEST_TLS_CERT, TEST_TLS_KEY } from '../device-tls-fixture.js';
import { NOW, TOKEN, profileInput, listing, testStore } from '../helpers.js';
async function port(){const s=createServer();await new Promise<void>(resolve=>s.listen(0,'127.0.0.1',resolve));const p=(s.address() as {port:number}).port;await new Promise<void>(resolve=>s.close(()=>resolve()));return p;}
test('actual loopback companion enforces exact host/origin/token and fixed routes; browser renders descriptions as text and locks cleanly', {timeout:60000}, async()=>{
  const store=await testStore();const p=await store.createProfile(inventoryInput(),NOW);const devices=new DevicePairings(store,TOKEN);const invitation=await devices.invite(p._id,'Companion fixture',true,true);const secret=deviceSecret();const enrolled=await devices.enroll(invitation.device.id,invitation.invitation,secret);await devices.approve(enrolled.id,enrolled.fingerprint,true);
  const reportId='companion-report';const description='Complete synthetic TypeScript description. <img src="https://external.invalid/leak" onerror="window.hacked=true"> Closing notice.';
  await store.reports.insertOne({_id:reportId,runId:'fixture',profileId:p._id,profileRevision:1,referenceAt:NOW,createdAt:NOW,newJobCount:1,discoveredJobCount:0,warnings:[],sourceStatuses:[],diagnostics:{unknownPostingTime:0,tooOldOrFuture:0,notMatching:0},readAt:null});
  await store.items.insertOne({...listing({description}),_id:'companion-job',profileId:p._id,reportId,canonicalJobId:'fixture',employer:'Synthetic',freshness:'verified-publication',reportedAt:NOW});
  const observed=listing({title:'Separate discovered job'});delete observed.postedAt;delete observed.publicationEvidence;
  await store.observations.insertOne({_id:'companion-discovery',profileId:p._id,canonicalJobId:'discovered',listing:observed,discoveryListing:observed,firstSeenAt:NOW,lastSeenAt:NOW,contentHash:'fixture',discoveredReportId:reportId});
  const inventory=new InventoryService(store,()=>NOW);await inventory.authorize(p._id,options());await inventory.tick({resolve:resolvePublic,dispatch:async()=>response(posting(2,{url:'/careers'}))});
  const origin=`https://127.0.0.1:${await port()}`;const gateway=await buildDeviceGateway(store,TOKEN,{origin,cert:TEST_TLS_CERT,key:TEST_TLS_KEY});await gateway.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});
  const credential={format:'job-monitor-device-v1' as const,id:enrolled.id,secret,origin,certificate:TEST_TLS_CERT.toString(),fingerprint:deviceCertificate(TEST_TLS_CERT,origin).fingerprint};const token=deviceSecret();const companion=await buildDeviceCompanion(credential,token);const address=await companion.listen({host:'127.0.0.1',port:0});
  const browser=await chromium.launch();const page=await browser.newPage();const errors:string[]=[];const external:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',route=>{if(!route.request().url().startsWith(address+'/')){external.push(route.request().url());return route.abort();}return route.continue();});
  const call=async(url:string,headers:Record<string,string>={},method='GET')=>fetch(address+url,{method,headers:{Authorization:`Reader ${token}`,...headers},redirect:'manual'});
  try{
    assert.equal((await call('/reader/v1/session',{Authorization:''})).status,401);assert.equal((await call('/reader/v1/session',{Authorization:`Bearer ${TOKEN}`})).status,401);
    for(const headers of [{host:'localhost:'+new URL(address).port},{host:'evil.example'},{host:'127.0.0.1:1'},{origin:'http://evil.example'},{'x-forwarded-for':'127.0.0.1'},{'sec-fetch-site':'cross-site'}]){
      const status=await new Promise<number>((resolve,reject)=>{const req=request(address+'/reader/v1/session',{headers:{Authorization:`Reader ${token}`,...headers}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});req.on('error',reject);req.end();});assert.equal(status,403,JSON.stringify(headers));
    }
    assert.equal((await call('/reader/v1/session',{origin:address})).status,200);assert.equal((await call('/reader/v1/session?url=https://evil.example')).status,400);
    for(const url of ['/reader/v1/enroll','/reader/v1/proxy','/api/v1/profiles','/reader/v1/apply','/reader/v1/reports/'+reportId+'/ack'])assert.equal((await call(url)).status,404);
    const html=await call('/');const htmlText=await html.text();assert.equal(htmlText.includes(secret),false);assert.equal(htmlText.includes(token),false);assert.match(html.headers.get('content-security-policy')!,/frame-ancestors 'none'/);assert.equal(html.headers.get('access-control-allow-origin'),null);
    await page.goto(address);await page.getByLabel('Local reader token',{exact:true}).fill(token);await page.getByRole('button',{name:'Connect reader',exact:true}).click();await page.getByRole('button',{name:'Read report',exact:true}).click();await page.getByText(description,{exact:true}).waitFor();assert.equal(await page.locator('#detail img').count(),0);
    const storage=await page.evaluate(()=>({local:localStorage.length,session:sessionStorage.length,token:(document.getElementById('token') as HTMLInputElement).value}));assert.deepEqual(storage,{local:0,session:0,token:''});assert.equal((await page.locator('body').innerText()).includes(secret),false);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
    await page.getByRole('button',{name:'Read first-observed discoveries',exact:true}).click();await page.getByRole('heading',{name:'Separate discovered job',exact:true}).waitFor();await page.getByText('Publication time unknown',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Public-inventory reports',exact:true}).click();await page.getByRole('button',{name:'Read report',exact:true}).click();await page.getByText(/Match: matching/).waitFor();await page.getByText('Publication time unknown',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Read first-observed discoveries',exact:true}).count(),0);
    let release=()=>{};let arrived=()=>{};let finish=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});const wait=new Promise<void>(resolve=>{arrived=resolve;});const done=new Promise<void>(resolve=>{finish=resolve;});
    await page.route('**/reader/v1/reports',async route=>{const result=await route.fetch();arrived();await gate;try{await route.fulfill({response:result});}finally{finish();}});
    await page.getByRole('button',{name:'Verified-publication reports',exact:true}).click();await wait;await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));release();await done;await page.waitForFunction(()=>!(document.getElementById('connect') as HTMLFormElement).hidden);assert.equal(await page.locator('#reports').innerText(),'');assert.equal(await page.locator('#detail').innerText(),'');await page.unroute('**/reader/v1/reports');
    await page.getByLabel('Local reader token',{exact:true}).fill(token);await page.getByRole('button',{name:'Connect reader',exact:true}).click();await page.getByRole('button',{name:'Read report',exact:true}).waitFor();
    await devices.revoke(enrolled.id,true);await page.getByRole('button',{name:'Verified-publication reports',exact:true}).click();await page.getByRole('alert').getByText(/Reader request refused/).waitFor();assert.equal((await store.reports.findOne({_id:reportId}))?.readAt,null);
    const locking=page.waitForResponse(r=>r.url().endsWith('/reader/v1/lock'));await page.getByRole('button',{name:'Disconnect and lock reader',exact:true}).click();await locking;assert.equal(await page.locator('#detail').innerText(),'');
    assert.equal((await call('/reader/v1/session')).status,423);assert.equal((await store.profile(p._id)).schedule.enabled,false);
  }finally{await browser.close();await companion.close();await gateway.close();await store.close();}
});
test('companion fences an already pending TLS report read when explicitly locked', {timeout:30000},async()=>{
  const store=await testStore();const p=await store.createProfile(profileInput(),NOW);const devices=new DevicePairings(store,TOKEN);const invitation=await devices.invite(p._id,'Late companion read',true);const secret=deviceSecret();const enrollment=await devices.enroll(invitation.device.id,invitation.invitation,secret);await devices.approve(enrollment.id,enrollment.fingerprint,true);
  const origin=`https://127.0.0.1:${await port()}`;const gateway=await buildDeviceGateway(store,TOKEN,{origin,cert:TEST_TLS_CERT,key:TEST_TLS_KEY});await gateway.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});const token=deviceSecret();const companion=await buildDeviceCompanion({format:'job-monitor-device-v1',id:enrollment.id,secret,origin,certificate:TEST_TLS_CERT.toString(),fingerprint:deviceCertificate(TEST_TLS_CERT,origin).fingerprint},token);const address=await companion.listen({host:'127.0.0.1',port:0});
  let release=()=>{};let arrived=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});const wait=new Promise<void>(resolve=>{arrived=resolve;});const original=DeviceReports.prototype.summaries;DeviceReports.prototype.summaries=async function(...args){const result=await original.apply(this,args);arrived();await gate;return result;};
  try{const headers={Authorization:`Reader ${token}`};const pending=fetch(address+'/reader/v1/reports',{headers});await wait;assert.equal((await fetch(address+'/reader/v1/lock',{method:'POST',headers})).status,200);release();const result=await pending;assert.equal(result.status,502);assert.equal((await result.text()).includes('"reports"'),false);assert.equal((await fetch(address+'/reader/v1/session',{headers})).status,423);}finally{release();DeviceReports.prototype.summaries=original;await companion.close();await gateway.close();await store.close();}
});