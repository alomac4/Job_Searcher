// Location, role family and level classification (ported from research/dfw-employers/lib/classify.mjs, including
// the fixes made during the DFW research: grocery "Front End" roles, manager/leader seniority, non-tech engineering).
import scopeData from "../data/dfw-scope.json" with { type: "json" };

interface Place { name: string; county: string; ring: string }
const scope = scopeData as { places: Place[] };
/** Cities and towns of the 11-county DFW metro (US Census). */
export const places: Place[] = scope.places;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cityAlt = [...new Set(scope.places.map(p => p.name))].sort((a, b) => b.length - a.length).map(esc).join("|");
const cityToPlace = new Map(scope.places.map(p => [p.name.toLowerCase(), p]));
const ANCHOR = /\b(dallas|fort worth|ft\.? worth|dfw|plano|frisco|irving|richardson|mckinney|denton|las colinas|north texas)\b/i;
const CITY_TX = new RegExp(`\\b(${cityAlt})\\b[^;|/]{0,25}?\\b(tx|texas)\\b`, "i");
const TX_CITY = new RegExp(`\\b(?:tx|texas)\\b[ ,\\-–]{1,4}(${cityAlt})\\b`, "i");
const TX = /\b(tx|texas)\b/i;
const REMOTE = /\b(remote|anywhere|work from home|wfh|distributed|virtual)\b/i;
const US = /\b(us|usa|u\.s\.a?\.?|united states|america|north america|americas|nationwide)\b/i;
const NON_US = /\b(uk|united kingdom|canada|india|germany|france|spain|poland|brazil|mexico|emea|apac|europe|latam|philippines|australia|singapore|japan|ireland|netherlands|israel|argentina|colombia|romania|portugal|chile|peru|ecuador|uruguay|paraguay|costa rica|italy|sweden|switzerland|china|korea|vietnam|pakistan|egypt|nigeria|kenya|south africa|london|berlin|rome|paris|madrid|barcelona|amsterdam|dublin|toronto|vancouver|montreal|bangalore|bengaluru|hyderabad|pune|chennai|tokyo|sydney|melbourne|warsaw|krakow|lisbon|prague|bucharest|tel aviv|manila|sao paulo|bogota|buenos aires)\b/i;
/** Names a country or city outside the US (for job titles such as "Python Developer (Chile)" or "Backend Engineer, Berlin"). */
export const namesNonUS = (s: string) => NON_US.test(s) && !/\b(us|usa|united states)\b/i.test(s);
const AMBIGUOUS = /^(arlington|allen|garland|denton|richardson|irving|frisco|plano)$/i;

export function location(locs: (string | null | undefined)[]) {
  const all = locs.filter(Boolean).join(" ; ");
  let city: string | null = null;
  const m = all.match(CITY_TX) ?? all.match(TX_CITY) ?? all.match(ANCHOR);
  if (m?.[1]) {
    const key = m[1].toLowerCase().replace(/^ft\.? worth$/, "fort worth");
    city = cityToPlace.get(key)?.name ?? (key === "dfw" || key === "north texas" ? "DFW (unspecified)" : key === "las colinas" ? "Irving" : m[1]);
  }
  const place = city ? cityToPlace.get(city.toLowerCase()) : undefined;
  const dfw = !!city && (!AMBIGUOUS.test(city) || TX.test(all) || /dallas|dfw/i.test(all));
  const remoteUS = REMOTE.test(all) && (US.test(all) || TX.test(all) ||
    /\b(worldwide|global|anywhere|u\.s\.)\b/i.test(all) || /^remote\s*$/i.test(all.trim()));
  return { dfw, city: dfw ? city : null, county: dfw ? place?.county ?? null : null, remoteUS: remoteUS && !dfw, raw: all.slice(0, 300) };
}

const FAMILIES: [string, RegExp][] = [
  ["swe", /\b(software|swe|sde|developer|programmer|full[- ]?stack|(front|back)[- ]?end (developer|engineer|software|web)|mobile engineer|ios|android|web engineer|devops|site reliability|sre|platform engineer|cloud engineer|data engineer|machine learning engineer|ml engineer|ai engineer|application engineer|qa engineer|test engineer|automation engineer|sdet|embedded)\b/i],
  ["pm", /\b(product manager|product management|associate product|apm|product owner|program manager|technical program|tpm|project manager|project coordinator|scrum master|product analyst)\b/i],
  ["tech", /\b(data analyst|data scientist|analytics|business analyst|systems analyst|it support|help ?desk|service desk|desktop support|technical support|support engineer|solutions engineer|sales engineer|systems administrator|sysadmin|network|security analyst|cyber|soc analyst|database|bi developer|business intelligence|it analyst|information technology|technology analyst|implementation (consultant|specialist|engineer)|technical consultant|salesforce|erp|sap|servicenow|computer|(security|network|systems|cloud|infrastructure|solutions|support|data|it|technical|integration|reliability|production|release|firmware|hardware|electrical design|controls software|robotics|ai|ml) engineer(ing)?|technical analyst|software technical)\b/i],
];
const NON_TECH = /\b(job developer|p&c|protection (and|&) control|relay|youth|case manager|civil|structural|geotechnical|environmental|transportation|traffic|rail|water|wastewater|survey(or|ing)?|construction|superintendent|estimator|mechanical|hvac|plumbing|roofing|door|substation|packaging|manufacturing engineer|process engineer|chemical|petroleum|drilling|mining|field engineer|site engineer|facilities|maintenance technician|engineer technician|building|architectural|landscape|interior design|nurse|clinical|pharmac|physician|therapist)\b/i;
const ENTRY = /\b(junior|jr\.?|entry[- ]level|entry|associate|new grad(uate)?|graduate|early[- ]career|early talent|apprentice(ship)?|intern(ship)?|co-?op|campus|university|college|residency|rotational|trainee|fellowship|level (i|1)|engineer (i|1)|developer (i|1)|analyst (i|1))\b|\b(i|1)\s*$/i;
const INTERN = /\b(intern(ship)?|co-?op|summer)\b/i;
const SENIOR = /\b((engineering|software|development|data|it|technology|group) manager|leader|senior|sr\.?|staff|principal|lead|director|head of|vice president|vp|chief|architect|distinguished|ii|iii|iv|v|level (2|3|4|5|ii|iii|iv)|(engineer|developer|analyst|scientist) [2-9]|mid[- ]?level|medior|founding)\b|\bmanager\b(?!.*\b(associate|junior)\b)(?=.*\b(engineering|software|development)\b)|^\s*(manager|director)\b/i;
const NO_EXP = /\b(no (prior |previous )?(professional )?experience|recent (college )?grad(uate)?s?|new grad(uate)?s?)\b/i;
const CITIZEN = /\b(u\.?s\.? citizen(ship)?|citizenship (is )?required|security clearance|secret clearance|top secret|ts\/sci|itar|public trust|dod clearance|clearable)\b/i;
const NUM: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const YEARS_REQ = /\b(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:\+|plus)?\s*(?:-|–|to|or more)?\s*(?:\d{1,2})?\s*\+?\s*(?:or more\s*)?(?:\(\d+\)\s*)?years?\b/gi;
const TECH_CONTEXT = /\b(software|technology|digital|saas|agile|scrum|cloud|cyber|analytics|product roadmap|engineering teams?|devops|jira|sdlc|api|data (platform|engineering|science))\b/i;
const TECH_CONTEXT_CS = /\b(IT|SaaS|AI|ML)\b/;

export function minYearsRequired(d: string): number | null {
  const ctx = d.match(/[^.\n;•]{0,80}\byears?\b[^.\n;•]{0,60}experience[^.\n;•]{0,20}|experience[^.\n;•]{0,60}\byears?\b[^.\n;•]{0,20}/gi) ?? [];
  let min: number | null = null;
  for (const c of ctx.slice(0, 8)) for (const m of c.matchAll(YEARS_REQ)) {
    const w = m[1]!.toLowerCase(), n = NUM[w] ?? Number(w);
    if (Number.isFinite(n) && n <= 15) min = min == null ? n : Math.min(min, n);
  }
  for(const match of d.matchAll(/(?:опыт[а]?(?: работы)?\s*[:—-]?\s*(?:от\s+)?)(\d{1,2})(?:\s*[-–]\s*\d+)?\s*(?:лет|года?|г\.)/giu)){
    const n=Number(match[1]);
    min=min===null?n:Math.min(min,n);
  }
  return min;
}

export function stripHtml(s: string | null | undefined): string {
  const un = (x: string) => x.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  return un(un(String(s ?? "")).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

export function role(title: string, description = "") {
  const d = stripHtml(description);
  let family = NON_TECH.test(title) && !/\b(software|data(?!\s*cent(er|re))|it|cyber|cloud)\b/i.test(title) ? null : FAMILIES.find(([, re]) => re.test(title))?.[0] ?? null;
  if (family === "pm" && d.length > 200 && !TECH_CONTEXT.test(d) && !TECH_CONTEXT_CS.test(d)) family = null; // builder "Project Manager"
  const senior = SENIOR.test(title) || /старш(?:ий|ая)|ведущ(?:ий|ая)|главн(?:ый|ая)|руководитель/i.test(title);
  const entryTitle = !senior && (ENTRY.test(title) || /стаж[её]р|стажировк|младш(?:ий|ая)|начинающ|без опыта/i.test(title));
  const minYears = d ? minYearsRequired(d) : null;
  const entryYears = !senior && ((minYears != null && minYears <= 2) || (minYears == null && (NO_EXP.test(d) || /без опыта|опыт (?:работы )?не требуется|\bentry[- ]level (?:role|position|opportunity)\b/i.test(d))));
  const level = senior ? "mid-senior" : entryTitle ? (INTERN.test(title) || /стаж[её]р|стажировк/i.test(title) ? "intern" : "entry")
    : entryYears ? "entry-by-description" : minYears != null && minYears >= 3 ? "mid-senior" : "unspecified";
  return { family: family as "swe" | "pm" | "tech" | null, level, minYears, citizenOrClearance: CITIZEN.test(d) || CITIZEN.test(title) };
}
