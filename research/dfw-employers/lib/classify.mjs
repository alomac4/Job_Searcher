// Shared location + role + level classification for job postings.
import { readFileSync } from "node:fs";
const scope = JSON.parse(readFileSync(new URL("../../../.local/dfw-research/scope.json", import.meta.url), "utf8"));
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cityNames = [...new Set(scope.places.map(p => p.name))].sort((a, b) => b.length - a.length);
const cityAlt = cityNames.map(esc).join("|");
const cityToPlace = new Map(scope.places.map(p => [p.name.toLowerCase(), p]));
// Unambiguous metro anchors that count without a state marker.
const ANCHOR = /\b(dallas|fort worth|ft\.? worth|dfw|plano|frisco|irving|richardson|mckinney|denton|las colinas|north texas)\b/i;
const CITY_TX = new RegExp(`\\b(${cityAlt})\\b[^;|/]{0,25}?\\b(tx|texas)\\b`, "i");   // "Southlake, TX"
const TX_CITY = new RegExp(`\\b(?:tx|texas)\\b[ ,\\-–]{1,4}(${cityAlt})\\b`, "i");      // "US, TX, Southlake"
const TX = /\b(tx|texas)\b/i;
const REMOTE = /\b(remote|anywhere|work from home|wfh|distributed|virtual)\b/i;
const US = /\b(us|usa|u\.s\.a?\.?|united states|america|north america|americas|nationwide)\b/i;
const NON_US = /\b(uk|united kingdom|canada|india|germany|france|spain|poland|brazil|mexico|emea|apac|europe|latam|philippines|australia|singapore|japan|ireland|netherlands|israel|argentina|colombia|romania|portugal)\b/i;
// Names shared with places in other states (Arlington VA, Plano IL, Frisco CO...) need a TX/Dallas marker.
const AMBIGUOUS = /^(arlington|allen|garland|denton|richardson|irving|frisco|plano)$/i;

export function location(locs) {
  const all = locs.filter(Boolean).join(" ; ");
  let city = null;
  const m = all.match(CITY_TX) ?? all.match(TX_CITY) ?? all.match(ANCHOR);
  if (m) {
    const key = m[1].toLowerCase().replace(/^ft\.? worth$/, "fort worth");
    city = cityToPlace.get(key)?.name ?? (key === "dfw" || key === "north texas" ? "DFW (unspecified)" : key === "las colinas" ? "Irving" : m[1]);
  }
  const place = city ? cityToPlace.get(city.toLowerCase()) : null;
  const dfw = !!city && (!AMBIGUOUS.test(city) || TX.test(all) || /dallas|dfw/i.test(all));
  const remote = REMOTE.test(all);
  const remoteUS = remote && (US.test(all) || TX.test(all) || !NON_US.test(all));
  return { dfw, city: dfw ? city : null, county: dfw ? place?.county ?? null : null, ring: dfw ? place?.ring ?? "core" : null,
           remoteUS, remoteUnspecified: remoteUS && !US.test(all) && !TX.test(all), raw: all.slice(0, 300) };
}

const FAMILIES = [
  ["swe", /\b(software|swe|sde|developer|programmer|full[- ]?stack|(front|back)[- ]?end (developer|engineer|software|web)|mobile engineer|ios|android|web engineer|devops|site reliability|sre|platform engineer|cloud engineer|data engineer|machine learning engineer|ml engineer|ai engineer|application engineer|qa engineer|test engineer|automation engineer|sdet|embedded)\b/i],
  ["pm", /\b(product manager|product management|associate product|apm|product owner|program manager|technical program|tpm|project manager|project coordinator|scrum master|product analyst)\b/i],
  ["tech", /\b(data analyst|data scientist|analytics|business analyst|systems analyst|it support|help ?desk|service desk|desktop support|technical support|support engineer|solutions engineer|sales engineer|systems administrator|sysadmin|network|security analyst|cyber|soc analyst|database|bi developer|business intelligence|it analyst|information technology|technology analyst|implementation (consultant|specialist|engineer)|technical consultant|salesforce|erp|sap|servicenow|computer|(security|network|systems|cloud|infrastructure|solutions|support|data|it|technical|integration|reliability|production|release|firmware|hardware|electrical design|controls software|robotics|ai|ml) engineer(ing)?|technical analyst|software technical)\b/i],
];
// Engineering / project roles outside tech: civil, construction, trades, manufacturing, etc.
const NON_TECH = /\b(job developer|p&c|protection (and|&) control|relay|youth|case manager|civil|structural|geotechnical|environmental|transportation|traffic|rail|water|wastewater|survey(or|ing)?|construction|superintendent|estimator|mechanical|hvac|plumbing|roofing|door|substation|packaging|manufacturing engineer|process engineer|chemical|petroleum|drilling|mining|field engineer|site engineer|facilities|maintenance technician|engineer technician|building|architectural|landscape|interior design|nurse|clinical|pharmac|physician|therapist)\b/i;
const ENTRY = /\b(junior|jr\.?|entry[- ]level|entry|associate|new grad(uate)?|graduate|early[- ]career|early talent|apprentice(ship)?|intern(ship)?|co-?op|campus|university|college|residency|rotational|trainee|fellowship|level (i|1)|engineer (i|1)|developer (i|1)|analyst (i|1))\b|\b(i|1)\s*$/i;
const INTERN = /\b(intern(ship)?|co-?op|summer)\b/i;
const SENIOR = /\b((engineering|software|development|data|it|technology|group) manager|leader|senior|sr\.?|staff|principal|lead|director|head of|vice president|vp|chief|architect|distinguished|ii|iii|iv|level (2|3|4|ii|iii|iv)|(engineer|developer|analyst) (2|3|4))\b|\bmanager\b(?!.*\b(associate|junior)\b)(?=.*\b(engineering|software|development)\b)/i;
const YEARS_ENTRY = /\b(0|zero|1|one)\s*(\+|-|–|to|or more)?\s*(2|two)?\s*(\+)?\s*years?\b/i;
const NO_EXP = /\b(no (prior |previous )?(professional )?experience|recent (college )?grad(uate)?s?|new grad(uate)?s?)\b/i;
const YEARS_SENIOR = /\b([3-9]|1\d|three|four|five|six|seven|eight|ten)\s*\+?\s*(or more )?years?\b/i;
const CITIZEN = /\b(u\.?s\.? citizen(ship)?|citizenship (is )?required|security clearance|secret clearance|top secret|ts\/sci|itar|public trust|dod clearance|clearable)\b/i;

const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const YEARS_REQ = /\b(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:\+|plus)?\s*(?:-|–|to|or more)?\s*(?:\d{1,2})?\s*\+?\s*(?:or more\s*)?(?:\(\d+\)\s*)?years?\b/gi;
// Lowest "N years ... experience" requirement in the description (null when none is stated).
export function minYearsRequired(d) {
  const ctx = d.match(/[^.\n;•]{0,80}\byears?\b[^.\n;•]{0,60}experience[^.\n;•]{0,20}|experience[^.\n;•]{0,60}\byears?\b[^.\n;•]{0,20}/gi) ?? [];
  let min = null;
  for (const c of ctx.slice(0, 8)) for (const m of c.matchAll(YEARS_REQ)) {
    const n = NUM[m[1].toLowerCase()] ?? Number(m[1]);
    if (Number.isFinite(n) && n <= 15) min = min == null ? n : Math.min(min, n);
  }
  return min;
}
const TECH_CONTEXT = /\b(software|technology|digital|saas|agile|scrum|cloud|cyber|analytics|product roadmap|engineering teams?|devops|jira|sdlc|api|data (platform|engineering|science))\b/i;
const TECH_CONTEXT_CS = /\b(IT|SaaS|AI|ML)\b/; // case-sensitive: "IT" the department, not "it"

export function role(title, description = "") {
  const d = description.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
  let family = NON_TECH.test(title) && !/\b(software|data(?!\s*cent(er|re))|it|cyber|cloud)\b/i.test(title) ? null : FAMILIES.find(([, re]) => re.test(title))?.[0] ?? null;
  // "Project Manager" at a builder is not a tech PM: require tech context when a description is available.
  if (family === "pm" && d.length > 200 && !TECH_CONTEXT.test(d) && !TECH_CONTEXT_CS.test(d)) family = null;
  const senior = SENIOR.test(title);
  const entryTitle = !senior && ENTRY.test(title);
  const minYears = d ? minYearsRequired(d) : null;
  // Entry level = an entry/junior/intern title, or no seniority in the title and <= 2 years of experience required.
  const entryYears = !senior && ((minYears != null && minYears <= 2) || (minYears == null && NO_EXP.test(d)));
  const level = senior ? "mid-senior" : entryTitle ? (INTERN.test(title) ? "intern" : "entry")
    : entryYears ? "entry-by-description" : minYears != null && minYears >= 3 ? "mid-senior" : "unspecified";
  return { family, level, minYears, citizenOrClearance: CITIZEN.test(d) || CITIZEN.test(title) };
}
