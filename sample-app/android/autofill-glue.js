// Android apply screen: ApplyActivity wraps this file (after desktop/autofill-core.js) as
//   (function () { var DATA = {...details...}; <core> <this glue> })();
// and runs it in the page's main frame only, so embedded iframes (ads, trackers) never get the details.
/* global jobMonitorAutofill, DATA, JobMonitorApply */
jobMonitorAutofill({
  onRun: fn => { window.__jmFill = profile => { if (profile) DATA = profile; return fn(); }; },
  draft: (question, limit) => new Promise((resolve, reject) => {
    if (window.__jmDraft) { reject(Error("Finish the previous draft first.")); return; }
    window.__jmDraft = result => { delete window.__jmDraft; resolve(result); };
    JobMonitorApply.draft(question, limit);
  }),
  letterPdf: text => new Promise((resolve,reject)=>{
    if(window.__jmDraft){reject(Error("Finish the previous draft first."));return;}
    if(text.length>5000){reject(Error("Shorten the letter to 5000 characters."));return;}
    window.__jmDraft=result=>{delete window.__jmDraft; resolve(result);};
    JobMonitorApply.letterPdf(text);
  }),
  getData: async () => ({...DATA,hasReviewedPdf:!!JobMonitorApply.hasResume?.()}),
  reviewedPdf: () => new Promise(resolve=>{
    window.__jmResume = pdf => { delete window.__jmResume; resolve(pdf); };
    JobMonitorApply.requestResume();
  }),
  // A real tap from the app (MotionEvent): dropdown widgets ignore clicks made by scripts. CSS px -> screen px.
  click: async (x, y) => {
    const vv = window.visualViewport, s = (vv ? vv.scale : 1) * (window.devicePixelRatio || 1);
    JobMonitorApply.click((x - (vv ? vv.offsetLeft : 0)) * s, (y - (vv ? vv.offsetTop : 0)) * s);
    await new Promise(r => setTimeout(r, 200));
  },
});
