import {get,robots,allowed} from '../server/src/http.ts';
import {stripHtml} from '../server/src/classify.ts';
import fs from 'node:fs';
const D='../.local/dfw-test-1211/',read=f=>JSON.parse(fs.readFileSync(D+f+'.json'));
const t=Date.now(), cutoff=Date.parse(read('benchmark').at)-120*3600000;
const jobs=[...Object.values(read('jobs')),...Object.values(read('tail/jobs'))], states={...read('sources'),...read('tail/sources')};
const out=fs.existsSync(D+'verified.json')?read('verified'):{};
const old=JSON.parse(fs.readFileSync('../.local/dfw-research/ats-jobs-sites.json'));
const urls=new Set(jobs.filter(j=>j.dfw&&!j.description&&j.sourceKey.startsWith('sitemap:')&&j.level!=='mid-senior'&&(j.postedPrecision==='date'?j.postedAt>='2026-12-07':Date.parse(j.postedAt)>=cutoff)).map(j=>j.url));
for(const j of old)if(j.dfw&&j.ring==='core'&&states['sitemap:'+j.host]?.status==='ok'&&Date.parse(j.published)>=cutoff&& !['mid-senior','intern'].includes(j.level)&&!jobs.some(i=>i.url===j.url))urls.add(j.url);
if(process.argv.includes('--spot'))for(const j of jobs)if(/10340846|104361871824|jobs\/55731\?|104450943376|446722475531/.test(j.url))urls.add(j.url);
const queue=[...urls].filter(u=>{
 if(out[u]||!u.startsWith('https://'))return false;
 const s=states['sitemap:'+new URL(u).hostname];
 return s?.status==='ok'||/^\d+ job pages left/.test(s?.note??'');
});
const count=queue.length;
async function work(){
  for(let u;(u=queue.shift());){
    try{
      const rules=await robots(new URL(u).hostname);
      if(!rules||!allowed(rules,u)){out[u]={status:'unavailable'};continue}
      const r=await get(u,{gapMs:Math.max(rules.delaySec*1000,1500),max:3e6});
      const data=(r.text??'').matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi);
      let p;
      for(const m of data){
        try{let o=JSON.parse(m[1].trim().replace(/[\u0000-\u001f]+/g,' '));p=[o,o['@graph']].flat(2).find(i=>i?.['@type']==='JobPosting');if(p)break}catch{}
      }
      out[u]={status:r.status,final:r.url,title:p?.title,posted:p?.datePosted,validThrough:p?.validThrough,pay:p?.baseSalary,description:stripHtml(p?.description)};
    }catch(e){out[u]={status:String(e.message)}}
  }
}
await Promise.all([work(),work(),work()]);
fs.writeFileSync(D+'verified.json',JSON.stringify(out));
console.log({attempted:count,withDetails:Object.values(out).filter(x=>x.description).length,timeMs:Date.now()-t});
