// Run with electron scripts/check-resume-preview.cjs <local PDF>. No request leaves loopback.
const {app,BrowserWindow}=require("electron");
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), http=require("node:http");
const pdf=fs.readFileSync(process.argv[2]).toString("base64");
const job={key:"example",company:"Example",title:"Software Engineer",url:"https://example.org",firstSeenAt:new Date().toISOString(),level:"entry",family:"swe"};
const views={"/api/status":{autofill:true,applicantReviewed:true},"/api/resume":{profile:{name:"Example"}},"/api/saved":[{job,key:job.key,status:"saved",notes:""}],"/api/resume/tailor":{pdf,before:[],after:[],missing:[],selected:[]}};
let received;
const server=http.createServer(async (req,res)=>{
  const url=req.url.split("?")[0];
  if(url.startsWith("/api/")){
    if(url==="/api/apply"){let body=""; for await(const chunk of req)body+=chunk;received=JSON.parse(body);}
    res.setHeader("Content-Type","application/json");
    return res.end(JSON.stringify(views[url]||[]));
  }
  const asset=url==="/"?"index.html":url.slice(1);
  if(!/^(index\.html|assets\/[\w.-]+)$/.test(asset)){res.writeHead(404);return res.end();}
  res.setHeader("Content-Type",asset.endsWith(".html")?"text/html":asset.endsWith(".css")?"text/css":"text/javascript");
  res.end(fs.readFileSync(path.join(__dirname,"../build/app/web/dist",asset)));
});
app.whenReady().then(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,partition:"preview-test"}});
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
  await click("Saved jobs"); await click("Rework resume"); await click("Apply with this resume");
  await new Promise(r=>setTimeout(r,300));
  assert.ok(received?.reviewedPdf===pdf && received?.url===job.url);
  assert.ok(await p.executeJavaScript('document.querySelector("canvas").width > 1000'));
  console.log("Rendered the PDF and passed the exact reviewed file to the correct mock application.");
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
