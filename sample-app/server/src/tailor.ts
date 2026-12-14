import { z } from "zod";
import { extractKeywords } from "./keywords.ts";

export const projectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/),
  skills: z.string().max(300),
  bullets: z.array(z.string().trim().min(1).max(500)).min(1).max(5),
});
export type Project = z.infer<typeof projectSchema>;
export const tailorInput = z.object({
  template: z.string().max(1000000),
  projects: z.array(projectSchema).max(50),
  description: z.string().max(30000).optional(),
  key: z.string().optional(),
  useAI: z.boolean().default(false),
});

export async function githubProjects(owner: string) {
  if (!/^[a-zA-Z0-9-]{1,39}$/.test(owner)) throw Error("Enter a GitHub username.");
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const response = await fetch("https://api.github.com/users/" + owner + "/repos?type=owner&per_page=100&page=" + page,
      { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "JobMonitor" } });
    if (!response.ok) throw Error("GitHub returned " + response.status + ". Check the username or retry later.");
    const repos = await response.json() as {name:string; html_url:string; description:string|null; language:string|null}[];
    for (const repo of repos) {
      projects.push({name:repo.name, url:repo.html_url, skills:repo.language ?? "", bullets:repo.description ? [repo.description] : []});
    }
    if (repos.length < 100) return projects;
  }
}

const escapeTex = (text: string) => text.replace(/[\\{}%$#&_~^]/g, ch =>
  ({"\\":"\\textbackslash{}", "~":"\\textasciitilde{}", "^":"\\textasciicircum{}"} as Record<string,string>)[ch] ?? "\\" + ch);
const plain = (text: string) => text.replace(/\\[a-zA-Z]+/g, " ").replace(/[{}]/g, " ").replace(/\s+/g, " ").trim();
export function keywords(text: string) {
  const words = new Set(extractKeywords(text));
  for (const word of ["Go", "RAG", "JUnit", "Jetpack Compose", "Next.js", "Supabase", "OpenCV", "Playwright", "Selenium"]) {
    const pattern = word === "Go" ? /\b(?:Go|Golang)\b/ : new RegExp("\\b" + word.replace(".", "\\.") + "\\b","i");
    if (pattern.test(text)) words.add(word);
  }
  return words;
}

function section(template: string, name: string) {
  const header = new RegExp("^[ \\t]*\\\\section\\*?\\{(?:" + name + ")\\}", "im").exec(template);
  if (!header) throw Error("Expected a Jake’s Resume section for " + name + ".");
  const start = header.index + header[0].length;
  const next = template.slice(start).search(/^[ \t]*\\(?:section\*?\{|end\{document\})/m);
  if (next < 0) throw Error("Missing end of section.");
  return template.slice(start, start + next);
}

export function prepare(template: string, projects: Project[], job: string) {
  const projectSection = section(template, "Projects");
  const skillSection = section(template, "(?:Technical )?Skills");
  const blocks = [...projectSection.matchAll(/^[ \t]*\\resumeProjectHeading\b[\s\S]*?\\resumeItemListEnd\b/gm)].map(m => m[0]);
  if (!blocks.length || blocks.length !== (projectSection.match(/\\resumeProjectHeading\b/g) ?? []).length)
    throw Error("Expected Jake’s project blocks ending in \\resumeItemListEnd.");
  const wanted = keywords(job);
  const candidates = [
    ...blocks.map(block=>({block, evidence:plain(block), skills:""})),
    ...projects.map(p=>({
      block:"      \\resumeProjectHeading\n          {\\textbf{\\href{" + p.url + "}{" + escapeTex(p.name) + "}}" +
        (p.skills ? " $|$ \\emph{" + escapeTex(p.skills) + "}" : "") + "}{}\n          \\resumeItemListStart\n" +
        p.bullets.map(b=>"            \\resumeItem{" + escapeTex(b) + "}").join("\n") + "\n          \\resumeItemListEnd",
      evidence:[p.name,p.skills,...p.bullets].join(" "),skills:p.skills,
    })),
  ];
  const matches = (s:string) => [...keywords(s)].filter(k=>wanted.has(k));
  // Break keyword ties with posting-specific terms beyond the technology dictionary.
  const terms = (text:string) => text.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? [];
  const vocabulary = new Set(terms(job).filter(t=>! /^(the|for|and|with|from|are|this|your|our|that|you|will|job|using|work|all|can|have|has|into|other|its|their|they|was|through|such|both|any|how|who|not)$/.test(t)));
  const overlap = candidates.map(c=>new Set(terms(c.evidence).filter(t=>vocabulary.has(t))).size);
  const before = matches(plain(template));
  function render(order:number[]) {
    const remaining = candidates.map((c,id)=>({...c,id,hits:matches(c.evidence)}));
    const selected:typeof remaining = [];
    const used = new Set<string>();
    const weight = (c:typeof remaining[number]) => c.hits.reduce((sum,k)=>sum+(used.has(k)?1:5),0);
    const rank = (id:number) => order.includes(id) ? order.indexOf(id) : order.length + id;
    while (selected.length < blocks.length) {
      remaining.sort((a,b)=>weight(b)-weight(a)||(order.length ? 0 : overlap[b.id]!-overlap[a.id]!)||rank(a.id)-rank(b.id));
      const choice = remaining.shift()!;
      selected.push(choice);
      choice.hits.forEach(k=>used.add(k));
    }
    let slot = 0;
    const updatedProjects = projectSection.replace(/^[ \t]*\\resumeProjectHeading\b[\s\S]*?\\resumeItemListEnd\b/gm,()=>selected[slot++]!.block);
    let rows = 0;
    const updatedSkills = skillSection.replace(/(\\textbf\{[^{}\r\n]+\}\s*:?\s*\{[ \t]*:?[ \t]*)([^{}\r\n]+)\}/g,
      (_,label:string,values:string)=>{
        rows++;
        const ordered = values.split(",").map(v=>v.trim());
        for (const project of selected) for (const skill of project.skills.split(",").map(s=>s.trim())) {
          if (!matches(skill).length || skillSection.toLowerCase().includes(skill.toLowerCase())) continue;
          const category = /^(Java|Python|Go|JavaScript|C\+\+|Rust|Kotlin|SQL|TypeScript|Swift)$/i.test(skill) ? /language/i :
            /^(React|Angular|Next.js|FastAPI|Spring|Vue|Django|Flask)$/i.test(skill) ? /framework/i : /tools|technologies/i;
          if (category.test(label) && !ordered.includes(escapeTex(skill))) ordered.unshift(escapeTex(skill));
        }
        ordered.sort((a,b)=>matches(b).length-matches(a).length);
        return label+ordered.join(", ")+"}";
      });
    if (!rows) throw Error("Expected Jake’s skills rows such as \\textbf{Languages}{: Java, Python}.");
    const result = template.replace(projectSection,()=>updatedProjects).replace(skillSection,()=>updatedSkills);
    const after = matches(plain(result));
    return { result, before, after, missing:[...wanted].filter(k=>!after.includes(k)), selected:selected.map(c=>c.evidence.slice(0,100)), indexes:selected.map(c=>c.id) };
  }
  return { evidence:candidates.map(c=>c.evidence.slice(0,900)),render };
}
