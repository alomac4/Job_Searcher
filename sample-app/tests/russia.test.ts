import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../server/src/store.ts";
import { runMonitor } from "../server/src/monitor.ts";
import { placeMatches } from "../server/src/places.ts";
import { interpretPrompt,titleMatches } from "../server/src/prompt.ts";
import { DEFAULT_SEARCH,type Search } from "../server/src/types.ts";
import { matchStart } from "../server/src/start-window.ts";
import { russianJobs } from "../server/src/russia.ts";

test("Russian aliases, remote, hybrid and strict start dates",()=>{
  const j={location:"Санкт-Петербург ; Россия ; Удалённая работа",city:null,dfw:false,remoteUS:false};
  assert.ok(placeMatches(j,{...DEFAULT_SEARCH.location,mode:"remote",cities:["СПб"]}));
  assert.ok(placeMatches({...j,location:"Москва ; Гибрид"},{...DEFAULT_SEARCH.location,mode:"hybrid",cities:["Moscow"]}));
  assert.ok(!placeMatches(j,{...DEFAULT_SEARCH.location,cities:["Москва"]}));
  const it=interpretPrompt("Стажёр, начало работы летом 2027 строго");
  assert.ok(titleMatches("Стажер отдела продаж",it,"other"));
  assert.ok(it.start?.strict);
  assert.ok(matchStart("Стажёр","Выход на работу летом 2027 года",it.start));
  assert.ok(!matchStart("Стажёр","Выход на работу зимой 2027 года",it.start));
  assert.ok(titleMatches("Юрист",interpretPrompt("Все вакансии"),"other"));
});

test("Russian boards use separate credentials, preserve Cyrillic jobs and suppress repeats",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"ru-boards-"));
  const {store}=await openStore(dir);
  const original=globalThis.fetch;
  try {
    const now=new Date().toISOString();
    const s:Search={...DEFAULT_SEARCH,id:"1",market:"both",enabled:true,createdAt:now,updatedAt:now,lastRunAt:null,
      startDate:now.slice(0,10),name:"Москва",prompt:"Бухгалтер",location:{...DEFAULT_SEARCH.location,cities:["МСК"]}};
    await store.saveSearch(s);
    await store.saveSettings({...await store.getSettings(),boardUrls:["https://jobs.lever.co/sample"]});
    await assert.rejects(russianJobs("hh",{deadline:Infinity,cacheDir:dir,known:new Set(),searches:[s]}),/hh.ru/);
    const calls:string[]=[];
    globalThis.fetch=async(input,init)=>{
      const url=new URL(String(input));
      const headers=new Headers(init?.headers);
      calls.push(url.pathname);
      if(url.hostname==="api.hh.ru"){
        assert.equal(headers.get("authorization"),"Bearer sample");
        if(url.pathname==="/areas/113") return Response.json({id:"113",name:"Россия",areas:[{id:"1",name:"Москва"}]});
        assert.equal(url.searchParams.get("area"),"1");
        return Response.json({pages:1,items:["Лето","Весна"].map((name,i)=>({id:String(i),name:"Бухгалтер",area:{name:"Москва",id:"1"},
          employer:{name},alternate_url:"https://hh.ru/vacancy/"+i,published_at:now,snippet:{requirement:"<b>Excel</b>"}}))});
      }
      assert.equal(headers.get("authorization"),null);
      assert.equal(url.hostname,"opendata.trudvsem.ru");
      assert.equal(url.searchParams.get("text"),"Бухгалтер");
      assert.ok(url.pathname.endsWith("/7700000000000"));
      return Response.json({meta:{total:1},results:{vacancies:[{vacancy:{id:"a","job-name":"Бухгалтер",company:{name:"Зима"},
        "creation-date":now.slice(0,10),vac_url:"https://trudvsem.ru/vacancy/card/a",region:{name:"Город Москва"}}}]}});
    };
    const run=()=>runMonitor(store,{searches:[s],cacheDir:dir,trigger:"schedule",emit(){},hh:{token:"sample",email:"app@example.org"}});
    const first=await run();
    assert.equal(first.sourcesFailed,0);
    assert.equal(first.sourcesPlanned,2);
    assert.equal(calls.length,3);
    assert.equal((await store.reports())[0]?.jobs.length,3);
    assert.equal((await run()).reportIds.length,0);
  } finally { globalThis.fetch=original; await store.close(); await rm(dir,{recursive:true,force:true}); }
});
