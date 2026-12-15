// Turn a search prompt ("entry level software engineer, data analyst or product manager") into title matching rules.
// Deterministic, so the user can see exactly what will match (shown back as the "interpretation").
import { placeMatches } from "./places.ts";
import { matchStart, parseStart, type StartIntent } from "./start-window.ts";
import type { Job, SearchSpec } from "./types.ts";

const FILLER = /\b(roles?|jobs?|positions?|openings?|opportunit(y|ies)|level|any|all|remote|hybrid|onsite|in|at|for|the|a|an|dfw|dallas|fort worth|texas|tx|us|usa|and|or|of|with|full[- ]?time|part[- ]?time|contract)\b/gi;
const ENTRY_LEVELS = ["entry", "entry-by-description"];
export const experienceExamples:Record<string,string[]> = {
  entry:["Associate","Junior","Jr","Entry level","New grad","Early career","Level I","Trainee"],
  "entry-by-description":["No experience","0–2 years"],
  intern:["Intern","Internship","Co-op"],
  "mid-senior":["Mid-level","Senior","Sr","Staff","Principal","Lead","Level II"]
};
const levelPatterns: [RegExp,string[]][] = [
  [/\b(?:intern(?:ship)?s?|co-?op|summer)\b|(?<!\p{L})(?:стаж[её]р(?:ка)?|стажировка)(?!\p{L})/giu,["intern"]],
  [/\b(?:early[- ]career|early talent|entry[- ]?level|(?<!data )entry|junior|jr\.?|new[- ]?grad(?:uate)?s?|recent grad(?:uate)?s?|graduate|no (?:prior )?experience|beginner|trainee|apprentice(?:ship)?|level (?:i|1)|[0-2]\s*(?:[-–]|to)\s*2\s*(?:years?|yrs?)(?: of experience)?|[0-2]\s*(?:years?|yrs?) (?:of )?experience)\b|(?<!\p{L})(?:без опыта(?: работы)?|младш(?:ий|ая)|начинающ(?:ий|ая)|джуниор)(?!\p{L})/giu,ENTRY_LEVELS],
  [/\b(?:senior|sr\.?|experienced|mid[- ]?level|level (?:ii|iii|iv|[2-5]))\b|(?<!\p{L})(?:старш(?:ий|ая)|ведущ(?:ий|ая)|сеньор)(?!\p{L})/giu,["mid-senior"]],
  [/\b(?:staff|principal|lead)\b(?=\s+(?:swe|sde|software|developer|engineer|analyst|data|designer|product|project|program|backend|frontend)\b)/gi,["mid-senior"]],
  [/(?<=\b(?:swe|sde|engineer|developer|analyst|scientist) )(?:i|1)\b/gi,ENTRY_LEVELS],
  [/(?<=\b(?:swe|sde|engineer|developer|analyst|scientist) )(?:ii|iii|iv|[2-5])\b/gi,["mid-senior"]]
];
// "Associate" is a rank in "associate SWE", but the occupation in "sales associate".
function splitExperience(value:string, paired=false) {
  const levels=new Set<string>(), signals:string[]=[];
  let title=value;
  const remove=(pattern:RegExp,group:string[])=>{
    title=title.replace(pattern,word=>{group.forEach(x=>levels.add(x));signals.push(word);return " ";});
  };
  for(const [re,group] of levelPatterns) remove(re,group);
  if(paired || /^\s*associate(?:[- ]level)?[\s-]+\p{L}/iu.test(title) ||
      /\b(?:swe|sde|engineer|developer|analyst|programmer|manager|scientist)\s+associate\b/i.test(title))
    remove(/\bassociate(?:[- ]level)?\b/gi,ENTRY_LEVELS);
  return {title:title.replace(/\s+/g," ").trim(),levels,signals};
}
const SYNONYMS: Record<string, string[]> = {
  swe: ["software engineer","software developer","software development engineer","sde"], sde: ["software engineer","software development engineer","swe"], dev: ["developer"], developer: ["developer", "engineer"], engineer: ["engineer", "developer"],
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

const norm = (s: string) => ` ${s.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/front[- ]end/g, "frontend").replace(/back[- ]end/g, "backend").replace(/full[- ]stack/g, "fullstack").replace(/[^\p{L}0-9+#]+/gu, " ").replace(/\s+/g, " ").trim()} `;
export function roleTerms(text:string) {
  return text.replace(/^(?:любые вакансии|любая вакансия|любая работа|все вакансии|все профессии|any role)$/iu,"")
    .replace(/(?<!\p{L})(?:вакансии|вакансия|ищу|работу|работа|удал[её]нно|удал[её]нка|гибрид|в офисе|на дому)(?!\p{L})/giu," ")
    .split(/\s*(?:,|;|\n|\/|\bor\b|\band\b|\sили\s|\sи\s)\s*/i).map(x=>x.trim()).filter(Boolean);
}
const stem = (w: string) => w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(ers|ors)$/, w.slice(-3, -1)).replace(/s$/, "") : w;

export interface Interpretation { variants:string[]; titles:string[]; signals:string[]; start?:StartIntent; phrases: string[][][]; exact: string[]; exclude: string[][]; families: Job["family"][]; levels: string[] | null; summary: string }
export interface TitleExpansion { startPhrase?:string; same: string[]; adjacent: string[]; exclude: string[]; useAdjacent: boolean }

/** One title phrase -> groups of acceptable words (each group = a word and its synonyms); null when nothing is left. */
function phraseGroups(text: string): string[][] | null {
  const words = norm(text.replace(FILLER, " ")).trim().split(" ").filter(Boolean);
  if (!words.length) return null;
  return words.map(w => [...new Set([w, ...(SYNONYMS[w] ?? SYNONYMS[stem(w)] ?? [])].map(x => x.split(" ").map(stem).join(" ")))]);
}
const stemmed = (s: string) => norm(s).trim().split(" ").map(stem).join(" ");

export function titleKeyword(title:string) {
  if (/^(?:associate|associate[- ]level|i|ii|iii|lead|staff|principal)$/i.test(title.trim())) return "";
  return splitExperience(title).title.replace(FILLER," ").replace(/\s+/g," ").trim();
}

export function roleVariants(terms:string[], titles:string[]) {
  const softwareOnly=titles.length>0 && titles.every(t=>/^(?:swe|sde|software (?:engineers?|developers?))$/i.test(t));
  const software=/\b(?:software|developer|programmer|programming|swe|sde|full stack|backend|frontend|devops|sre|application development|applications? engineer)\b|программист|разработчик/i;
  return [...new Set(terms.map(titleKeyword).filter(t=>t && (!softwareOnly || software.test(t))))];
}

const memo = new Map<string, Interpretation>();
/** The prompt's own wording, plus the title variants the wording agent generated for this search (if any). */
export function interpretPrompt(prompt: string, expansion?: TitleExpansion | null): Interpretation {
  const key = JSON.stringify([prompt, expansion?.startPhrase, expansion?.same, expansion?.useAdjacent && expansion.adjacent, expansion?.exclude]);
  const hit = memo.get(key); if (hit) return hit;
  const {roles,start}=parseStart(prompt,expansion?.startPhrase);
  const parts = roleTerms(roles);
  const levels = new Set<string>(), signals:string[] = [];
  const phrases: string[][][] = [], families = new Set<Job["family"]>(), shown: string[] = [];
  for (const part of parts) {
    const {title:p,levels:group,signals:matches}=splitExperience(part,parts.length>1 && /^associate(?:[- ]level)?$/i.test(part));
    group.forEach(x=>levels.add(x)); signals.push(...matches);
    const words = norm(p.replace(FILLER, " ")).trim().split(" ").filter(Boolean);
    if (!words.length) continue;
    const fam = words.length === 1 ? FAMILY_WORDS.find(([re]) => re.test(words[0]!))?.[1] : undefined;
    if (fam) { fam.forEach(f => families.add(f)); shown.push(`any ${words[0]} role`); continue; }
    // Each word becomes a group of acceptable alternatives (synonyms); a title must contain every group.
    phrases.push(phraseGroups(p)!);
    shown.push(words.join(" "));
  }
  // The agent's titles are real wordings: match them as exact phrases, without extra synonyms or reordering.
  const variants = roleVariants(expansion?.same??[],shown);
  // Explicitly enabled related occupations can be outside the requested profession.
  if (expansion?.useAdjacent) variants.push(...roleVariants(expansion.adjacent,[]));
  const exact = [...new Set(variants.map(stemmed))];
  if (!phrases.length && !families.size) ["swe", "pm", "tech", "other"].forEach(f => families.add(f as Job["family"]));
  const lv = levels.size ? [...levels] : null;
  const it: Interpretation = { variants, titles:shown, signals:[...new Set(signals)], start, phrases, exact, families: [...families], levels: lv,
    // An exclusion applies when its words appear in order and close together ("field engineer" also skips "Field Application Engineer").
    exclude: (expansion?.exclude ?? []).filter(x=>!signals.some(v=>v.toLowerCase()===x.trim().toLowerCase())).map(x => stemmed(x).split(" ").filter(Boolean)).filter(w => w.length),
    summary: `Titles like: ${shown.length ? shown.join(" · ") : "any role"}${exact.length ? ` + ${exact.length} other wordings` : ""}${start ? ` · Employment start ${start.label}${start.strict ? " (strict)" : ""}` : ""}` };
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

export function effectiveLevels(s:Pick<SearchSpec,"levels"|"manualLevels">, it:Interpretation) {
  // Older searches that still have every level checked never applied a rank filter.
  return it.levels && (s.manualLevels===false || (s.manualLevels==null && s.levels.length===5)) ? it.levels : s.levels;
}

/** Does a stored job satisfy a search (everything except the time window and repeat rules)? */
export function jobMatches(j: Job, s: SearchSpec): boolean {
  const it = interpretPrompt(s.prompt, s.expansion);
  const ru = j.sourceKey?.split(":")[0];
  if (ru === "hh" || ru === "trudvsem") {
    if (s.market !== ru && s.market !== "both") return false;
  } else if (s.market && s.market !== "boards") return false;
  if (!titleMatches(j.title, it, j.family)) return false;
  const levels=effectiveLevels(s,it);
  if (!levels.includes(j.level)) {
    if(j.level!=="unspecified" || !s.experienceTerms?.some(term=>{
      const phrase=norm(term).trim();
      return !!phrase && norm(j.title).includes(" "+phrase+" ");
    })) return false;
  }
  if (!levels.includes("mid-senior") && j.minYears != null && j.minYears > 2 && j.level==="entry") return false;
  if (!placeMatches(j,s.location)) return false;
  if (s.hideCitizenship && j.citizenOrClearance) return false;
  if (it.start && !matchStart(j.title,j.description,it.start)) return false;
  return true;
}
