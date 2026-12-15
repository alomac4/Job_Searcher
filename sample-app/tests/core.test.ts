// Offline tests: classification, posting-time precision, prompt matching, resume import, and the search report rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { location, role } from "../server/src/classify.ts";
import { ADAPTERS, precisionOf, type RawJob } from "../server/src/adapters.ts";
import { runMonitor } from "../server/src/monitor.ts";
import { openStore } from "../server/src/store.ts";
import { extractKeywords } from "../server/src/keywords.ts";
import { interpretPrompt, titleMatches } from "../server/src/prompt.ts";
import { extractText, parseResume } from "../server/src/resume.ts";
import { DEFAULT_SEARCH, type Search } from "../server/src/types.ts";

const RESUME_LINES = [
  "Jordan Rivera", "Fort Worth, TX | jordan.rivera@example.com | (817) 555-0142 | linkedin.com/in/jordan-rivera",
  "Summary", "Recent computer science graduate who builds data tools.",
  "Experience",
  "Software Engineering Intern | Acme Logistics | Dallas, TX", "May 2025 – Aug 2025",
  "• Built a Python service that cut report time by 40%", "• Wrote SQL queries against PostgreSQL",
  "IT Support Technician — Campus Help Desk", "Sep 2023 - May 2025",
  "• Resolved 30+ tickets a week",
  "Education", "University of Texas at Arlington", "B.S. in Computer Science, May 2025", "GPA 3.6",
  "Skills", "Python, SQL, React, Git, Docker",
];

function docx(lines: string[]): Buffer {
  const p = (t: string) => t.startsWith("• ")
    ? `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>${t.slice(2).replace(/&/g, "&amp;")}</w:t></w:r></w:p>`
    : `<w:p><w:r><w:t xml:space="preserve">${t.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`;
  const doc = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(p).join("")}</w:body></w:document>`;
  return Buffer.from(zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(doc) }));
}
function pdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[•–—]/g, m => ({ "•": "-", "–": "-", "—": "-" })[m]!).replace(/[\\()]/g, "\\$&");
  const content = `BT /F1 10 Tf 50 780 Td 14 TL ${lines.map(l => `(${esc(l)}) Tj T*`).join(" ")} ET`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n"; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

test("location: DFW cities, ambiguous names, remote US", () => {
  assert.equal(location(["Southlake, TX"]).dfw, true);
  assert.equal(location(["Fort Worth, Texas, United States"]).city, "Fort Worth");
  assert.equal(location(["Arlington, VA"]).dfw, false);
  assert.equal(location(["Remote - United States"]).remoteUS, true);
  assert.equal(location(["Remote, Canada"]).remoteUS, false);
});

test("role: family and level, including research fixes", () => {
  assert.deepEqual([role("Software Engineer I").family, role("Software Engineer I").level], ["swe", "entry"]);
  assert.equal(role("Senior Data Engineer").level, "mid-senior");
  assert.equal(role("Front End Clerk - Entry Level").family, null);
  assert.equal(role("Engineering Manager, Platform").level, "mid-senior");
  assert.equal(role("Civil Project Engineer").family, null);
  assert.equal(role("Data Analyst", "Requires 0-2 years of experience with SQL.").level, "entry-by-description");
});

test("posting time precision", () => {
  assert.equal(precisionOf("2026-11-28T09:15:00-06:00").postedPrecision, "exact");
  assert.equal(precisionOf(1764342900000).postedPrecision, "exact");
  assert.equal(precisionOf("2026-11-28").postedPrecision, "date");
  assert.equal(precisionOf("2026-11-28T09:15:00").postedPrecision, "date");
  assert.equal(precisionOf(null).postedPrecision, "unknown");
});

test("keywords", () => {
  assert.deepEqual(extractKeywords("Python, SQL and AWS; Java not JavaScript").sort(), ["AWS", "Java", "JavaScript", "Python", "SQL"].sort());
});

test("search prompt interpretation and title matching", () => {
  const it = interpretPrompt("entry level software engineers, data analyst or product manager");
  assert.deepEqual(it.levels?.sort(), ["entry", "entry-by-description"]);
  assert.equal(titleMatches("Software Engineer I", it, "swe"), true);
  assert.equal(titleMatches("Associate Software Developer", it, "swe"), true);   // engineer ~ developer
  assert.equal(titleMatches("Data Analyst, Marketing", it, "tech"), true);
  assert.equal(titleMatches("Associate Product Manager", it, "pm"), true);
  assert.equal(titleMatches("Network Engineer", it, "tech"), false);
  assert.equal(titleMatches("Data Scientist", it, "tech"), false);
  const broad = interpretPrompt("any entry level tech jobs");
  assert.equal(titleMatches("Help Desk Technician", broad, "tech"), true);
  assert.equal(interpretPrompt("SWE intern").levels?.[0], "intern");
  assert.equal(titleMatches("Software Engineer Intern", interpretPrompt("SWE intern"), "swe"), true);
});

for (const [kind, make] of [["DOCX", docx], ["PDF", pdf]] as const) {
  test(`resume import: ${kind}`, async () => {
    const text = await extractText(`resume.${kind.toLowerCase()}`, make(RESUME_LINES));
    const p = parseResume(text);
    assert.equal(p.name, "Jordan Rivera");
    assert.equal(p.email, "jordan.rivera@example.com");
    assert.match(p.phone, /817/);
    assert.equal(p.location, "Fort Worth, TX");
    assert.ok(p.links.some(l => /linkedin\.com\/in\/jordan-rivera/.test(l)));
    assert.match(p.summary, /computer science graduate/);
    assert.equal(p.experience.length, 2);
    assert.equal(p.experience[0]!.title, "Software Engineering Intern");
    assert.equal(p.experience[0]!.company, "Acme Logistics");
    assert.equal(p.experience[0]!.end, "Aug 2025");
    assert.equal(p.experience[0]!.bullets.length, 2);
    assert.equal(p.experience[1]!.end, "May 2025");
    assert.equal(p.education[0]!.school, "University of Texas at Arlington");
    assert.equal(p.education[0]!.degree, "B.S.");
    assert.equal(p.education[0]!.field, "Computer Science");
    for (const s of ["Python", "SQL", "React", "Git", "Docker", "PostgreSQL"]) assert.ok(p.skills.includes(s), `skill ${s}`);
  });
}

test("resume import rejects other files", async () => {
  await assert.rejects(extractText("notes.txt", Buffer.from("hello")), /PDF or Word/);
});

test("search reports: time period, baseline, first-seen, no repeats per search", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jm-desktop-"));
  const { store } = await openStore(dir);
  await store.replaceEmployers([{ id: "acme.com", name: "Acme", domain: "acme.com", tier: "A", score: 90, why: [], dfwEmployees: null, techHub: null,
    sources: [{ kind: "greenhouse", token: "acme" }] }]);
  const now = new Date().toISOString();
  const search: Search = { ...DEFAULT_SEARCH, prompt: "software engineer, developer, data analyst", postedWithinHours: 3,
                           id: "s1", name: "SWE", enabled: true, createdAt: now, updatedAt: now, lastRunAt: null };
  await store.saveSearch(search);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
  const job = (id: string, title: string, posted: string | null, loc = "Dallas, TX"): RawJob =>
    ({ id, title, url: `https://example.test/${id}`, locs: [loc], description: "0-1 years of experience. Python, SQL.", ...precisionOf(posted), postedText: null });
  let board: RawJob[] = [
    job("1", "Software Engineer I", hoursAgo(1)),                      // exact, inside 3 h -> reported
    job("2", "Software Engineer I", hoursAgo(30)),                     // exact, too old -> no
    job("3", "Data Analyst", new Date().toISOString().slice(0, 10)),   // date only on the first (baseline) read -> no
    job("4", "Product Manager", hoursAgo(1)),                          // does not match the prompt -> no
    job("5", "Warehouse Associate", hoursAgo(1)),                      // not tech -> not stored
  ];
  const original = ADAPTERS.greenhouse;
  ADAPTERS.greenhouse = async () => ({ total: board.length, jobs: board });
  try {
    const emit = () => {};
    await runMonitor(store, { trigger: "manual", searches: [search], cacheDir: dir, emit });
    const rep1 = (await store.reports())[0]!;
    assert.deepEqual(rep1.jobs.map(j => j.key), ["greenhouse:acme:1"]);
    assert.equal(rep1.searchId, "s1");

    board = [...board, job("6", "Junior Developer", null), job("7", "Junior Data Analyst", new Date().toISOString().slice(0, 10))];
    await runMonitor(store, { trigger: "manual", searches: [search], cacheDir: dir, emit });
    const rep2 = (await store.reports())[0]!;
    assert.deepEqual(rep2.jobs.map(j => j.key).sort(), ["greenhouse:acme:6", "greenhouse:acme:7"]);
    assert.ok(rep2.jobs.every(j => j.freshness === "first-seen-within-window"));

    const r3 = await runMonitor(store, { trigger: "schedule", searches: [search], cacheDir: dir, emit });
    assert.deepEqual(r3.reportIds, []); // nothing new: no empty scheduled report
    assert.equal((await store.reports()).length, 2);

    // A second search sees the same jobs: repeats are tracked per search.
    const other: Search = { ...search, id: "s2", name: "Analyst", prompt: "data analyst" };
    await store.saveSearch(other);
    await runMonitor(store, { trigger: "manual", searches: [other], cacheDir: dir, emit });
    assert.ok((await store.reports())[0]!.jobs.some(j => j.key === "greenhouse:acme:7"));
  } finally {
    ADAPTERS.greenhouse = original;
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("title wordings from the agent widen matching; exclusions narrow it", async () => {
  const { builtinExpansion } = await import("../server/src/ai.ts");
  const exp = { same: ["Application Developer", "Programmer Analyst", "SDE"], adjacent: ["Data Engineer"], exclude: ["sales engineer"], useAdjacent: false };
  const it = interpretPrompt("entry level software engineer", exp);
  assert.equal(titleMatches("Programmer Analyst I", it, "swe"), true);
  assert.equal(titleMatches("Application Developer - Payments", it, "swe"), true);
  assert.equal(titleMatches("SDE I, Retail", it, "swe"), true);
  assert.equal(titleMatches("Data Engineer", it, "swe"), false);                 // adjacent is off
  assert.equal(titleMatches("Data Engineer", interpretPrompt("entry level software engineer", { ...exp, useAdjacent: true }), "swe"), true);
  assert.equal(titleMatches("Software Sales Engineer", it, "tech"), false);      // excluded
  assert.equal(titleMatches("Programmer Analyst I", interpretPrompt("entry level software engineer"), "swe"), false); // without wordings
  const b = builtinExpansion("help desk, data analyst");
  assert.ok(b.same.includes("Desktop Support Technician") && b.same.includes("Reporting Analyst"));
});

test("reports drop the same posting found on an aggregator", async () => {
  const { dedupe } = await import("../server/src/monitor.ts");
  const own = { company: "Acme, Inc.", title: "Software Engineer I", location: "Dallas, TX" };
  const viaBoard = { company: "Acme", title: "Software Engineer  I", location: "Dallas, TX", via: "Techstars" };
  const other = { company: "Acme", title: "Software Engineer I", location: "Remote (US)" };
  assert.deepEqual(dedupe([own, viaBoard, other]), [own, other]);
});

test("search statistics: skills share, levels, weekly volume, open jobs", async () => {
  const { searchStats } = await import("../server/src/stats.ts");
  const now = Date.parse("2026-12-09T12:00:00Z");
  const rj = (key: string, keywords: string[], level: string, loc = "Dallas, TX") => ({ key, company: key.startsWith("a") ? "Acme" : "Beta", title: "Data Analyst", url: "https://x",
    location: loc, family: "tech", level, postedAt: null, postedPrecision: "unknown" as const, postedText: null, firstSeenAt: "2026-12-08T10:00:00Z",
    freshness: "first-seen-within-window" as const, keywords, missingKeywords: [], citizenOrClearance: false });
  const reports: any[] = [{ id: "r2", searchId: "s", searchName: "Data", createdAt: "2026-12-08T11:00:00Z", jobs: [rj("a1", ["SQL", "Python"], "entry"), rj("b1", ["SQL"], "entry", "Remote (US)")] },
                          { id: "r1", searchId: "s", searchName: "Data", createdAt: "2026-12-01T11:00:00Z", jobs: [] }];
  const s = searchStats(null, reports, new Map(), ["python"], now);
  assert.equal(s.jobsReported, 2); assert.equal(s.runs, 2); assert.equal(s.runsWithJobs, 1); assert.equal(s.companies, 2);
  assert.deepEqual(s.skills.map(k => [k.skill, k.share, k.onResume]), [["SQL", 100, false], ["Python", 50, true]]);
  assert.deepEqual(s.missing.map(k => k.skill), ["SQL"]);
  assert.deepEqual(s.location, { dfw: 1, remote: 1 });
  assert.equal(s.weekly.length, 12); assert.equal(s.weekly.at(-1)!.jobs, 2); assert.equal(s.weekly.at(-2)!.jobs, 0); // Mon 7 Dec week holds the 8 Dec jobs
});

test("fit scoring without an AI provider explains why instead of guessing", async () => {
  const { scoreFit, DEFAULT_AI } = await import("../server/src/ai.ts");
  const profile = parseResume(RESUME_LINES.join("\n"));
  const r = await scoreFit([{ id: "1", title: "Data Analyst", company: "Acme", description: "SQL" }], profile, { ...DEFAULT_AI, provider: "none" }, null, tmpdir());
  assert.equal(r.scores, null);
  assert.match((r as any).error, /No AI provider/);
  const noResume = await scoreFit([], null, DEFAULT_AI, null, tmpdir());
  assert.match((noResume as any).error, /resume/i);
});

test("resume and settings are stored encrypted when the host provides encryption", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const dir = await mkdtemp(join(tmpdir(), "jm-enc-"));
  try {
    // Stand-in for DPAPI: a reversible transform, enough to prove nothing is written as plain text.
    const protect = { encrypt: (s: string) => Buffer.from(s, "utf8").reverse(), decrypt: (b: Buffer) => Buffer.from(b).reverse().toString("utf8") };
    const plain = await openStore(dir);
    await plain.store.saveSettings({ ...(await plain.store.getSettings()), runBudgetMinutes: 7 });
    await plain.store.close();
    assert.ok(existsSync(join(dir, "settings.json")));
    const enc = await openStore(dir, protect);                       // migrates the plain file
    assert.equal((await enc.store.getSettings()).runBudgetMinutes, 7);
    await enc.store.saveResume({ fileName: "r.pdf", importedAt: "", updatedAt: "", text: "Jordan Rivera secret", profile: parseResume(RESUME_LINES.join("\n")) });
    await enc.store.close();
    assert.ok(!existsSync(join(dir, "settings.json")) && !existsSync(join(dir, "resume.json")));
    assert.ok(!readFileSync(join(dir, "resume.json.enc")).toString("utf8").includes("Jordan"));
    const again = await openStore(dir, protect);
    assert.equal((await again.store.getResume())?.text, "Jordan Rivera secret");
    await again.store.close();
    const noKey = await openStore(dir);                              // cannot decrypt: reads nothing, overwrites nothing
    assert.equal(await noKey.store.getResume(), null);
    await noKey.store.saveResume({ fileName: "x", importedAt: "", updatedAt: "", text: "x", profile: parseResume("x") });
    await noKey.store.close();
    const last = await openStore(dir, protect);
    assert.equal((await last.store.getResume())?.text, "Jordan Rivera secret");
    await last.store.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("phone pairing: code only from the PC, one use, five wrong tries cancel it; autofill offered to the PC only", async () => {
  const { startServer } = await import("../server/src/server.ts");
  const dir = await mkdtemp(join(tmpdir(), "jm-pair-"));
  const opened: unknown[] = [];
  const s = await startServer({ dataDir: dir, port: 0 + 3187, host: "127.0.0.1", openApply: (_, details) => opened.push(details) });
  const base = "http://127.0.0.1:3187/api";
  const post = (p: string, body?: unknown, auth = true) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${s.token}` } : {}) }, body: JSON.stringify(body ?? {}) });
  try {
    const url = "https://example.org/job";
    assert.equal((await post("/apply", { url, preview: true })).status, 200);
    assert.deepEqual(opened, [null]);
    assert.equal((await post("/apply", { url })).status, 200);
    assert.ok(opened[1]);
    assert.equal((await post("/apply", { url: "file:///job", preview: true })).status, 400);
    assert.equal(opened.length, 2);
    const profile = parseResume(RESUME_LINES.join("\n"));
    profile.education[0] = { school: "University of Texas at Arlington Arlington, TX", degree: "Bachelor",
      field: "Science in Computer Science", end: "May 2027", details: [] };
    const put = (path: string, body: unknown) => fetch(base + path, { method: "PUT", headers: {
      Authorization: "Bearer " + s.token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await put("/resume", { profile })).status, 200);
    await post("/apply", { url });
    assert.equal((opened[2] as any).email, profile.email);
    assert.equal((opened[2] as any).major, "Computer Science");
    assert.equal((opened[2] as any).school, "University of Texas at Arlington");
    assert.equal((opened[2] as any).degree, "Bachelor of Science");
    assert.equal((await put("/applicant", { email:"", relocate:"yes", needsSponsorship:"no" })).status, 200);
    assert.equal((await put("/settings", { runBudgetMinutes: 15 })).status, 200);
    await post("/apply", { url });
    const phoneProfile = await (await fetch(base + "/applicant", { headers: { Authorization: "Bearer " + s.token } })).json();
    assert.deepEqual(opened[3], phoneProfile);
    assert.equal(phoneProfile.email, "");
    assert.equal(phoneProfile.firstName, "Jordan");
    assert.equal(phoneProfile.relocate, "yes");
    assert.equal(phoneProfile.needsSponsorship, "no");
    assert.equal((await post("/pair", { code: "000000" }, false)).status, 410);          // nothing active
    assert.equal((await post("/pair/start", {}, false)).status, 401);                   // starting needs the token
    const { code } = await (await post("/pair/start")).json();
    assert.match(code, /^\d{6}$/);
    const wrong = code === "111111" ? "222222" : "111111";
    assert.equal((await post("/pair", { code: wrong }, false)).status, 401);
    const ok = await (await post("/pair", { code }, false)).json();
    assert.equal(ok.token, s.token);
    assert.equal((await post("/pair", { code }, false)).status, 410);                    // used once
    const { code: c2 } = await (await post("/pair/start")).json();
    const bad = c2 === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) await post("/pair", { code: bad }, false);
    assert.equal((await post("/pair", { code: c2 }, false)).status, 410);                // cancelled after five wrong codes
    const st = await (await fetch(base + "/status", { headers: { Authorization: `Bearer ${s.token}` } })).json();
    assert.equal(st.thisPc, true); assert.equal(st.autofill, true);

    // A paired phone sends one command, disconnects and later retrieves the PC's result.
    const headers = { Authorization: `Bearer ${ok.token}` };
    const now = new Date().toISOString();
    await s.store.saveSearch({ ...DEFAULT_SEARCH, id: "phone", name: "Phone", prompt: "software engineer",
      enabled: false, createdAt: now, updatedAt: now, lastRunAt: null });
    await s.store.replaceEmployers([{ id: "demo", name: "Demo", domain: "demo.test", tier: "A", why: [],
      score: 1, dfwEmployees: null, techHub: null, sources: [{ kind: "greenhouse", token: "phone" }] }]);
    const original = ADAPTERS.greenhouse;
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    ADAPTERS.greenhouse = async () => {
      reads++;
      await gate.promise;
      return { total: 1, jobs: [{ id: "mobile", title: "Software Engineer I", locs: ["Dallas, TX"],
        description: "SQL", postedText: null, ...precisionOf(now), url: "https://demo.test/mobile" }] };
    };
    try {
      const run = () => fetch(base + "/searches/phone/run", { method: "POST", headers });
      assert.equal((await run()).status, 202);
      assert.equal((await (await run()).json()).running, true);
      gate.resolve();
      const get = async (path: string) => (await fetch(base + path, { headers })).json();
      let view;
      for (let i = 0; i < 100; i++) {
        view = (await get("/searches"))[0];
        if (view.lastReport && !view.running) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(reads, 1);
      assert.equal(view.lastReport.jobs, 1);
      const report = await get("/reports/" + view.lastReport.id);
      assert.equal(report.jobs[0].key, "greenhouse:phone:mobile");
    } finally { gate.resolve(); ADAPTERS.greenhouse = original; }
    const stream = await fetch(base + "/events", {headers: {Authorization: "Bearer "+s.token},signal:AbortSignal.timeout(10000)});
    assert.equal(stream.status,200);
    const drained=stream.text();
    await s.close();
    assert.match(await drained, /"type":"hello"/);
  } finally { await s.close(); await rm(dir, { recursive: true, force: true }); }
});
