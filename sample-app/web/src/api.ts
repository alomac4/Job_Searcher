import { ru, t } from "./language.tsx";
// Talks to the job-search server (inside the desktop app, or on the user's PC for phones).
// The token arrives in the address (#token=...) and is kept in this device's storage.
const KEY = "job-monitor-token";
const fromHash = new URLSearchParams(location.hash.slice(1)).get("token");
if (fromHash) { localStorage.setItem(KEY, fromHash); history.replaceState(null, "", location.pathname); }

export const token = () => localStorage.getItem(KEY);
export const setToken = (t: string) => localStorage.setItem(KEY, t.trim());
export const forgetToken = () => localStorage.removeItem(KEY);
export class AuthError extends Error {}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token() ?? ""}`, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : null,
  });
  if (r.status === 401) throw new AuthError("token required");
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}

export async function fileToBase64(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer()); let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Server-sent events over fetch, so the token stays in a header. Reconnects after errors. */
export function subscribe(onEvent: (e: any) => void): () => void {
  let stop = false, ctrl: AbortController | null = null;
  // Mobile browsers can keep a dead stream open after backgrounding.
  const resume = () => {
    if (!document.hidden && !stop) {
      onEvent({ type: "sync" });
      ctrl?.abort();
    }
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  (async () => {
    while (!stop) {
      try {
        ctrl = new AbortController();
        const r = await fetch("/api/events", { headers: { Authorization: `Bearer ${token() ?? ""}` }, signal: ctrl.signal });
        if (!r.ok || !r.body) throw new Error();
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = "";
        for (;;) {
          const { value, done } = await reader.read(); if (done) break;
          buf += value; let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const line = buf.slice(0, i).split("\n").find(l => l.startsWith("data: ")); buf = buf.slice(i + 2);
            if (line) try { onEvent(JSON.parse(line.slice(6))); } catch { /* ignore */ }
          }
        }
      } catch { /* reconnect */ }
      if (!stop && !ctrl?.signal.aborted) {
        onEvent({ type: "disconnected" });
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  })();
  return () => {
    stop = true;
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
    ctrl?.abort();
  };
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const ms = now - Date.parse(iso); if (Number.isNaN(ms)) return "—";
  const m = Math.round(ms / 60000);
  if (m < 1) return t("just now","только что");
  if (m < 60) return ru?`${m} мин назад`:`${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return ru?`${h} ч назад`:`${h} h ${m % 60} min ago`;
  const d = Math.floor(h / 24);
  return ru?`${d} дн. назад`:`${d} day${d > 1 ? "s" : ""} ago`;
}
export function inTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const m = Math.round((Date.parse(iso) - now) / 60000);
  if (m <= 0) return t("now","сейчас");
  if (m < 60) return ru?`через ${m} мин`:`in ${m} min`;
  return new Date(iso).toLocaleString(ru?"ru-RU":[], { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** Honest posting-time label: exact timestamps get a live "x min ago"; anything else says what is actually known. */
export function postedLabel(j: { postedAt: string | null; postedPrecision: string; postedText: string | null; firstSeenAt: string }, now: number): string {
  if(ru) return j.postedPrecision==="exact" ? "Опубликовано "+ago(j.postedAt,now) :
    (j.postedAt?"Дата публикации · "+j.postedAt.slice(0,10):"Дата не указана")+" · найдено "+ago(j.firstSeenAt,now);
  if (j.postedPrecision === "exact") return `Posted ${ago(j.postedAt, now)}`;
  if (j.postedText) return `${j.postedText} · found ${ago(j.firstSeenAt, now)}`;
  if (j.postedPrecision === "date" && j.postedAt) return `Posted ${new Date(j.postedAt.slice(0, 10) + "T12:00:00").toLocaleDateString()} · found ${ago(j.firstSeenAt, now)}`;
  return `Posting time not published · found ${ago(j.firstSeenAt, now)}`;
}

export const FREQUENCIES: [number, string][] = [[15, "Every 15 minutes"], [30, "Every 30 minutes"], [60, "Every hour"], [180, "Every 3 hours"], [360, "Every 6 hours"], [720, "Every 12 hours"], [1440, "Once a day"], [10080, "Once a week"]];
export const PERIODS: [number, string][] = [[1, "Last hour"], [3, "Last 3 hours"], [6, "Last 6 hours"], [12, "Last 12 hours"], [24, "Last 24 hours"], [72, "Last 3 days"], [168, "Last 7 days"], [336, "Last 14 days"], [720, "Last 30 days"]];
export const LEVELS: [string, string][] = [["intern", "Internship"], ["entry", "Entry level"], ["entry-by-description", "≤ 2 years asked"], ["unspecified", "Level not stated"], ["mid-senior", "Mid / senior"]];
export const label = (list: [number | string, string][], v: number | string) => list.find(([k]) => k === v)?.[1] ?? String(v);
