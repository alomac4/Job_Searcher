// Turn a search prompt ("entry level software engineer, data analyst or product manager") into title matching rules.
// Deterministic, so the user can see exactly what will match (shown back as the "interpretation").
import { matchStart, parseStart, type StartIntent } from "./start-window.ts";
import type { Job, SearchSpec } from "./types.ts";

const LEVEL_WORDS: [RegExp, string[]][] = [
  [/\b(intern(ship)?s?|co-?op|summer)\b/i, ["intern"]],
  [/\b(entry[- ]?level|entry|junior|jr|new[- ]?grad(uate)?s?|graduate|early[- ]career|associate|recent grad(uate)?s?|no experience|beginner)\b/i, ["entry", "entry-by-description"]],
  [/\b(senior|sr|staff|principal|lead|experienced|mid[- ]?level)\b/i, ["mid-senior"]],
];
const FILLER = /\b(entry[- ]?level|entry|junior|jr|new[- ]?grad(uate)?s?|graduate|early[- ]career|recent grad(uate)?s?|no experience|beginner|senior|sr|staff|principal|experienced|mid[- ]?level|intern(ship)?s?|co-?op|summer|roles?|jobs?|positions?|openings?|opportunit(y|ies)|level|any|all|remote|hybrid|onsite|in|at|for|the|a|an|dfw|dallas|fort worth|texas|tx|us|usa|and|or|of|with|full[- ]?time|part[- ]?time|contract)\b/gi;
const SYNONYMS: Record<string, string[]> = {
  swe: ["software engineer"], sde: ["software engineer"], dev: ["developer"], developer: ["developer", "engineer"], engineer: ["engineer", "developer"],
  pm: ["product manager"], apm: ["associate product manager"], tpm: ["technical program manager"], ba: ["business analyst"],
  qa: ["qa", "quality", "test"], sre: ["site reliability", "sre"], ml: ["machine learning", "ml"], ai: ["ai", "artificial intelligence"],
  it: ["it", "information technology"], frontend: ["front end", "frontend"], backend: ["back end", "backend"], fullstack: ["full stack", "fullstack"],
  ui: ["ui", "user interface"], ux: ["ux", "user experience"], devops: ["devops", "dev ops"], cyber: ["cyber", "security"], cybersecurity: ["cyber", "security"],
};
// Broad words that select whole role families when nothing more specific is given ("entry level tech jobs").
const FAMILY_WORDS: [RegExp, Job["family"][]][] = [
  [/^(tech|technology|technical|computer|it)$/i, ["swe", "pm", "tech"]],
  [/^(software|coding|programming|engineering)$/i, ["swe"]],
  [/^(product|project|program)$/i, ["pm"]],
];

const norm = (s: string) => ` ${s.toLowerCase().replace(/front[- ]end/g, "frontend").replace(/back[- ]end/g, "backend").replace(/full[- ]stack/g, "fullstack").replace(/[^a-z0-9+#]+/g, " ").replace(/\s+/g, " ").trim()} `;
const stem = (w: string) => w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(ers|ors)$/, w.slice(-3, -1)).replace(/s$/, "") : w;

export interface Interpretation { start?:StartIntent; phrases: string[][][]; exact: string[]; exclude: string[][]; families: Job["family"][]; levels: string[] | null; summary: string }
export interface TitleExpansion { startPhrase?:string; same: string[]; adjacent: string[]; exclude: string[]; useAdjacent: boolean }

/** One title phrase -> groups of acceptable words (each group = a word and its synonyms); null when nothing is left. */
function phraseGroups(text: string): string[][] | null {
  const words = norm(text.replace(FILLER, " ")).trim().split(" ").filter(Boolean);
  if (!words.length) return null;
  return words.map(w => [...new Set([w, ...(SYNONYMS[w] ?? SYNONYMS[stem(w)] ?? [])].map(x => x.split(" ").map(stem).join(" ")))]);
}
const stemmed = (s: string) => norm(s).trim().split(" ").map(stem).join(" ");

const memo = new Map<string, Interpretation>();
/** The prompt's own wording, plus the title variants the wording agent generated for this search (if any). */
export function interpretPrompt(prompt: string, expansion?: TitleExpansion | null): Interpretation {
  const key = JSON.stringify([prompt, expansion?.startPhrase, expansion?.same, expansion?.useAdjacent && expansion.adjacent, expansion?.exclude]);
  const hit = memo.get(key); if (hit) return hit;
  const {roles,start}=parseStart(prompt,expansion?.startPhrase);
  const parts = roles.split(/\s*(?:,|;|\n|\/|\bor\b|\band\b|\+)\s*/i).map(s => s.trim()).filter(Boolean);
  const levels = new Set<string>(); let anyLevel = false;
  const phrases: string[][][] = [], families = new Set<Job["family"]>(), shown: string[] = [];
  for (const p of parts) {
    for (const [re, lv] of LEVEL_WORDS) if (re.test(p)) { anyLevel = true; lv.forEach(l => levels.add(l)); }
    const words = norm(p.replace(FILLER, " ")).trim().split(" ").filter(Boolean);
    if (!words.length) continue;
    const fam = words.length === 1 ? FAMILY_WORDS.find(([re]) => re.test(words[0]!))?.[1] : undefined;
    if (fam) { fam.forEach(f => families.add(f)); shown.push(`any ${words[0]} role`); continue; }
    // Each word becomes a group of acceptable alternatives (synonyms); a title must contain every group.
    phrases.push(phraseGroups(p)!);
    shown.push(words.join(" "));
  }
  // The agent's titles are real wordings: match them as exact phrases, without extra synonyms or reordering.
  const extra = [...(expansion?.same ?? []), ...(expansion?.useAdjacent ? expansion.adjacent : [])];
  const exact = [...new Set(extra.map(t => stemmed(t.replace(FILLER, " "))).filter(Boolean))];
  if (!phrases.length && !families.size) ["swe", "pm", "tech"].forEach(f => families.add(f as Job["family"]));
  const lv = anyLevel ? [...levels] : null;
  const it: Interpretation = { start, phrases, exact, families: [...families], levels: lv,
    // An exclusion applies when its words appear in order and close together ("field engineer" also skips "Field Application Engineer").
    exclude: (expansion?.exclude ?? []).map(x => stemmed(x).split(" ").filter(Boolean)).filter(w => w.length),
    summary: `Titles like: ${shown.length ? shown.join(" · ") : "any tech, product or project role"}${extra.length ? ` + ${extra.length} other wordings` : ""}${start ? ` · Employment start ${start.label}${start.strict ? " (strict)" : ""}` : ""}` };
  if (memo.size > 500) memo.clear();
  memo.set(key, it);
  return it;
}

/** All words appear in this order, each at most 2 words after the previous ("field engineer" ~ "Field Application Engineer"). */
function nearInOrder(tokens: string[], words: string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== words[0]) continue;
    let pos = i, ok = true;
    for (const w of words.slice(1)) {
      const next = tokens.slice(pos + 1, pos + 4).indexOf(w);
      if (next < 0) { ok = false; break; }
      pos += next + 1;
    }
    if (ok) return true;
  }
  return false;
}

export function titleMatches(title: string, it: Interpretation, family: Job["family"]): boolean {
  const padded = ` ${stemmed(title)} `;
  if (it.exclude.some(words => nearInOrder(padded.trim().split(" "), words))) return false;
  if (it.families.includes(family)) return true;
  if (it.exact.some(x => padded.includes(` ${x} `))) return true;
  return it.phrases.some(groups => groups.every(alts => alts.some(a => padded.includes(` ${a} `))));
}

/** Does a stored job satisfy a search (everything except the time window and repeat rules)? */
export function jobMatches(j: Job, s: SearchSpec): boolean {
  const it = interpretPrompt(s.prompt, s.expansion);
  if (!titleMatches(j.title, it, j.family)) return false;
  if (!s.levels.includes(j.level)) return false;
  const placeOk = (s.location.dfw && j.dfw && (!s.location.cities.length || s.location.cities.some(c => c.toLowerCase() === (j.city ?? "").toLowerCase())))
    || (s.location.remoteUS && j.remoteUS);
  if (!placeOk) return false;
  if (s.hideCitizenship && j.citizenOrClearance) return false;
  if (it.start && !matchStart(j.title,j.description,it.start)) return false;
  return true;
}
