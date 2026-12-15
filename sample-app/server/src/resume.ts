// Resume import: extract text from PDF/DOCX, then split it into an editable profile
// (contact details, summary, skills, experience, education, certifications). Heuristic and local-only;
// the user reviews and corrects the result before it is used.
import { unzipSync, strFromU8 } from "fflate";
import { extractKeywords } from "./keywords.ts";
import type { ResumeProfile, ExperienceEntry, EducationEntry } from "./types.ts";

// ---------------------------------------------------------------- text extraction
export async function extractText(fileName: string, data: Buffer): Promise<string> {
  const isPdf = data.subarray(0, 5).toString() === "%PDF-" || /\.pdf$/i.test(fileName);
  const isZip = data[0] === 0x50 && data[1] === 0x4b;
  if (isPdf) return pdfText(data);
  if (isZip || /\.docx$/i.test(fileName)) return docxText(data);
  throw new Error("Unsupported file: choose a PDF or Word (.docx) resume.");
}

async function pdfText(data: Buffer): Promise<string> {
  // The desktop build ships pdf.js next to the app (PDFJS_PATH); the source version resolves the package.
  const pdfjs: any = process.env.PDFJS_PATH ? await import(/* @vite-ignore */ process.env.PDFJS_PATH) : await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let p = 1; p <= Math.min(doc.numPages, 10); p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    // Rebuild lines from text positions: same baseline = same line; a large gap = column/tab.
    const rows = new Map<number, { x: number; s: string; w: number }[]>();
    for (const it of items as any[]) {
      if (!it.str?.trim() && !it.hasEOL) continue;
      const y = Math.round(it.transform[5]);
      const key = [...rows.keys()].find(k => Math.abs(k - y) <= 2) ?? y;
      (rows.get(key) ?? rows.set(key, []).get(key)!).push({ x: it.transform[4], s: it.str, w: it.width ?? 0 });
    }
    const lines = [...rows].sort((a, b) => b[0] - a[0]).map(([, parts]) => {
      parts.sort((a, b) => a.x - b.x);
      let out = "", end = -Infinity;
      for (const q of parts) { if (out && q.x - end > 18) out += "\t"; else if (out && q.x - end > 1.5 && !out.endsWith(" ")) out += " "; out += q.s; end = q.x + q.w; }
      return out.trim();
    });
    pages.push(lines.join("\n"));
  }
  await task.destroy();
  const text = pages.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 40) throw new Error("This PDF has no readable text (it may be a scanned image). Export it from Word/Google Docs as PDF, or use the .docx.");
  return text;
}

function docxText(data: Buffer): string {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(new Uint8Array(data), { filter: f => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f.name) }); }
  catch { throw new Error("Could not open this Word file. Save it as .docx and try again."); }
  const xml = files["word/document.xml"]; if (!xml) throw new Error("This is not a Word .docx file.");
  const toText = (x: string) => x
    .replace(/<w:tab\/>/g, "\t").replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n").replace(/<w:p[ >][^]*?(?=<w:r[ >]|<\/w:p>)/g, m => /<w:numPr>/.test(m) ? "• " : "")
    .replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const header = Object.keys(files).filter(k => /header/.test(k)).map(k => toText(strFromU8(files[k]!))).join("\n");
  return (header + "\n" + toText(strFromU8(xml))).replace(/[  ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------- parsing
const HEADINGS: [keyof Sections, RegExp][] = [
  ["summary",/^(о себе|профиль|цель)$/i], ["experience",/^(опыт работы|опыт|трудовая деятельность)$/i],
  ["education",/^образование$/i], ["skills",/^(ключевые |профессиональные |технические )?навыки$/i],
  ["projects",/^(личные |учебные )?проекты$/i], ["certifications",/^(сертификаты|курсы)$/i],
  ["other",/^(языки|знание языков|достижения|дополнительная информация)$/i],
  ["summary", /^(professional |career )?(summary|profile|objective|about( me)?)$/i],
  ["experience", /^(professional |work |relevant |employment )?(experience|history|employment)( history)?$/i],
  ["education", /^(education|academic background|education (and|&) training)$/i],
  ["skills", /^((technical|core|key) )?(skills|competencies|technologies|tech stack|skills (and|&) (tools|technologies|interests))$/i],
  ["projects", /^((personal|academic|selected|technical) )?projects$/i],
  ["certifications", /^(certifications?|licenses?( (and|&) certifications?)?|certificates?)$/i],
  ["other", /^(awards|honors|activities|leadership|volunteer( experience)?|publications|interests|languages|references)$/i],
];
interface Sections { header: string[]; summary: string[]; experience: string[]; education: string[]; skills: string[]; projects: string[]; certifications: string[]; other: string[] }

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DATE = `(?:${MONTH}\\s+\\d{4}|\\d{1,2}/\\d{4}|\\d{4})`;
const RANGE = new RegExp(`(${DATE})\\s*(?:-|–|—|to)\\s*(${DATE}|present|current|now)`, "i");
const SINGLE = new RegExp(`\\b(?:(?:expected|graduat(?:ed|ion))\\s*:?\\s*)?(${MONTH}\\s+\\d{4}|\\d{4})\\b`, "i");
const BULLET = /^\s*(?:[•●▪◦‣\-*–·]|\d+\.)\s*/;
const DEGREE = /\b(b\.?s\.?|b\.?a\.?|m\.?s\.?|m\.?b\.?a\.?|ph\.?d\.?|bachelor'?s?|master'?s?|associate'?s?|doctor(ate)?|diploma|certificate|b\.?sc|m\.?sc|b\.?eng|m\.?eng)\b/i;
const SCHOOL = /\b(university|college|institute|school|academy|polytechnic)\b|\bUT\b|\bUNT\b|\bTCU\b|\bSMU\b|\bUTA\b/i;

const clean = (s: string) => s.replace(BULLET, "").replace(/\s+/g, " ").trim();

function sections(text: string): Sections {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+$/, "")).filter(l => l.trim());
  const sec: Sections = { header: [], summary: [], experience: [], education: [], skills: [], projects: [], certifications: [], other: [] };
  let cur: keyof Sections = "header";
  for (const l of lines) {
    const t = l.trim().replace(/[:\s]+$/, "");
    const h = t.length <= 40 ? HEADINGS.find(([, re]) => re.test(t))?.[0] : undefined;
    if (h) { cur = h; continue; }
    sec[cur].push(l);
  }

  return sec;
}

function projectRows(lines: string[]): ResumeProfile["projects"] {
  const rows: ResumeProfile["projects"] = [];
  for (const raw of lines) {
    const line = clean(raw);
    if (!line) continue;
    const previous = rows.at(-1);
    if (previous && /^\s*(?:[•●▪◦‣·]|[-*–]\s)/.test(raw)) {
      previous.description = [previous.description, line].filter(Boolean).join("\n");
      continue;
    }
    const parts = line.match(/^(.+?)(?:\s+[|–—-]\s+|:\s+)(.+)$/);
    rows.push({ name: parts?.[1] ?? line, description: parts?.[2] ?? "" });
  }
  return rows;
}

// Recover bullet boundaries only if the user hasn't edited the old flat list.
export function normalizeProjects(values: unknown, original: string): ResumeProfile["projects"] {
  if (!Array.isArray(values)) return [];
  if (values.length && values.every(v => typeof v === "string")) {
    const lines = sections(original).projects;
    const flat = lines.map(clean).filter(Boolean);
    if (flat.length === values.length && flat.every((v,i) => v === values[i])) return projectRows(lines);
  }
  return values.flatMap(v => {
    if (typeof v === "string") return projectRows([v]);
    const name = typeof v?.name === "string" ? v.name.trim() : "";
    const description = typeof v?.description === "string" ? v.description.trim() : "";
    return name || description ? [{name, description}] : [];
  });
}

export function parseResume(text: string): ResumeProfile {
  const sec = sections(text);
  const all = text;
  const email = all.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? "";
  const phone = all.match(/(?:\+7|(?<!\d)8)[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\d)/)?.[0] ?? all.match(/(?:\+1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/)?.[0] ?? "";
  const links = [...new Set([...all.matchAll(/\b(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/[\w-]+|github\.com\/[\w-]+|[\w-]+\.(?:dev|io|me)(?:\/[\w-]*)?)\/?/gi)].map(m => m[0]))].slice(0, 5);
  const head = sec.header.slice(0, 8);
  const location = head.join(" | ").match(/(?:город(?: проживания)?|местоположение)\s*:\s*([А-ЯЁа-яё .,-]+)/i)?.[1]?.trim() ?? head.join(" | ").match(/\b([A-Z][a-zA-Z.]+(?:\s[A-Z][a-zA-Z.]+)*,\s*(?:[A-Z]{2}|Texas|TX))\b/)?.[1] ?? "";
  const name = head.map(clean).find(l => /^[A-Z][a-zA-Z'’.-]+(\s+[A-Z][a-zA-Z'’.-]+){1,3}$/.test(l) && !/@|\d/.test(l)) ?? clean(head[0] ?? "").split(/\s*[|•,]\s*/)[0] ?? "";
  const headline = head.map(clean).find(l => l !== name && !/@|\d{3}|linkedin|github/i.test(l) && l.length < 80 && !l.includes(location || "\u0000")) ?? "";

  const listed = sec.skills.flatMap(l => l.replace(/^[^:]{2,30}:\s*/, "").split(/\s*[,;|•·]\s*|\t/)).map(clean).filter(s => s && s.length <= 40);
  const skills = [...new Set([...listed, ...extractKeywords(all).filter(k => !listed.some(s => s.toLowerCase() === k.toLowerCase()))])];

  return {
    name, headline, email, phone, location, links,
    summary: sec.summary.map(clean).join(" "),
    skills,
    experience: parseExperience(sec.experience),
    education: parseEducation(sec.education),
    projects: projectRows(sec.projects),
    certifications: sec.certifications.map(clean).filter(Boolean),
    other: sec.other.map(clean).filter(Boolean),
  };
}

function splitDates(line: string) {
  const m = line.match(RANGE);
  if (!m) return null;
  return { start: m[1]!, end: m[2]!.replace(/^(current|now)$/i, "Present").replace(/^present$/i, "Present"), rest: clean(line.replace(m[0], " ").replace(/[|,–—-]\s*$/, "")) };
}

function parseExperience(lines: string[]): ExperienceEntry[] {
  const out: ExperienceEntry[] = [];
  let e: ExperienceEntry | null = null, pending: string[] = [];
  const header = (parts: string[]) => {
    const segs = parts.flatMap(p => p.split(/\s*(?:\t| \| | — | – | - (?=[A-Z])| at |,\s(?=[A-Z][a-z]+,?\s[A-Z]{2}\b))\s*/)).map(clean).filter(Boolean);
    const loc = segs.find(s => /^[A-Z][a-zA-Z.\s]+,\s*[A-Z]{2}$|^remote$/i.test(s)) ?? "";
    const rest = segs.filter(s => s !== loc);
    return { title: rest[0] ?? "", company: rest[1] ?? "", location: loc };
  };
  for (const raw of lines) {
    const isBullet = BULLET.test(raw) && !/^\s*-?\d{4}/.test(raw);
    const d = !isBullet ? splitDates(raw) : null;
    if (d) {
      if (e) out.push(e);
      // Title/company are on the dated line itself and/or the line(s) just before it.
      const before = pending.filter(p => !BULLET.test(p)).slice(-2);
      const h = header([...before, d.rest].filter(Boolean));
      e = { title: h.title, company: h.company, location: h.location, start: d.start, end: d.end, bullets: [] };
      pending = [];
      continue;
    }
    if (!e) { pending.push(raw); continue; }
    if (isBullet) { e.bullets.push(clean(raw)); pending = []; }
    else if (!e.company && e.bullets.length === 0) { const h = header([raw]); e.company ||= h.title; e.location ||= h.location; }
    else if (/^[A-Z]/.test(raw.trim()) && raw.trim().length < 70 && !/[.;]$/.test(raw.trim())) pending.push(raw); // possible next entry header
    else if (e.bullets.length) e.bullets[e.bullets.length - 1] += " " + clean(raw);
    else e.bullets.push(clean(raw));
    // Lines that piled up as "possible header" but no date followed: they were bullets after all.
    if (pending.length > 2 && e) { e.bullets.push(...pending.splice(0, pending.length - 2).map(clean)); }
  }
  if (e) { e.bullets.push(...pending.map(clean)); out.push(e); }
  return out;
}

function parseEducation(lines: string[]): EducationEntry[] {
  const out: EducationEntry[] = [];
  let e: EducationEntry | null = null;
  for (const raw of lines) {
    const l = clean(raw);
    const isSchool = SCHOOL.test(l), isDegree = DEGREE.test(l);
    if (isSchool && (!e || e.school)) { if (e) out.push(e); e = { school: "", degree: "", field: "", end: "", details: [] }; }
    if (!e) e = { school: "", degree: "", field: "", end: "", details: [] };
    const date = l.match(RANGE)?.[2] ?? l.match(SINGLE)?.[1] ?? "";
    if (date && !e.end) e.end = date.replace(/^(current|now|present)$/i, "Present");
    const noDate = clean(l.replace(RANGE, " ").replace(SINGLE, " ").replace(/\b(expected|graduated|graduation)\b:?/i, " ").replace(/[|,–—-]\s*$/, ""));
    if (isSchool && !e.school) {
      const parts = noDate.split(/\s*(?:\t| \| | — | – |, (?=[A-Z][a-z]+,? [A-Z]{2}))\s*/);
      e.school = parts.find(p => SCHOOL.test(p)) ?? noDate;
      if (isDegree) { const deg = parts.find(p => DEGREE.test(p) && !SCHOOL.test(p)); if (deg) setDegree(e, deg); }
    } else if (isDegree && !e.degree) setDegree(e, noDate);
    else if (noDate) e.details.push(noDate);
  }
  if (e) out.push(e);
  return out.filter(x => x.school || x.degree).map(applicationEducation);
}

export function applicationEducation(entry: EducationEntry) {
  const school = (entry.school ?? "").replace(/\b([A-Za-z]+(?: [A-Za-z]+)?) \1, [A-Z]{2}$/, "$1");
  const split = /^(Science|Arts|Engineering|Business Administration)\s+in\s+(.+)$/i.exec(entry.field ?? "");
  if (split && /^(Bachelor|Master|Associate)$/i.test(entry.degree))
    return { ...entry, school, degree: entry.degree + " of " + split[1], field: split[2]! };
  return { ...entry, school };
}
function setDegree(e: EducationEntry, s: string) {
  const m = s.match(/^(.*?)\s+(?:in|of)\s+(.+)$/i);
  if (m && DEGREE.test(m[1]!)) { e.degree = m[1]!.trim(); e.field = m[2]!.replace(/[,|].*$/, "").trim(); } else e.degree = s.trim();
}

/** Text used for keyword comparison: everything the user kept in the profile. */
export function profileText(p: ResumeProfile): string {
  return [p.headline, p.summary, p.skills.join(", "), ...p.experience.flatMap(x => [x.title, x.company, ...x.bullets]),
          ...p.education.flatMap(x => [x.degree, x.field, ...x.details]), ...p.projects.flatMap(x => [x.name, x.description]), ...p.certifications].join("\n");
}
