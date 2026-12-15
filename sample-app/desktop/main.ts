// Job Monitor desktop app (Electron main process).
// Starts the job-search server inside the app, shows it in a window, and keeps running in the system tray when the
// window is closed so scheduled searches continue.
import { app, BrowserWindow, WebContentsView, Menu, Tray, nativeImage, shell, Notification, safeStorage, ipcMain } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startServer, type ServerHandle } from "../server/src/server.ts";
import type { Secrets } from "../server/src/ai.ts";
import { png } from "./icon.mjs";

const APP_ROOT = app.getAppPath();                        // build/app (dev) or resources/app (installed)
// Development keeps using sample-app/.data so jobs collected earlier stay; the installed app uses the user's profile.
const DATA_DIR = process.env.DATA_DIR ?? (app.isPackaged ? join(app.getPath("userData"), "data") : join(APP_ROOT, "../../.data"));
process.env.PDFJS_PATH = pathToFileURL(join(APP_ROOT, "build/pdfjs/pdf.mjs")).href;

// Secrets (the Claude API key) are encrypted with Windows DPAPI for this user account; never stored as plain text.
const SECRETS_FILE = join(DATA_DIR, "secrets.bin");
const secrets: Secrets = {
  async get(name) {
    if (!existsSync(SECRETS_FILE) || !safeStorage.isEncryptionAvailable()) return null;
    try { return JSON.parse(safeStorage.decryptString(readFileSync(SECRETS_FILE)))[name] ?? null; } catch { return null; }
  },
  async set(name, value) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows could not provide encryption for this account.");
    let all: Record<string, string> = {};
    try { if (existsSync(SECRETS_FILE)) all = JSON.parse(safeStorage.decryptString(readFileSync(SECRETS_FILE))); } catch { /* start over */ }
    if (value) all[name] = value; else delete all[name];
    writeFileSync(SECRETS_FILE, safeStorage.encryptString(JSON.stringify(all)), { mode: 0o600 });
  },
};

let server: ServerHandle | null = null, win: BrowserWindow | null = null, tray: Tray | null = null, quitting = false, toldAboutTray = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => show());
app.setAppUserModelId("com.jobmonitor.desktop"); // Windows notifications need it

function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, title: "Job Monitor", backgroundColor: "#f8fafd", show: false,
    icon: nativeImage.createFromBuffer(png(256)), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  win.loadURL(`${server!.url}#token=${server!.token}`);
  win.once("ready-to-show", () => win?.show());
  // Explicit external links use the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(server!.url)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.on("close", e => {
    if (quitting) return;
    e.preventDefault(); win?.hide();
    if (!toldAboutTray && Notification.isSupported()) {
      toldAboutTray = true;
      new Notification({ title: "Job Monitor is still running", body: "Your searches keep running in the background. Use the tray icon to open or quit." }).show();
    }
  });
  win.on("closed", () => { win = null; });
}

// Keep the results mounted underneath the posting, with no applicant data until the user enables filling.
let closePreview: (() => void) | undefined;
function previewPosting(url: string) {
  closePreview?.();
  const host = win;
  if (!host) return;
  const view = new WebContentsView({ webPreferences: {
    preload: join(APP_ROOT, "build/autofill.cjs"), partition: "job-preview", sandbox: true, contextIsolation: true, nodeIntegration: false
  } });
  const page = view.webContents;
  const pageId = page.id;
  const history = page.navigationHistory;
  const oldTitle = host.getTitle();
  const fit = () => {
    const { width, height } = host.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  const close = () => {
    if (closePreview !== close) return;
    closePreview = undefined;
    applyData.delete(pageId);
    host.off("resize", fit);
    host.off("close", close);
    host.contentView.removeChildView(view);
    host.setMenu(Menu.getApplicationMenu());
    host.setAutoHideMenuBar(true);
    host.setMenuBarVisibility(false);
    host.setTitle(oldTitle);
    host.webContents.focus();
    if (!page.isDestroyed()) page.close();
  };
  closePreview = close;
  host.on("close", close);
  host.on("resize", fit);
  host.contentView.addChildView(view);
  host.setMenu(Menu.buildFromTemplate([
    { label: "Fill this page", accelerator: "Ctrl+Shift+F", click: () => {
      if (!page.getURL().startsWith("https://")) return;
      if (!applyData.has(pageId)) applyData.set(pageId, {url});
      page.send("autofill:run");
    } },
    { label: "Return to jobs", accelerator: "Ctrl+W", click: close },
    { label: "Back", accelerator: "Alt+Left", click: () => history.canGoBack() ? history.goBack() : close() },
    { label: "Forward", accelerator: "Alt+Right", click: () => { if (history.canGoForward()) history.goForward(); } },
    { label: "Reload", accelerator: "Ctrl+R", click: () => page.reload() },
    { label: "Open in browser", click: () => {
      const current = page.getURL();
      void shell.openExternal(/^https:\/\//i.test(current) ? current : url);
    } }
  ]));
  host.setAutoHideMenuBar(false);
  host.setMenuBarVisibility(true);
  fit();
  page.on("did-navigate", (_, target) => {
    if (closePreview === close && URL.canParse(target)) host.setTitle(new URL(target).host + " — Job Monitor");
  });
  page.on("will-navigate", (event, target) => { if (!/^https:\/\//i.test(target)) event.preventDefault(); });
  page.on("will-redirect", (event, target) => { if (!/^https:\/\//i.test(target)) event.preventDefault(); });
  page.setWindowOpenHandler(({ url: target }) => {
    if (/^https:\/\//i.test(target)) void page.loadURL(target).catch(() => {});
    return { action: "deny" };
  });
  page.once("destroyed", close);
  page.focus();
  void page.loadURL(url).catch(() => {
    if (closePreview === close) host.setTitle("Could not load posting — try Open in browser");
  });
}

// ---- Apply window: the employer's application page inside the app, with autofill (desktop/autofill-preload.cjs).
// Separate persistent session, so sign-ins to employer sites (Workday accounts...) stay but never mix with the app.
// The preload gets the user's application details over IPC; only apply windows are answered.
const applyData = new Map<number, {url:string; reviewedPdf?:string; letter?:Promise<any>}>();
async function localRequest(path: string, body?: object) {
  if (!server) throw Error("Job Monitor is offline.");
  const result = await fetch(server.url + "api/" + path, {
    method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + server.token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, redirect: "error"
  });
  const value = await result.json() as any;
  if (!result.ok) throw Error(value.error || "Unable to reach Job Monitor.");
  return value;
}
function applyPrefs() {
  return { preload: join(APP_ROOT, "build/autofill.cjs"), partition: "persist:apply", contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true };
}
function openApply(url: string, applicant: unknown, reviewedPdf?:string) {
  if (applicant === null) return previewPosting(url);
  const w = new BrowserWindow({ width: 1200, height: 900, title: "Apply — Job Monitor", icon: nativeImage.createFromBuffer(png(256)), autoHideMenuBar: true, webPreferences: applyPrefs() });
  function attach(current: BrowserWindow) {
    const page = current.webContents, id = page.id;
    applyData.set(id, {url,reviewedPdf});
    current.setMenu(Menu.buildFromTemplate([
      { label: "Fill this page", accelerator: "Ctrl+Shift+F", click: () => page.send("autofill:run") },
      { label: "Back", click: () => { if (page.navigationHistory.canGoBack()) page.navigationHistory.goBack(); } }
    ]));
    current.setAutoHideMenuBar(false);
    current.setMenuBarVisibility(true);
    page.setWindowOpenHandler(({url: u}) => /^https:/.test(u) ? { action:"allow", overrideBrowserWindowOptions:{ webPreferences:applyPrefs() } } : {action:"deny"});
    page.on("did-create-window", attach);
    current.on("closed", () => applyData.delete(id));
  }
  attach(w);
  w.loadURL(url);
}
ipcMain.handle("autofill:get", async e => {
  const job = applyData.get(e.sender.id);
  if (!job || !e.senderFrame?.url.startsWith("https://")) return null;
  return {...await localRequest("applicant"), hasReviewedPdf:!!job.reviewedPdf};
});
ipcMain.handle("autofill:pdf", e => e.senderFrame?.url.startsWith("https://") ? applyData.get(e.sender.id)?.reviewedPdf : null);
ipcMain.handle("autofill:draft", async (e, question: string, limit: number) => {
  const job = applyData.get(e.sender.id);
  if (!job || !e.senderFrame?.url.startsWith("https://")) throw Error("Open an application first.");
  const request=()=>localRequest("application-answer", {url:job.url,question,limit});
  if (/^(Cover letter|Сопроводительное письмо)$/.test(question)) {
    // Reuse one draft across reloads and multi-page applications.
    return job.letter ??= request().catch(error=>{job.letter=undefined; throw error;});
  }
  return request();
});
ipcMain.handle("autofill:letter-pdf", async (e,text:string)=>{
  if(!applyData.has(e.sender.id)||!e.senderFrame?.url.startsWith("https://")) throw Error("Open an application first.");
  return localRequest("cover-letter/pdf",{text});
});
// Autofill opens dropdown widgets (Greenhouse, Workday...) with a real click: they ignore script-made events.
// Apply windows only, and only inside the visible page.
ipcMain.handle("autofill:click", async (e, p: { x?: unknown; y?: unknown }) => {
  if (!applyData.has(e.sender.id)) return false;
  const x = Number(p?.x), y = Number(p?.y);
  const { width:w, height:h } = BrowserWindow.fromWebContents(e.sender)?.getContentBounds() ?? win?.getContentBounds() ?? { width:0, height:0 };
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > w || y > h) return false;
  const zoom = e.sender.getZoomFactor();
  for (const type of ["mouseDown", "mouseUp"] as const) e.sender.sendInputEvent({ type, x: Math.round(x * zoom), y: Math.round(y * zoom), button: "left", clickCount: 1 });
  await new Promise(r => setTimeout(r, 120));
  return true;
});

function createTray() {
  tray = new Tray(nativeImage.createFromBuffer(png(32)));
  tray.setToolTip("Job Monitor");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Job Monitor", click: show },
    { type: "separator" },
    { label: "Quit (stops scheduled searches)", click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on("click", show);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    server = await startServer({ dataDir: DATA_DIR, webDir: join(APP_ROOT, "web/dist"), port: Number(process.env.PORT ?? 3100), secrets, openApply,
      // Resume and settings (autofill details) encrypted for this Windows account.
      protect: safeStorage.isEncryptionAvailable() ? { encrypt: s => safeStorage.encryptString(s), decrypt: b => safeStorage.decryptString(b) } : null });
  } catch (e: any) {
    const { dialog } = await import("electron");
    dialog.showErrorBox("Job Monitor could not start", e?.code === "EADDRINUSE"
      ? "Port 3100 is already in use. Another copy of the Job Monitor server may be running (for example `npm start`). Close it and try again."
      : String(e?.stack ?? e));
    app.exit(1); return;
  }
  createTray();
  createWindow();
});
app.on("window-all-closed", () => { /* stay in the tray */ });
app.on("before-quit", async e => {
  if (!server) return;
  e.preventDefault(); quitting = true;
  const s = server; server = null;
  await s.close().catch(() => {});
  app.exit(0);
});
