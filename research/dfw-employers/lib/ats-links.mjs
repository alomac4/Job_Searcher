// Recognise an employer's job board from any link to it (apply links on aggregators, HN posts, careers pages).
// Returns "platform:token" strings in the format 05_poll_ats.mjs polls.
const PATTERNS = [
  ["workday", /https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/g, m => `${m[1]}|${m[2]}|${m[3]}`],
  ["greenhouse", /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["greenhouse", /boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["lever", /jobs(?:\.eu)?\.lever\.co\/([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["ashby", /jobs\.ashbyhq\.com\/([A-Za-z0-9_.%-]+)/g, m => decodeURIComponent(m[1]).toLowerCase()],
  ["smartrecruiters", /(?:careers|jobs)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["workable", /apply\.workable\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["bamboohr", /([a-z0-9-]+)\.bamboohr\.com/g, m => m[1]],
  ["recruitee", /([a-z0-9-]+)\.recruitee\.com/g, m => m[1]],
  ["rippling", /ats\.rippling\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["jobvite", /jobs\.jobvite\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["paylocity", /recruiting\.paylocity\.com\/recruiting\/jobs\/(?:All|Details)\/([0-9a-f-]{36})/gi, m => m[1].toLowerCase()],
];
const SKIP = new Set(["embed", "api", "v1", "jobs", "job", "www", "careers", "static", "assets", "js", "css", "j", "o", "app", "help", "support", "en", "api-docs"]);

export function atsTokens(text) {
  const out = new Set();
  for (const [ats, re, f] of PATTERNS) for (const m of String(text ?? "").matchAll(re)) {
    const t = f(m); if (t && !SKIP.has(t.toLowerCase()) && !/^\d+$/.test(t)) out.add(`${ats}:${t}`);
  }
  return [...out];
}
