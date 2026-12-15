// Job Monitor autofill: shared by the desktop apply window (Electron preload, see autofill-preload.cjs) and the
// Android app's apply screen (android/app/src/main/assets/autofill.js). Both builds put this file in front of their glue.
//
// What it does: fills EMPTY text fields, selects, yes/no radio questions and dropdown widgets (react-select on
// Greenhouse, Workday's list buttons...) whose label clearly asks for something the user entered in Settings →
// Application details (name, email, phone, address, links, work authorization...). Multi-page forms are handled by
// watching the page for new fields.
// What it never does: submit or press Next, attach files without review, touch passwords, or infer voluntary answers, fill gender, date of birth or SSN. Fields the user edits or clears are left alone.
//
// host = { getData(): Promise<details|null>, click?(x, y): Promise<void> }
// click() makes a real (trusted) click at viewport CSS pixels: many dropdown widgets ignore script-made events.
// eslint-disable-next-line no-unused-vars
function jobMonitorAutofill(host) {
  if (window.__jobMonitorAutofill) return;
  window.__jobMonitorAutofill = true;

  const STATE_ABBR = { alabama: "al", alaska: "ak", arizona: "az", arkansas: "ar", california: "ca", colorado: "co", connecticut: "ct", delaware: "de", florida: "fl", georgia: "ga",
    hawaii: "hi", idaho: "id", illinois: "il", indiana: "in", iowa: "ia", kansas: "ks", kentucky: "ky", louisiana: "la", maine: "me", maryland: "md", massachusetts: "ma",
    michigan: "mi", minnesota: "mn", mississippi: "ms", missouri: "mo", montana: "mt", nebraska: "ne", nevada: "nv", "new hampshire": "nh", "new jersey": "nj",
    "new mexico": "nm", "new york": "ny", "north carolina": "nc", "north dakota": "nd", ohio: "oh", oklahoma: "ok", oregon: "or", pennsylvania: "pa", "rhode island": "ri",
    "south carolina": "sc", "south dakota": "sd", tennessee: "tn", texas: "tx", utah: "ut", vermont: "vt", virginia: "va", washington: "wa", "west virginia": "wv",
    wisconsin: "wi", wyoming: "wy" };
  for (const [k, v] of Object.entries(STATE_ABBR)) STATE_ABBR[v] = k; // both directions

  let data = null, filledCount = 0, busy = false, dirty = false, clickingNow = false;
  const log = (...a) => { if (window.__jobMonitorDebug) console.log("[job-monitor]", ...a); };
  const touched = new WeakSet();   // elements we filled or tried once
  const ours = new WeakMap();      // text field -> how many times we filled it (pages that re-render on load clear them once)
  const filledEls = [];           // text fields we filled, checked every 1.5 s: some pages clear them once without changing the DOM
  const userEdited = new WeakSet(); // fields the user typed in or clicked: never touched again
  for (const t of ["keydown", "input", "mousedown", "paste"]) document.addEventListener(t, e => { if (e.isTrusted && !clickingNow && e.target instanceof Element) userEdited.add(e.target); }, true);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const NEVER = /парол|код подтверждения|код из смс|паспорт|снилс|инн\s|поиск|подпис|рекомендател|сопроводительное|reference\b|emergency contact|referrer|manager.?name|supervisor|password|ssn|social security|date of birth|birth ?date|\bdob\b|gender|sex\b|\brace\b|ethnic|hispanic|veteran|disabilit|pronoun|religio|sexual orientation|signature|captcha|search|keyword|coupon|promo|message|cover letter|comments?\b|why do you|why are you|describe|tell (me|us)|give (me|us) an example/i;

  const cityState = d => [d.city, d.state].filter(Boolean).join(", ");
  // [label pattern, field key or function(data) -> value]
  const TEXT_RULES = [
    [/^имя\s*[:*]*\s*(?:\||$)/i,"firstName"], [/^фамилия\s*[:*]*\s*(?:\||$)/i,"lastName"],
    [/^(?:электронная почта|эл\. почта|адрес электронной почты)\s*[:*]*\s*(?:\||$)/i,"email"],
    [/^(?:мобильный телефон|номер телефона|телефон)\s*[:*]*\s*(?:\||$)/i,"phone"],
    [/^город(?: проживания)?\s*[:*]*\s*(?:\||$)/i,"city"], [/^страна(?: проживания)?\s*[:*]*\s*(?:\||$)/i,"country"],
    [/^почтовый индекс\s*[:*]*\s*(?:\||$)/i,"postalCode"], [/^учебное заведение\s*[:*]*\s*(?:\||$)/i,"school"],
    [/notice period/i, "notice"],
    [/graduation (date|month and year)|date of graduation|expected graduation(?:\s*\*?\s*\||$)/i, "graduation"],
    [/field of study|\bmajor\b/i, "major"],
    [/^(?:college|university|school|institution)(?!.*(?:address|location|city|country|state|year|date|degree|major|high school))|name of (?:your )?(college|university|school)/i, "school"],
    [/^degree\b|highest degree|degree type/i, "degree"],
    [/preferred (first )?name|nick ?name/i, "preferredName"],
    [/first.?name|given.?name|\bfname\b|legalname.*first/i, "firstName"],
    [/last.?name|family.?name|surname|\blname\b|legalname.*last/i, "lastName"],
    [/^(your )?(full |legal )?name\b|full.?name/i, d => [d.firstName, d.lastName].filter(Boolean).join(" ")],
    [/e-?mail/i, "email"],
    [/(phone|mobile|cell|telephone)(?!.*(extension|ext\b|country|type|device))/i, "phone"],
    [/address.?(line)?.?1|street|^address$/i, "address1"],
    [/current location|^location\b(?!.*(prefer|willing|open to|relocat))|where are you (located|based)/i, cityState],
    [/\bcity\b|town/i, "city"],
    [/\b(state|province)\b(?!ment)/i, "state"],
    [/zip|postal/i, "postalCode"],
    [/\bcountry\b(?!.*code)/i, "country"],
    [/linked ?in/i, "linkedin"],
    [/git ?hub/i, "github"],
    [/website|portfolio|personal (site|url|page)|blog/i, "website"],
    [/^(?!.*(?:hourly|current|previous|past|last|minimum|range)).*(?:salary|compensation|pay (expectation|requirement)|desired pay)/i, "salary"],
    [/available (?:to start|start date)|availability date|when can you start|earliest (?:possible )?start date|desired start date/i, "startDate"],
    [/how did you (hear|find|learn)|referral source|where did you (hear|find)/i, "howHeard"],
  ];
  const YES_NO_RULES = [
    [/^(?!.*(?:%|percent|overnight|international|up to)).*(?:willing|able|available|open) to travel/i,"travel"],
    [/(willing|able|available|open|comfortable).*(?:on[- ]?site|in[- ]office)/i,"onsite"],
    [/(willing|able|available|open|comfortable).*hybrid/i,"hybrid"],
    [/(willing|open|able) to relocate|open to relocation/i, "relocate"],
    [/(require|need|seek).*sponsor|sponsorship (?:required|needed)|^visa sponsorship/i, "needsSponsorship"],
    [/authori[sz]ed to work|legally (able|eligible|authori[sz]ed|permitted) to work|eligib\w* to work|right to work|work authori[sz]ation/i, "authorizedUS"],
    [/18 years|age of 18|at least 18|over 18/i, "over18"],
    [/(currently )?(live|reside|located|based) in the (united states|u\.?s\.?a?\b)/i, d => (/^(us|usa|united states)/i.test(d.country || "") ? "yes" : null)],
  ];

  const clean = s => String(s || "").replace(/\s+/g, " ").trim();
  const textOf = (id, root = document) => { const el = id && root.getElementById(id); return el ? clean(el.textContent) : ""; };
  function labelFor(el) {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(clean(l.textContent));
    parts.push(el.getAttribute("aria-label") || "");
    for (const id of (el.getAttribute("aria-labelledby") || "").split(/\s+/)) parts.push(textOf(id, el.getRootNode()));
    if (!parts.some(Boolean)) {
      const nearby = el.parentElement?.querySelector(":scope > label") || el.closest('[data-automation-id^="formField"], .field, .form-group')?.querySelector("label");
      if (nearby && (!nearby.control || nearby.control === el)) parts.push(clean(nearby.textContent));
    }
    if (!parts.some(Boolean)) {
      const title = el.closest("fieldset")?.querySelector("legend") || el.previousElementSibling;
      if (title && /^(LEGEND|LABEL|H[1-6]|P|SPAN)$/.test(title.tagName) && !title.querySelector("input,select,textarea"))
        parts.push(clean(title.textContent).slice(0,500));
    }
    parts.push(el.getAttribute("placeholder") || "", el.getAttribute("autocomplete") || "", el.getAttribute("data-automation-id") || "", el.name || "", el.id || "");
    let label = parts.filter(Boolean).join(" | ");
    if (!clean(label.replace(/\|/g, ""))) { // no label at all: the text of its container
      const box = el.closest("fieldset, [role=group], div, li, td, p"); label = box ? clean(box.textContent).slice(0, 160) : "";
    }
    return label.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  }
  function mark(el) { el.style.outline = "2px solid #1a73e8"; el.style.outlineOffset = "1px"; }
  function setNative(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); // React and similar frameworks watch the native setter
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function setValue(el, value) {
    setNative(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    if (!el.value) return;
    mark(el); touched.add(el); filledCount++;
    if (el.tagName !== "SELECT") { ours.set(el, (ours.get(el) || 0) + 1); if (!filledEls.includes(el)) filledEls.push(el); }
  }
  const visible = el => el.offsetParent !== null || el.getClientRects().length > 0;
  const yesNo = v => (v === "yes" ? /^\s*(yes|y)\b/i : v === "no" ? /^\s*(no|n)\b/i : null);
  const valueOf = (key, d) => (typeof key === "function" ? key(d) : d[key]) || null;

  /** What to answer for a question label: { test(optionText), text (to type into searchable dropdowns) } or null. */
  const ambiguous = label => /\b(without|not|never|no longer|under 18|other than)\b|(?:authori[sz]|eligible).*sponsor|sponsor.*(?:authori[sz]|eligible)|(?:canada|uk|united kingdom|australia|india)\b/i.test(label);
  function voluntary(label) {
    const q = label.split(" | ")[0].trim();
    if (/ever had|history of|past|prefer not|decline|not a veteran|not hispanic|accommodation|spouse|relative|gender|consent|certif|signature|religio|medical|explain|describe/i.test(q)) return null;
    const choice = (text, pattern) => ({text, test: s => pattern.test(clean(s)), choiceOnly:true});
    if (/hispanic|latino/i.test(q) && !/race/i.test(q) && data.hispanic)
      return data.hispanic === "no" ? choice("No",/^(no|not hispanic or latino|non[- ]hispanic)$/i) : choice("Yes",/^(yes|hispanic or latino)$/i);
    if (/\brace\b|racial|ethnicity/i.test(q) && data.race)
      return {text:data.race, choiceOnly:true, test:s => clean(s).toLowerCase() === data.race.toLowerCase() ||
        (data.race.toLowerCase()==="white" && data.hispanic==="no" && /^white\s*\((?:not |non[- ])hispanic(?: or latino)?\)$/i.test(clean(s)))};
    if (/veteran/i.test(q) && data.veteran)
      return data.veteran === "no" ? choice("No",/^(no|(?:i am )?not a (?:protected )?veteran|i (?:am not|do not identify as) a protected veteran|i am not a veteran of the u\.?s\.? armed forces)[.]?$/i)
        : !/protected|disabled|wartime/i.test(q) ? choice("Yes",/^yes$/i) : null;
    if (/disabilit/i.test(q) && data.disability)
      return data.disability === "no" ? choice("No",/^no(?:,? i do not have a disability)?[.]?$/i) : choice("Yes",/^yes(?:,? i have a disability)?[.]?$/i);
    return null;
  }
  function answerFor(label) {
    if (/disabilit|veteran|hispanic|latino|\brace\b|racial|ethnicity/i.test(label)) return voluntary(label);
    if (/how did you (hear|find|learn)|referral source|where did you (hear|find)/i.test(label) && data.howHeard === "Employer website")
      return {text:data.howHeard, test:s=>/^(?:employer|company|corporate|our|careers?) (?:career[s]? )?(?:website|site|page)$/i.test(clean(s))};
    if (!label || NEVER.test(label)) return null;
    for (const [re, key] of YES_NO_RULES) if (re.test(label)) {
      if (key === "authorizedUS" && !/\bunited states\b/i.test(label) && !/\bU\.?S\.?A?\b/.test(label)) return null;
      if (ambiguous(label)) return null;
      const v = valueOf(key, data); const t = yesNo(v); return t ? { test: s => t.test(s), text: v === "yes" ? "Yes" : "No" } : null;
    }
    for (const [re, key] of TEXT_RULES) if (re.test(label)) {
      const v = valueOf(key, data); if (!v) return null;
      return { key: typeof key === "string" ? key : "location", text: typeof key === "string" ? v : (data.city || v), test: optionTest(typeof key === "string" ? key : "location", v) };
    }
    return null;
  }
  function optionTest(key, v) {
    const want = v.toLowerCase().trim();
    if (key === "country" && /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/.test(want))
      return s => /^(united states( of america)?|usa|us|u\.s\.a?\.?)(\s*\(.*\))?$/i.test(clean(s)) || /^united states\s*[+(]/i.test(clean(s));
    if (key === "state") return s => { const t = clean(s).toLowerCase(); return t === want || t === STATE_ABBR[want] || STATE_ABBR[t] === want || t.startsWith(want + " ") || t.startsWith((STATE_ABBR[want] || "~") + " -"); };
    if (key === "city" || key === "location") {
      const city = (data.city || want.split(",")[0]).toLowerCase(), st = (data.state || "").toLowerCase();
      return s => { const t = clean(s).toLowerCase(); return t.startsWith(city) && (!st || t.includes(st) || t.includes(STATE_ABBR[st] || "~") || !/,/.test(t)); };
    }
    return s => { const t = clean(s).toLowerCase(); return t === want || (want.length > 2 && t.startsWith(want)); };
  }


  // Map only visible, already-created rows. Never click Add, Continue or Submit.
  function historyValue(el, label) {
    const group = el.closest('fieldset,[role="group"],[data-automation-id^="workExperience-"],[data-automation-id^="education-"],[data-automation-id^="project-"]');
    const heading = group?.querySelector("legend,h2,h3,h4")?.textContent || group?.getAttribute("aria-label") || group?.getAttribute("data-automation-id") || "";
    const projectGroup = heading.trim().match(/^(?:(?:personal|academic|selected|technical)\s+)?projects?(?:\s*[-#:]*\s*(\d+))?$/i);
    const projectField = label.split(" | ")[0].trim().replace(/^название проекта/i,"Project name").replace(/^описание проекта/i,"Project description").match(/^(?:(project)\s*[-#:]*\s*(\d+)?\s*)?(name|title|description|summary)(?:\s*#?\s*(\d+))?\s*[:*]*$/i);
    if (projectField && (projectField[1] || projectGroup)) {
      const key = /name|title/i.test(projectField[3]) ? "name" : "description";
      const number = projectField[2] || projectField[4] || projectGroup?.[1];
      let index = number ? Number(number) - 1 : 0;
      if (!number) {
        const fields = [...el.getRootNode().querySelectorAll("input,textarea")].filter(field =>
          visible(field) && labelFor(field).split(" | ")[0].trim().toLowerCase() === label.split(" | ")[0].trim().toLowerCase() &&
          (projectField[1] || field.closest("fieldset,[role=group]")?.querySelector("legend,h2,h3,h4")?.textContent === heading));
        index = Math.max(0, fields.indexOf(el));
      }
      return data.projects?.[index]?.[key] || "";
    }
    const n = heading.match(/(?:work\s*experience|employment|education)\s*[-#:]?\s*(\d+)/i);
    const idx = n ? Math.max(0, Number(n[1])-1) : 0;
    if (/education/i.test(heading) && idx > 0) {
      const school = data.schools?.[idx];
      if (!school) return "";
      if (/school|university|institution/i.test(label)) return school.school;
      if (/degree/i.test(label)) return school.degree;
      if (/major|field of study/i.test(label)) return school.field;
      if (/graduation/i.test(label)) return school.end;
      return "";
    }
    const work = /work\s*experience|employment history|previous employment/i.test(heading);
    if (!work && !/^(current |most recent )?(job title|employer name|company name|employer|company)\s*\*?\s*(\||$)/i.test(label)) return null;
    const job = data.workHistory?.[idx];
    if (!job || /previous employer|supervisor|contact|reference|salary|reason|permission|address|phone|email|why|how|describe|tell us/i.test(label)) return "";
    if (/job title|position title|^title\b/i.test(label)) return job.title;
    if (/company|employer/i.test(label)) return job.company;
    if (work && /^location\b/i.test(label)) return job.location;
    if (work && /role description|responsibilities|job description|duties/i.test(label)) return job.bullets?.join("\n");
    if (work && /^(from|start date)\b/i.test(label)) return job.start;
    if (work && /^(to|end date)\b/i.test(label)) return /present|current/i.test(job.end) ? "" : job.end;
    return work ? "" : null;
  }

  const letterPattern=/cover[\s-]*letter|letter of (?:interest|motivation|application)|motivation(?:al)? letter|сопроводительн[а-яё]* письм[а-яё]*|мотивационн[а-яё]* письм[а-яё]*/i;
  const letterBoxes=new WeakMap();
  let pendingLetter, autoAttempted=false, letterNotice="";
  function letterField(field) {
    if (!host.draft || !["textarea","text","file"].includes(field.type) || field.disabled || field.readOnly) return null;
    const file=field.type==="file";
    const wrapper=field.closest(".field,.form-group,[data-automation-id^=formField]");
    const anchor=field.closest("label") || (visible(field)?field:[...(field.labels||[])].find(visible) || wrapper);
    if(!anchor || !visible(anchor) || (!file && !visible(field))) return null;
    const label=labelFor(field);
    const primary=label.split(" | ")[0];
    const context=wrapper && wrapper.querySelectorAll("input,textarea").length===1 ? clean(wrapper.textContent).slice(0,400) : "";
    const name=letterPattern.test(primary)?primary:letterPattern.test(label)?label:context;
    if(!letterPattern.test(name) || /r[eé]sum[eé]|\bcv\b|резюме|portfolio|transcript|password|phone|email|url|link to/i.test(name)) return null;
    const optional=/optional|not required|необязател|не обязател|по желанию/i.test(name);
    const required=field.required || field.getAttribute("aria-required")==="true" ||
      (!optional && (/\*|\brequired\b|обязател/i.test(name.replace(/\*\/\*/g,"")) || wrapper?.classList.contains("required")));
    const supported=!file || !field.accept || /pdf|\*\/\*/i.test(field.accept);
    const ru=/письм/i.test(name);
    return {anchor,file,ru,supported,question:ru?"Сопроводительное письмо":"Cover letter",
      state:required?"required":optional?"optional":"unspecified"};
  }
  function offerLetter(field,info) {
    const {file,ru,supported,question,state,anchor}=info;
    const label=labelFor(field);
    const previous=letterBoxes.get(field);
    if(previous?.box.isConnected) {
      if(!field.value && previous.state===state && previous.label===label && previous.supported===supported) return;
      previous.box.remove();
    }
    if(field.value || field.files?.length || userEdited.has(field)) return;
    const box=document.createElement("div");
    box.style.cssText="display:block;clear:both;width:100%;margin:8px 0";
    const root=box.attachShadow({mode:"closed"});
    root.innerHTML='<style>section{font:14px/1.5 system-ui;background:#f4f7ff;color:#172e54;padding:12px;border:1px solid #b6c7e3;border-radius:12px}strong,span{display:block}button,textarea{font:inherit}button{border:0;background:#1d5199;color:white;padding:6px 12px;border-radius:18px;cursor:pointer;margin:6px 8px 0 0}button:disabled{opacity:.6}textarea{display:block;width:100%;box-sizing:border-box;min-height:14em;margin-top:8px;color:#151515;background:white;padding:8px}</style><section><strong></strong><span role="status"></span><button type="button"></button></section>';
    const panel=root.querySelector("section"), status=root.querySelector("span"), button=root.querySelector("button");
    const title=question+" · "+(ru?{required:"обязательно",optional:"по желанию",unspecified:"обязательность не указана"}[state]:
      {required:"required",optional:"optional",unspecified:"requirement unclear"}[state]);
    root.querySelector("strong").textContent=title;
    button.textContent=ru?"Создать письмо":"Generate cover letter";
    letterBoxes.set(field,{box,state,label,supported});
    anchor.after(box);
    function valid(){
      return box.isConnected && field.isConnected && !field.value && !field.files?.length && !userEdited.has(field) &&
        labelFor(field)===label && letterField(field)?.supported===supported && (field.type==="file")===file;
    }
    async function generate() {
      if(!valid()||button.disabled) return;
      button.disabled=true;
      status.textContent=ru?"Подготовка письма…":"Drafting from your saved posting and resume…";
      try{
        pendingLetter??=host.draft(question,file?-1:field.maxLength);
        const result=await pendingLetter;
        if(!valid()){box.remove();return;}
        if(!result?.answer) throw Error(result?.error||"No letter returned.");
        button.remove();
        const review=document.createElement("textarea");
        review.setAttribute("aria-label",question);
        review.value=result.answer;
        const use=document.createElement("button"), cancel=document.createElement("button");
        use.type=cancel.type="button";
        use.textContent=!supported?(ru?"Выделить текст":"Select text"):file?(ru?"Прикрепить PDF":"Attach reviewed PDF"):(ru?"Вставить письмо":"Insert letter");
        cancel.textContent=ru?"Отменить":"Discard";
        status.textContent=(result.target?result.target+" · ":"")+(result.titleOnly?(ru?"Нет описания вакансии. ":"Only the job title and company were available. "):"")+
          (!supported?(ru?"Скопируйте текст в документ нужного формата.":"PDF not accepted. Copy into an accepted document format."):
          file?(ru?"Проверьте письмо. Прикрепление может сразу отправить файл работодателю.":"Review first. Attaching may upload the file to the employer immediately."):
          (ru?"Проверьте и отредактируйте текст.":"Review the facts and edit before inserting."));
        panel.append(review,use,cancel);
        cancel.onclick=e=>{if(e.isTrusted){pendingLetter=null;panel.replaceChildren(root.querySelector("strong"),status,button);status.textContent="";button.disabled=false;}};
        use.onclick=async e=>{
          if(!e.isTrusted||!valid()||!review.value.trim()||use.disabled) return;
          if(!supported){review.select();return;}
          const value=review.value.trim();
          if(!file) {
            if(field.maxLength>0 && value.length>field.maxLength){status.textContent=(ru?"Максимум символов — ":"Maximum characters · ")+field.maxLength;return;}
            userEdited.add(field); setValue(field,value); box.remove(); schedule();return;
          }
          use.disabled=cancel.disabled=review.disabled=true;
          try{
            const rendered=await host.letterPdf(value);
            if(!valid()) {box.remove();return;}
            if(!rendered?.pdf) throw Error(rendered?.error||"Could not prepare PDF.");
            const transfer=new DataTransfer();
            transfer.items.add(new File([Uint8Array.from(atob(rendered.pdf),c=>c.charCodeAt(0))],"Cover-Letter.pdf",{type:"application/pdf"}));
            field.files=transfer.files;
            if(!field.files.length) throw Error("The file control rejected the PDF.");
            userEdited.add(field);
            field.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
            field.dispatchEvent(new Event("change",{bubbles:true,composed:true}));
            panel.textContent=ru?"Файл выбран. Проверьте загрузку.":"Cover-Letter.pdf selected. Check the upload confirmation.";
            schedule();
          }catch(error){status.textContent=error.message;use.disabled=cancel.disabled=review.disabled=false;}
        };
      }catch(error){pendingLetter=null;status.textContent=error.message;button.disabled=false;}
    }
    button.onclick=e=>{if(e.isTrusted) void generate();};
    if(state==="required" && !autoAttempted) {autoAttempted=true;void generate();}
  }

  const drafts = new WeakMap();
  function offerDraft(field) {
    if (!host.draft || !visible(field) || field.disabled || field.readOnly || field.value ||
        drafts.get(field)?.isConnected || !["textarea","text"].includes(field.type)) return;
    const label = labelFor(field);
    if (/password|social security|\bssn\b|gender|ethnic|veteran|disabilit|birth|signature|sponsor|authori[sz]ation|religio|pronoun|\brace\b|citizenship|salary|compensation|consent|captcha|criminal|medical|sexual|age of|legal name|e-?mail|phone|address|reference|confidential/i.test(label)) return;
    const question = label.split(" | ")[0].trim().slice(0,1200);
    if (!/tell (me|us)|why |describe|explain|share |give (me|us|an)|what |how |about yourself|cover letter|additional (information|comments)|motivation|interest in/i.test(question) &&
        !(field.type === "textarea" && question.includes(" ") && !TEXT_RULES.some(([re])=>re.test(label)))) return;
    if (YES_NO_RULES.some(([re])=>re.test(label)) || /how did you (hear|find|learn)/i.test(label)) return;
    const box = document.createElement("div");
    box.style.cssText = "display:block;margin:6px 0;width:100%";
    const root = box.attachShadow({mode:"closed"});
    root.innerHTML = '<style>button,textarea,span{font:14px system-ui}button{cursor:pointer;border:1px solid #3466bb;border-radius:16px;color:#174ea6;background:white;padding:6px 12px;margin:3px}textarea{width:98%;min-height:8em;display:block;color:#111;background:white}span{display:block}</style><button type="button">Draft with AI</button><span role="status"></span>';
    const button = root.querySelector("button"), status = root.querySelector("span");
    button.title = "Send this question, resume experience and the saved posting to your selected AI provider";
    button.onclick = async event => {
      if (!event.isTrusted || button.disabled || field.value) return;
      button.disabled = true;
      status.textContent = "Drafting…";
      try {
        const result = await host.draft(question, field.maxLength);
        if (!field.isConnected || field.value || labelFor(field).split(" | ")[0].trim().slice(0,1200) !== question) {
          box.remove(); return;
        }
        if (!result?.answer) throw Error(result?.error || "No draft returned.");
        const review = document.createElement("textarea"), insert = document.createElement("button"), cancel = document.createElement("button");
        review.value = result.answer;
        insert.textContent = "Use answer"; cancel.textContent = "Discard";
        status.textContent = "Check the facts and edit before inserting.";
        root.append(review,insert,cancel);
        cancel.onclick = () => { review.remove(); insert.remove(); cancel.remove(); button.disabled=false; status.textContent=""; };
        insert.onclick = e => {
          if (!e.isTrusted || !review.value.trim() || !field.isConnected || field.value || labelFor(field).split(" | ")[0].trim().slice(0,1200) !== question) return;
          if (field.maxLength > 0 && review.value.length > field.maxLength) { status.textContent = "Shorten to " + field.maxLength + " characters."; return; }
          userEdited.add(field);
          setValue(field,review.value.trim());
          box.remove();
        };
      } catch (error) { status.textContent = error.message; button.disabled=false; }
    };
    drafts.set(field, box);
    (field.closest("label") || field).after(box);
  }

  function fillText(el) {
    // We filled it and the page emptied it again (React hydration): fill again, a few times at most, unless the user was there.
    const again = touched.has(el) && !el.value && (ours.get(el) || 0) < 3 && !userEdited.has(el) && document.activeElement !== el;
    if ((touched.has(el) && !again) || userEdited.has(el) || el.disabled || el.readOnly || !visible(el) || el.value) return;
    if (isDropdownInput(el)) return;
    const type = (el.type || "text").toLowerCase();
    if (!["text", "email", "tel", "url", "search", "number", "date", "textarea"].includes(type) && el.tagName !== "TEXTAREA") return;
    const label = labelFor(el); if (!label || NEVER.test(label)) return;
    if (YES_NO_RULES.some(([re]) => re.test(label)) || /\?/.test(label) && !/how did you|where did you|when can you|where are you|salary|compensation/i.test(label)) return;
    const history = historyValue(el,label);
    if (history != null) {
      if (history && ["text","textarea"].includes(type)) setValue(el,history);
      return;
    }
    const auto = (el.getAttribute("autocomplete") || "").toLowerCase();
    const byAuto = { "given-name": "firstName", "family-name": "lastName", email: "email", tel: "phone", "tel-national": "phone", "address-line1": "address1",
                     "address-level2": "city", "address-level1": "state", "postal-code": "postalCode", "country-name": "country" }[auto];
    let value = byAuto ? data[byAuto] : null;
    if (/graduation year|year of graduation/i.test(label)) value = data.graduation?.match(/\b(?:19|20)\d{2}\b/)?.[0];
    if (value == null) for (const [re, key] of TEXT_RULES) if (re.test(label)) { value = valueOf(key, data); break; }
    if (type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return;
    if (type === "number" && value && /^\$?[\d,]+$/.test(value)) value = value.replace(/[$,]/g, "");
    if (value) { log(again ? "refill" : "fill", label.slice(0, 40)); setValue(el, value); }
  }
  function fillSelect(el) {
    if (touched.has(el) || userEdited.has(el) || el.disabled || !visible(el)) return;
    if (el.value && !/^(select|choose|please select|--)/i.test(clean(el.selectedOptions[0]?.text))) return; // already chosen
    const want = answerFor(labelFor(el)); if (!want) return;
    const opt = [...el.options].find(o => o.value && want.test(clean(o.text)));
    if (opt) setValue(el, opt.value);
  }
  function fillRadios(root) {
    // Group radios by name; the question is the group's legend / label / the nearest container text.
    const groups = new Map();
    for (const r of root.querySelectorAll('input[type="radio"]')) if (r.name && visible(r)) (groups.get(r.name) || groups.set(r.name, []).get(r.name)).push(r);
    for (const radios of groups.values()) {
      if (radios.some(r => r.checked || touched.has(r))) continue;
      const box = radios[0].closest("fieldset, [role=radiogroup], [role=group]") || radios[0].parentElement?.parentElement?.parentElement;
      const q = clean((box?.querySelector("legend")?.textContent) || box?.getAttribute?.("aria-label") || textOf(box?.getAttribute?.("aria-labelledby")) || box?.textContent || "").slice(0, 300);
      const t = answerFor(q);
      if (!t) continue;
      const pick = radios.find(r => t.test(clean([...(r.labels || [])].map(l => l.textContent).join(" ") || r.value)));
      if (pick) { pick.click(); touched.add(pick); filledCount++; }
    }
  }

  // ---- dropdown widgets: <input role=combobox> (react-select: Greenhouse, Lever...) and list buttons (Workday)
  function isDropdownInput(el) { return el.tagName === "INPUT" && el.getAttribute("role") === "combobox" && el.getAttribute("aria-autocomplete") !== "none"; }
  function dropdowns(root) {
    const out = [];
    for (const el of root.querySelectorAll('input[role="combobox"], button[aria-haspopup="listbox"], [role="combobox"][aria-haspopup="listbox"]:not(input)')) {
      if (el.type === "submit" || touched.has(el) || userEdited.has(el) || el.disabled || !visible(el) || el.closest("#job-monitor-autofill")) continue;
      if (/(^|[-_ ])iti[-_]|phone.?country|country.?code|dial/i.test(el.id + " " + el.className + " " + (el.getAttribute("aria-label") || ""))) continue; // phone country pickers
      if (!dropdownEmpty(el)) continue;
      out.push(el);
    }
    return out;
  }
  function dropdownEmpty(el) {
    if (el.tagName === "INPUT") {
      if (el.value) return false;
      const shell = el.closest('[class*="container"], .select-shell, [class*="Select"]');
      return !shell?.querySelector('[class*="single-value"], [class*="singleValue"], [class*="multi-value"], [class*="multiValue"]');
    }
    const t = clean(el.textContent);
    return !t || /^(select|choose|please|--|none selected)/i.test(t);
  }
  function center(el) { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + r.height / 2), ok: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight }; }
  async function press(el) {
    el.scrollIntoView({ block: "center", behavior: "instant" });
    await sleep(80);
    const c = center(el);
    if (host.click && c.ok && el.isConnected && el.contains(document.elementFromPoint(c.x,c.y))) { clickingNow = true; try { await host.click(c.x, c.y); } finally { setTimeout(() => { clickingNow = false; }, 50); } return; }
    if (!el.isConnected) return;
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    el.click();
  }
  function optionsFor(el) {
    const ids = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].filter(Boolean);
    for (const id of ids) { const lb = document.getElementById(id); if (lb) { const o = [...lb.querySelectorAll('[role="option"]')].filter(visible); if (o.length) return o; } }
    if (el.id) { const o = [...document.querySelectorAll(`[id^="react-select-${CSS.escape(el.id)}-option"]`)].filter(visible); if (o.length) return o; }
    return [...document.querySelectorAll('[role="listbox"] [role="option"], [role="option"]')].filter(o => visible(o) && !/(^|[-_])iti[-_]/.test(o.id + " " + o.className) && !o.closest("[class*=iti], [class*=phone], [class*=dial]"));
  }
  async function waitOptions(el, ms, want) {
    let o = [];
    for (let t = 0; t < ms; t += 150) {
      o = optionsFor(el).filter(x => !/^(loading|searching)/i.test(clean(x.textContent)));
      if (o.length && (!want || o.some(x => want.test(clean(x.textContent))))) break;
      await sleep(150);
    }
    return o;
  }
  async function fillDropdown(el) {
    touched.add(el);
    const want = answerFor(labelFor(el)); if (!want) return;
    log("dropdown", labelFor(el), "->", want.text);
    const y0 = scrollY;
    const target = el.tagName === "INPUT" ? (el.closest('[class*="control"]') || el) : el;
    await press(target);
    let opts = await waitOptions(el, 1500, want);
    let pick = opts.find(o => want.test(clean(o.textContent)));
    log("options", opts.map(o => clean(o.textContent)).slice(0, 6));
    if (!pick && !want.choiceOnly && el.tagName === "INPUT" && want.text) { // searchable list (country, city...): type to search
      el.focus(); setNative(el, want.text);
      opts = await waitOptions(el, 5000, want);
      pick = opts.find(o => want.test(clean(o.textContent)));
    }
    log("pick", pick && clean(pick.textContent), "from", opts.map(o => clean(o.textContent)).slice(0, 6));
    if (pick) {
      pick.scrollIntoView({ block: "nearest", behavior: "instant" });
      await sleep(60);
      await press(pick);
      await sleep(250);
      if (dropdownEmpty(el)) pick.click(); // some lists only listen to script clicks
      await sleep(150);
      if (!dropdownEmpty(el)) { mark(target); filledCount++; }
    } else {
      if (el.tagName === "INPUT" && el.value) setNative(el, "");
      (document.activeElement || el).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    }
    scrollTo({ top: y0, behavior: "instant" });
  }

  const observed = new WeakSet();
  function formRoots() {
    const roots = [document];
    for (const root of roots) {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot && node.getClientRects().length) roots.push(node.shadowRoot);
      }
      if (root !== document && !observed.has(root)) {
        observed.add(root);
        new MutationObserver(schedule).observe(root, {childList:true, subtree:true});
      }
    }
    return roots;
  }
  function embeddedForms() {
    for (const frame of document.querySelectorAll("iframe[src]")) {
      if (!visible(frame) || frame.dataset.jmLink || !/^https:\/\/(?:[\w.-]+\.)?(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|myworkdayjobs\.com|icims\.com|smartrecruiters\.com)\//i.test(frame.src)) continue;
      frame.dataset.jmLink = "1";
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "Open embedded application for autofill";
      const target = frame.src;
      open.onclick = event => { if (event.isTrusted) location.assign(target); };
      frame.before(open);
    }
  }
  async function fillAll() {
    if (!data || busy) return;
    busy = true;
    const before = filledCount, previousNotice=letterNotice;
    letterNotice="";
    try {
      embeddedForms();
      for (const root of formRoots()) {
        for (const field of root.querySelectorAll("input,textarea")) {
          const letter=letterField(field);
          if(letter) {
            if(!field.value && !userEdited.has(field)) {
              if(!letterNotice || letter.state==="required") letterNotice=letter.question+" · "+(letter.ru?(letter.state==="required"?"обязательно":"проверьте поле"):letter.state)+". ";
              offerLetter(field,letter);
            }
            continue;
          }
          if (["radio","checkbox","file","hidden","password"].includes(field.type)) continue;
          try { fillText(field); offerDraft(field); } catch (error) { log(error); }
        }
        for (const el of root.querySelectorAll("select")) fillSelect(el);
        fillRadios(root);
        for (const el of dropdowns(root)) {
          if (answerFor(labelFor(el))) try { await fillDropdown(el); } catch (error) { log(error); }
        }
      }
    } finally { busy = false; }
    if (dirty) { dirty = false; schedule(); } // the page changed while we were busy (hydration, next step...)
    if (previousNotice!==letterNotice || filledCount !== before || !document.getElementById("job-monitor-autofill")) banner();
  }

  async function attachReviewed(event, status) {
    if (!event.isTrusted || !data?.hasReviewedPdf) return;
    const controls = formRoots().flatMap(root=>Array.from(root.querySelectorAll('input[type="file"]')));
    const matches = controls.filter(el=>{
      const context = labelFor(el) + " " + clean(el.closest("label,.field,.form-group,[data-automation-id^=formField]")?.textContent).slice(0,160);
      return !el.disabled && (!el.accept || /pdf|\*\/\*/i.test(el.accept)) &&
        /r[eé]sum[eé]|\bcv\b|curriculum vitae/i.test(context) && !letterPattern.test(context) && !/transcript|photo|portfolio/i.test(context);
    });
    if (matches.length !== 1) {
      status.textContent = "Find the resume upload step and try again. If the field is unclear, use Download PDF and upload it manually.";
      return;
    }
    const input = matches[0];
    if (input.files.length) { status.textContent="A file is already selected. Remove it first to replace it."; return; }
    try {
      const bytes = await host.reviewedPdf();
      if (!bytes || !input.isConnected || input.disabled || input.files.length) {status.textContent="Attachment cancelled.";return;}
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],"Resume.pdf",{type:"application/pdf"}));
      input.files = transfer.files;
      if (!input.files.length) throw Error("File rejected");
      input.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
      input.dispatchEvent(new Event("change",{bubbles:true,composed:true}));
      status.textContent="Resume.pdf selected. Check the employer’s upload confirmation before submitting.";
    } catch { status.textContent="Could not attach. Download the PDF and use the employer’s file picker."; }
  }
  function banner() {
    let el = document.getElementById("job-monitor-autofill");
    if (!el) {
      el = document.createElement("div"); el.id = "job-monitor-autofill";
      el.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
      const shadow = el.attachShadow({ mode: "closed" });
      shadow.innerHTML = `<style>
        .b{font:13px/1.4 system-ui,Segoe UI,Roboto,sans-serif;background:#fff;color:#1f1f1f;border:1px solid #c4c7c5;border-radius:12px;padding:10px 12px;max-width:320px;box-shadow:0 2px 8px rgba(0,0,0,.2)}
        .b strong{display:block;margin-bottom:2px} button{font:inherit;margin-top:6px;margin-right:6px;border-radius:16px;border:1px solid #747775;background:#fff;color:#1f1f1f;padding:3px 10px;cursor:pointer}
        </style><div class="b"><strong>Job Monitor autofill</strong><span id="t"></span><br><button id="again">Fill this page</button><button id="hide">Hide</button></div>`;
      shadow.getElementById("again").onclick = e => { if (e.isTrusted) run(); };
      shadow.getElementById("hide").onclick = () => { el.style.display = "none"; };
      el._t = shadow.getElementById("t");
      if (data?.hasReviewedPdf && host.reviewedPdf) {
        const attach=document.createElement("button"), status=document.createElement("div");
        attach.type="button";
        attach.textContent="Attach reviewed resume";
        attach.onclick=e=>attachReviewed(e,status);
        status.setAttribute("role","status");
        shadow.querySelector(".b").append(document.createElement("br"),attach,status);
      }
      document.documentElement.appendChild(el);
    }
    el._t.textContent = letterNotice + `${filledCount ? `Filled ${filledCount} field${filledCount === 1 ? "" : "s"} (outlined in blue).` : "No matching empty fields on this page yet."} Check every answer and attach your resume yourself. Job Monitor never submits for you.`;
  }

  let timer = null;
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; fillAll(); }, 350); };
  let watching = false;
  async function run() {
    const el = document.getElementById("job-monitor-autofill");
    if (el) el.style.display = "";
    if (busy) { dirty = true; return; }
    for (const root of formRoots()) for (const field of root.querySelectorAll("input,textarea,select,[role=combobox],button[aria-haspopup=listbox]")) {
      if (!userEdited.has(field) && (!field.value || isDropdownInput(field))) { touched.delete(field); ours.delete(field); }
    }
    filledCount = 0;
    await start();
    if (data) banner();
  }
  host.onRun?.(run);
  async function start() {
    try { data = await host.getData(); } catch {
      banner();
      document.getElementById("job-monitor-autofill")._t.textContent = "Unable to load your application profile. Retry Fill this page.";
      return;
    }
    if (!data) return;
    if (watching) return fillAll();
    watching = true;
    new MutationObserver(m => { if (m.some(r => !(r.target instanceof Element && r.target.closest?.("#job-monitor-autofill")))) { if (busy) dirty = true; else schedule(); } })
      .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "disabled", "required", "aria-required", "accept", "aria-label", "aria-labelledby", "class", "style"] });
    banner();
    await fillAll();
    setInterval(() => {
      if (!busy && filledEls.some(el => el.isConnected && !el.value && (ours.get(el) || 0) < 3 && !userEdited.has(el) && document.activeElement !== el)) fillAll();
    }, 1500);
  }
  if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", start); else start();

}
