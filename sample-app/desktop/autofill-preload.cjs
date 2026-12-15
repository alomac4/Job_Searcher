// Preload of the desktop apply window (sandboxed, context-isolated: the page's own scripts cannot reach this code or
// the IPC channel). The build puts desktop/autofill-core.js in front of this file (build/app/build/autofill.cjs).
/* global jobMonitorAutofill */
const { ipcRenderer } = require("electron");

jobMonitorAutofill({
  onRun: fn => ipcRenderer.on("autofill:run", () => fn()),
  draft: (question, limit) => ipcRenderer.invoke("autofill:draft", question, limit),
  letterPdf: text => ipcRenderer.invoke("autofill:letter-pdf", text),
  reviewedPdf: () => ipcRenderer.invoke("autofill:pdf"),
  getData: () => ipcRenderer.invoke("autofill:get"),
  // A real click from the main process: dropdown widgets ignore clicks made by scripts.
  click: (x, y) => ipcRenderer.invoke("autofill:click", { x, y }),
});
