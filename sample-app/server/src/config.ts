import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

/** True inside JobMonitor.exe (Node single executable application). */
export const IS_EXE = (() => { try { return createRequire(process.execPath)("node:sea").isSea() as boolean; } catch { return false; } })();

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
// The exe keeps its data next to itself; the source version keeps it in sample-app/.data.
const APP_DIR = IS_EXE ? dirname(process.execPath) : resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DATA_DIR = process.env.DATA_DIR ?? (IS_EXE ? `${APP_DIR}/JobMonitor-data` : `${APP_DIR}/.data`);
// Research output: --research <folder>, RESEARCH_DIR, or the nearest .local/dfw-research above the app.
function findResearch(): string {
  for (let d = APP_DIR; ; d = dirname(d)) {
    if (existsSync(`${d}/.local/dfw-research/employers.json`)) return `${d}/.local/dfw-research`;
    if (dirname(d) === d) return resolve(APP_DIR, "../.local/dfw-research");
  }
}
export const RESEARCH_DIR = arg("--research") ?? process.env.RESEARCH_DIR ?? findResearch();
export const WEB_DIST = `${APP_DIR}/web/dist`;
export const PORT = Number(process.env.PORT ?? 3100);
/** 127.0.0.1 by default. Set HOST=0.0.0.0 (or start with --lan) to let phones/laptops on your home network connect (token still required). */
export const HOST = process.env.HOST ?? (process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1");
