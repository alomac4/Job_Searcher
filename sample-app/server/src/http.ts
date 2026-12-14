// Polite HTTP: one honest User-Agent, a per-host request gap, robots.txt for crawled career sites, and a hard stop on
// 403/429. There is no proxy rotation, header spoofing or retry-through-blocks: a host that refuses us is left alone
// until `blockedUntil`, and the report says so.
import { gunzipSync } from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";

export const USER_AGENT = "job-monitor-sample/0.1 (personal job search)";
const DEFAULT_GAP_MS = 1500;
const WORKDAY_GAP_MS = 15000;        // Workday rate-limits across all of its customer sites, so one gate for all tenants
const WORKDAY_COOLDOWN_MS = 300000;

export class BlockedError extends Error {
  host: string; status: number;
  constructor(host: string, status: number) { super(`${host} answered HTTP ${status}`); this.host = host; this.status = status; }
}

export interface GetResult { status: number; text: string | null; url: string }

const nextAt = new Map<string, number>();
const gateChains = new Map<string, Promise<void>>();
let workdayCooldownUntil = 0;
const HOST_COOLDOWN_MS = 30 * 60000;
const refusedUntil = new Map<string, number>();

function gateKey(host: string) { return /\.myworkdayjobs\.com$/i.test(host) ? "workday" : host; }

/** Serialises requests per gate key so concurrent workers never exceed the gap. */
function gate(host: string, gapMs: number): Promise<void> {
  const key = gateKey(host);
  const gap = key === "workday" ? WORKDAY_GAP_MS : gapMs;
  const p = (gateChains.get(key) ?? Promise.resolve()).then(async () => {
    const wait = Math.max(nextAt.get(key) ?? 0, key === "workday" ? workdayCooldownUntil : 0) - Date.now();
    if (wait > 0) await sleep(wait);
    nextAt.set(key, Date.now() + gap);
  });
  gateChains.set(key, p.catch(() => {}));
  return p;
}

export function hostOf(u: string): string | null { try { return new URL(u).host.toLowerCase(); } catch { return null; } }

export async function get(url: string, opts: { accept?: string; gapMs?: number; max?: number; method?: string; body?: unknown } = {}): Promise<GetResult> {
  const host = hostOf(url);
  if (!host) return { status: 0, text: null, url };
  // A host that refused us refuses every source on it (many YC companies, one ycombinator.com): stop asking for a while.
  const until = refusedUntil.get(host) ?? 0;
  if (until > Date.now()) throw new BlockedError(host, 429);
  await gate(host, opts.gapMs ?? DEFAULT_GAP_MS);
  const headers: Record<string, string> = { "User-Agent": USER_AGENT, Accept: opts.accept ?? "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const r = await fetch(url, { method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"), headers, redirect: "follow",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : null, signal: AbortSignal.timeout(30000) });
    if (r.status === 403 || r.status === 429) {
      await r.body?.cancel().catch(() => {});
      if (gateKey(host) === "workday") workdayCooldownUntil = Date.now() + WORKDAY_COOLDOWN_MS;
      else refusedUntil.set(host, Date.now() + HOST_COOLDOWN_MS);
      throw new BlockedError(host, r.status);
    }
    if (!r.ok || !r.body) { await r.body?.cancel().catch(() => {}); return { status: r.status, text: null, url: r.url }; }
    const reader = r.body.getReader(); const chunks: Uint8Array[] = []; let size = 0; const max = opts.max ?? 30e6;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; chunks.push(value); if (size > max) { await reader.cancel(); break; } }
    let buf = Buffer.concat(chunks);
    if (buf[0] === 0x1f && buf[1] === 0x8b) { try { buf = gunzipSync(buf); } catch { /* not gzip after all */ } }
    return { status: r.status, text: buf.toString("utf8"), url: r.url };
  } catch (e) {
    if (e instanceof BlockedError) throw e;
    return { status: 0, text: null, url };
  }
}

export async function getJson<T = any>(url: string, opts: Parameters<typeof get>[1] = {}): Promise<T | null> {
  const r = await get(url, opts);
  if (!r.text) return null;
  try { return JSON.parse(r.text) as T; } catch { return null; }
}

// ---- robots.txt (RFC 9309 groups, longest match wins, * and $ wildcards, Crawl-delay)
export interface Robots { dis: string[]; allow: string[]; delaySec: number; sitemaps: string[] }
const robotsCache = new Map<string, Robots>();

export async function robots(host: string): Promise<Robots | null> {
  const hit = robotsCache.get(host); if (hit) return hit;
  const r = await get(`https://${host}/robots.txt`, { accept: "text/plain,*/*;q=0.5", max: 5e5 });
  if (r.status === 0) return null;
  const out: Robots = { dis: [], allow: [], delaySec: 0, sitemaps: [] };
  let applies = false, lastWasAgent = false;
  for (const raw of (r.status < 400 ? r.text ?? "" : "").split(/\r?\n/)) {
    const l = raw.replace(/#.*/, "").trim(); const i = l.indexOf(":"); if (!l || i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    if (k === "sitemap") { out.sitemaps.push(v); continue; }
    if (k === "user-agent") { const m = v === "*" || /job-monitor/i.test(v); applies = lastWasAgent ? applies || m : m; lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (!applies) continue;
    if (k === "disallow" && v) out.dis.push(v);
    else if (k === "allow" && v) out.allow.push(v);
    else if (k === "crawl-delay") out.delaySec = Math.max(out.delaySec, Math.min(10, Number(v) || 0));
  }
  robotsCache.set(host, out);
  return out;
}

export function allowed(rules: Robots, url: string): boolean {
  let path: string; try { const u = new URL(url); path = u.pathname + u.search; } catch { return false; }
  const match = (p: string) => { try { return new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$|\$$/, "$")).test(path); } catch { return false; } };
  const longest = (xs: string[]) => xs.filter(match).sort((a, b) => b.length - a.length)[0];
  const d = longest(rules.dis), a = longest(rules.allow);
  return !d || (!!a && a.length >= d.length);
}
