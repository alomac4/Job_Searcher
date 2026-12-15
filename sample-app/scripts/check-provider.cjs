const {app,BrowserWindow}=require("electron");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), http=require("node:http");
const ai={provider:"none",configured:false,localUrl:"http://127.0.0.1:1234/v1",localModel:""};
const views={"/api/status":{ai,applicantReviewed:true},"/api/ai":ai,"/api/ai/models":{models:["mock-chat"]},
  "/api/resume":{fileName:"test.pdf",text:"",profile:{name:"Sample",links:[],skills:[],experience:[],education:[],projects:[],certifications:[],other:[]}},"/api/settings":{ai,tiers:["A","B","C"],runBudgetMinutes:20,lan:false}};
const server=http.createServer(async (req,res)=>{
  const url=req.url.split("?")[0];
  if(url.startsWith("/api/")){
    if(url==="/api/resume" && req.method==="PUT"){let body="";for await(const chunk of req)body+=chunk;views[url]=JSON.parse(body);}
    if(url==="/api/settings" && req.method==="PUT"){let body=""; for await(const chunk of req)body+=chunk;Object.assign(ai,JSON.parse(body).ai);}
    res.setHeader("Content-Type","application/json");
    return res.end(JSON.stringify(url in views?views[url]:[]));
  }
  const asset=url==="/"?"index.html":url.slice(1);
  if(!/^(index\.html|assets\/[\w.-]+)$/.test(asset)){res.writeHead(404);return res.end();}
  res.setHeader("Content-Type",asset.endsWith(".html")?"text/html":asset.endsWith(".css")?"text/css":"text/javascript");
  res.end(fs.readFileSync(path.join(__dirname,"../build/app/web/dist",asset)));
});
app.whenReady().then(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,partition:"provider-test"}});
  const p=w.webContents;
  p.on("console-message",(_,details)=>{if(details.level==="error")console.log(details.message.slice(0,180));});
  await p.loadURL("http://127.0.0.1:"+server.address().port+"/#token=test");
  async function click(label){
    for(let n=0;n<60;n++){
      if(await p.executeJavaScript(`(()=>{const b=[...document.querySelectorAll("button")].find(b=>b.textContent.includes(${JSON.stringify(label)})&&!b.disabled);if(b)b.click();return !!b})()`))return;
      await new Promise(r=>setTimeout(r,150));
    }
    throw Error(label+" unavailable: "+await p.executeJavaScript('document.querySelector("[role=alert]")?.textContent'));
  }
  async function waitFor(expr){
    for(let n=0;n<60;n++){
      if(await p.executeJavaScript(expr))return;
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error(expr+" unavailable "+await p.executeJavaScript("document.body.innerText.slice(-350)"));
  }
  await waitFor("!!document.querySelector('input[value=local-openai]')");
  await p.executeJavaScript("localStorage.setItem('onboarded','1');document.querySelector('input[value=local-openai]').click()");
  await click("Русский");
  await waitFor("document.documentElement.lang==='ru' && document.body.innerText.includes('Выберите сервис ИИ')");
  await click("English");
  await click("Find models");
  await waitFor("document.querySelector('.provider select')?.value==='mock-chat'");
  await click("Save and continue");
  await waitFor("!document.querySelector('input[value=local-openai]')");
  await p.reload();
  await click("Settings");
  await waitFor("!!document.querySelector('input[value=local-openai]:checked')");
  assert.equal(ai.localModel,"mock-chat");
  assert.equal(await p.executeJavaScript("document.querySelector('[aria-label=\"Work arrangement\"]').value"),"any");
  await p.executeJavaScript("document.querySelector('button.ai-shortcut').click()");
  await waitFor("document.body.innerText.includes('My profile') && !!document.querySelector('input[value=local-openai]:checked')");
  await waitFor("document.querySelectorAll('.project-fields').length===1");
  await click("Add project");
  await waitFor("document.querySelectorAll('.project-fields').length===2");
  await p.executeJavaScript('document.querySelector(".project-fields input").focus()');
  await p.insertText("Garden");
  await p.executeJavaScript('document.querySelector(".project-fields textarea").focus()');
  await p.insertText("Led workshops\nScheduled volunteers");
  await p.executeJavaScript('document.querySelectorAll(".project-fields input")[1].focus()');
  await p.insertText("Tracker");
  await click("Add project");
  await p.executeJavaScript('document.querySelectorAll(".project-editor .danger")[2].click()');
  await click("Save resume");
  await new Promise(r=>setTimeout(r,300));
  assert.deepEqual(views["/api/resume"].profile.projects,[{name:"Garden",description:"Led workshops\nScheduled volunteers"},{name:"Tracker",description:""}]);
  await click("Settings");
  await waitFor("!!document.querySelector('.settings')");
  await p.executeJavaScript("document.querySelector('button.ai-shortcut').click()");
  await waitFor("document.querySelectorAll('.project-fields').length===2");
  assert.equal(await p.executeJavaScript('document.querySelector(".project-fields textarea").value'),"Led workshops\nScheduled volunteers");
  await click("Search");
  await click("Associate SWE");
  await waitFor("document.querySelector('.keyword-preview')?.innerText.includes('Junior')");
  const groups=await p.executeJavaScript('[...document.querySelectorAll(".keyword-preview > div")].map(e=>e.innerText)');
  assert.match(groups[0],/Software Engineer/);
  assert.doesNotMatch(groups[0],/associate/i);
  assert.match(groups[1],/Associate/);
  const levels=()=>p.executeJavaScript('[...document.querySelectorAll(".form button.filter.on")].map(e=>e.innerText)');
  assert.deepEqual(await levels(),["Entry level","≤ 2 years asked"]);
  await click("Level not stated");
  assert.equal((await levels()).length,3);
  await click("Use levels from prompt");
  assert.equal((await levels()).length,2);
  await p.executeJavaScript('document.querySelector(".form textarea").select()');
  await p.insertText("Senior SWE");
  await waitFor("document.querySelector('.form button.filter.on')?.innerText==='Mid / senior'");
  await click("Settings");
  await click("Search");
  console.log("Job and experience keyword groups, manual overrides and prompt changes passed.");
  await click("Русский");
  await waitFor("document.querySelector('.market select')?.value==='trudvsem' && document.body.innerText.includes('Начать поиск')");
  await click("Бухгалтер");
  await waitFor("document.querySelector('.market a')?.href.includes('hh.ru/search/vacancy')");
  await click("Настройки");
  await waitFor("document.body.innerText.includes('Доступ к API') && document.body.innerText.includes('Настройки новых поисков')");
  console.log("Russian setup and job sources passed.");
  console.log("First launch, model selection, Settings and profile project editing passed.");
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
