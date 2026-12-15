// Run after building desktop with electron scripts/check-autofill.cjs.
const { app, BrowserWindow, ipcMain } = require("electron");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const data = { firstName:"Jordan", lastName:"Rivera", email:"jordan@example.org",
  workHistory:[{company:"Test Works",title:"Analyst",bullets:["Built reports"]}], race:"White", hispanic:"no", veteran:"no", disability:"no", howHeard:"Employer website",
  school:"Example College", major:"Computing", state:"TX", authorizedUS:"yes",
  needsSponsorship:"no", relocate:"yes", salary:"$65,000", startDate:"2027-06-01" };
app.whenReady().then(async () => {
  ipcMain.handle("autofill:get", () => data);
  let drafts=0,letters=0;
  ipcMain.handle("autofill:letter-pdf",(_,text)=>{
    assert.equal(text,"Reviewed text");
    return {pdf:Buffer.from("%PDF-1.7 Cover letter").toString("base64")};
  });
  ipcMain.handle("autofill:draft", (_,question) => { if(/Cover letter|Сопроводительное письмо/.test(question)){letters++;return {answer:"Reviewed text"};} drafts++; assert.match(question,/Tell us/); return {answer:"Test draft"}; });
  const w = new BrowserWindow({show:false, webPreferences:{sandbox:true, contextIsolation:true,
    backgroundThrottling:false, preload:join(__dirname,"../build/app/build/autofill.cjs")}});
  const page = w.webContents;
  page.on("preload-error", (_,path,error) => console.error(path,error));
  const html = `
    <input autocomplete="given-name"><input name="last_name"><input type="email" autocomplete="email">
    <div><label>School</label><input id="x1"></div>
    <select aria-label="State"><option value="">Select</option><option>Texas</option></select>
    <input aria-label="Desired salary" type="number">
    <input aria-label="Earliest start date" type="date">
    <select aria-label="Are you legally authorized to work in the US?"><option value="">Choose</option><option>Yes</option></select>
    <fieldset><legend>Will you require visa sponsorship?</legend><label><input type="radio" name="visa">Yes</label><label><input type="radio" name="visa">No</label></fieldset>
    <select aria-label="Willing to relocate?"><option value="">Choose</option><option>Yes</option></select>
    <input aria-label="First name" value="Keep">
    <input aria-label="Reference email"><input aria-label="Gender"><input type="password" name="email">
    <select aria-label="Can you work without sponsorship?"><option value="">Choose</option><option>No</option></select>
    <button type="submit" onclick="document.title='submitted'">Submit</button>`;
  await w.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(html));
  await page.executeJavaScript(`document.body.insertAdjacentHTML("beforeend", '<input name="field_of_study">')`);
  await new Promise(resolve=>setTimeout(resolve,900));
  const result = await page.executeJavaScript(`[...document.querySelectorAll("input,select")].map(el=>el.type==="radio"?el.checked:el.value)`);
  assert.deepEqual(result,["Jordan","Rivera","jordan@example.org","Example College","Texas","65000","2027-06-01","Yes",false,true,"Yes","Keep","","","","","Computing"]);
  assert.notEqual(page.getTitle(),"submitted");
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(`
    <textarea aria-label="Tell us about a project"></textarea>
    <fieldset><legend>Work Experience 1</legend><input aria-label="Company name"><input aria-label="Job title"></fieldset>
    <select aria-label="Veteran status"><option value="">Choose</option><option>Not a veteran</option></select>
    <select aria-label="Race"><option value="">Choose</option><option>White (Not Hispanic or Latino)</option></select>
    <select aria-label="Do you have a disability?"><option value="">Choose</option><option>No</option></select>
    <select aria-label="Do you have or have you ever had a disability?"><option value="">Choose</option><option>No</option></select>
    <select aria-label="How did you hear about us?"><option value="">Choose</option><option>Company Website</option></select>
    <input aria-label="City">`));
  await new Promise(resolve=>setTimeout(resolve,500));
  await page.executeJavaScript(`const inner=document.createElement("div");document.body.append(inner);inner.attachShadow({mode:"open"}).innerHTML='<input name="email">'`);
  data.city = "Dallas";
  page.send("autofill:run");
  const pause = () => new Promise(resolve=>setTimeout(resolve,350));
  await pause();
  const values = await page.executeJavaScript(`[...document.querySelectorAll("input,select,textarea")].map(x=>x.value)`);
  assert.deepEqual(values,["","Test Works","Analyst","Not a veteran","White (Not Hispanic or Latino)","No","","Company Website","Dallas"]);
  assert.equal(await page.executeJavaScript('inner.shadowRoot.querySelector("input").value'),data.email);
  assert.equal(drafts,0);
  async function clickAt(dx,dy) {
    const point = await page.executeJavaScript(`(() => {const r=document.querySelector("textarea").nextElementSibling.getBoundingClientRect(); return {x:Math.round(r.left+${dx}), y:Math.round(${dy}<0?r.bottom+${dy}:r.top+${dy})}})()`);
    for(const type of ["mouseDown","mouseUp"]) page.sendInputEvent({type,...point,button:"left",clickCount:1});
    await pause();
  }
  await clickAt(42,16);
  assert.equal(drafts,1);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"");
  await clickAt(42,-18);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"Test draft");
  data.projects = [{ name:"Tracker",description:"Built reports" },{ name:"Planner",description:"Organized events" }];
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(`
    <input aria-label="Project name"><textarea aria-label="Project description"></textarea>
    <fieldset><legend>Project 2</legend><input aria-label="Title"><textarea aria-label="Description"></textarea></fieldset>
    <input aria-label="Project 3 name"><textarea aria-label="Tell us about a project"></textarea>
    <input aria-label="Project name" value="Keep">`));
  await pause();
  assert.deepEqual(await page.executeJavaScript('[...document.querySelectorAll("input,textarea")].map(e=>e.value)'),
    ["Tracker","Built reports","Planner","Organized events","","","Keep"]);
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(`
    <input aria-label="Имя"><input aria-label="Фамилия"><input aria-label="Электронная почта">
    <input aria-label="Название проекта"><textarea aria-label="Описание проекта"></textarea>
    <input aria-label="Код подтверждения"><input aria-label="Отчество">`));
  await pause();
  assert.deepEqual(await page.executeJavaScript('[...document.querySelectorAll("input,textarea")].map(e=>e.value)'),
    ["Jordan","Rivera","jordan@example.org","Tracker","Built reports","",""]);
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent('<textarea aria-label="Cover letter (optional)"></textarea>'));
  await pause();
  assert.equal(letters,0);
  await clickAt(42,-20);
  assert.equal(letters,1);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"");
  await clickAt(42,-20);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"Reviewed text");
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent('<textarea required aria-label="Сопроводительное письмо">My own letter</textarea>'));
  await pause();
  assert.equal(letters,1);
  await page.executeJavaScript('document.body.innerHTML=\'<textarea aria-required="true" aria-label="Сопроводительное письмо"></textarea>\'');
  await new Promise(r=>setTimeout(r,900));
  assert.equal(letters,2);
  page.send("autofill:run");
  await pause();
  assert.equal(letters,2);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"");
  await clickAt(42,-20);
  assert.equal(await page.executeJavaScript('document.querySelector("textarea").value'),"Reviewed text");
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent('<input type=file name="resume"><input type=file name="cover_letter" required accept=".pdf">'));
  await pause();
  assert.equal(letters,3);
  assert.equal(await page.executeJavaScript('document.querySelectorAll("input")[1].files.length'),0);
  const pos=await page.executeJavaScript('document.querySelectorAll("input")[1].nextElementSibling.getBoundingClientRect().toJSON()');
  for(const type of ["mouseDown","mouseUp"]) page.sendInputEvent({type,x:Math.round(pos.left+55),y:Math.round(pos.bottom-22),button:"left",clickCount:1});
  await pause();
  assert.deepEqual(await page.executeJavaScript('[...document.querySelectorAll("input")].map(e=>e.files[0]?.name||"")'),["","Cover-Letter.pdf"]);
  console.log("Required and optional letters, later steps, reviewed PDF and existing answers passed.");
  data.hasReviewedPdf=true;
  const pdf = Buffer.from("%PDF-1.7\\nReviewed copy");
  ipcMain.handle("autofill:pdf",()=>pdf.toString("base64"));
  await page.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent('<input type=file name="resume" accept=".pdf"><input type=file name="cover_letter">'));
  await pause();
  const files=()=>page.executeJavaScript('Promise.all([...document.querySelectorAll("input")].map(el=>el.files[0]?.text() ?? ""))');
  assert.deepEqual(await files(),["",""]);
  const rect=await page.executeJavaScript('document.getElementById("job-monitor-autofill").getBoundingClientRect().toJSON()');
  for(const type of ["mouseDown","mouseUp"]) page.sendInputEvent({type,x:Math.round(rect.left+70),y:Math.round(rect.bottom-26),button:"left",clickCount:1});
  await pause();
  assert.deepEqual(await files(),[pdf.toString(),""]);
  console.log("Autofill passed in sandboxed Electron");
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
