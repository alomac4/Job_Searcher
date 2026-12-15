// Shared data model for the Job Monitor desktop app.
import type { AiSettings, Expansion } from "./ai.ts";
export type { Expansion };

export type SourceKind = "hh" | "trudvsem" | "greenhouse" | "lever" | "ashby" | "workday" | "oracle" | "sitemap"
  | "smartrecruiters" | "workable" | "bamboohr" | "paylocity" | "recruitee" | "rippling" | "jobvite" | "amazon"
  | "yc"        // a Y Combinator company's public jobs page
  | "vcboard"   // a VC portfolio job board (Getro): many companies, sitemap + JobPosting pages
  | "feed";     // a remote-job feed with a public API (Remotive, Remote OK, Himalayas, Jobicy)

/** One place an employer publishes jobs. `token` is the board token, the career-site host, or "tenant|wd|site" for Workday. */
export interface Source { kind: SourceKind; token: string; site?: string; careersUrl?: string; name?: string }

export interface Employer {
  startup?: boolean;
  id: string;                 // domain, or the job-board key for startups known only from their board
  name: string;
  domain: string;
  tier: "A" | "B" | "C" | "D";
  score: number;
  why: string[];
  dfwEmployees: number | null;
  techHub: string | null;
  sources: Source[];
}

export interface SourceState {
  key: string;                // kind:token
  employerId: string;
  lastPolledAt: string | null;
  lastOkAt: string | null;
  status: string;             // ok | empty | blocked | error
  durationMs: number | null;
  jobsSeen: number;
  blockedUntil: string | null;
  note: string | null;
}

/** How much we know about when a job was published. Only "exact" can prove "posted within N hours". */
export type PostedPrecision = "exact" | "date" | "relative" | "unknown";

export interface Job {
  startup?: boolean;
  key: string;                // kind:token:id, stable employer job id
  sourceKey: string;
  employerId: string;
  company: string;
  title: string;
  url: string;
  location: string;
  dfw: boolean;
  city: string | null;
  county: string | null;
  remoteUS: boolean;
  family: "swe" | "pm" | "tech" | "other";
  level: string;
  minYears: number | null;
  citizenOrClearance: boolean;
  description: string;
  postedAt: string | null;
  postedPrecision: PostedPrecision;
  postedText: string | null;  // e.g. Workday "Posted Today"
  firstSeenAt: string;
  lastSeenAt: string;
  /** Seen on the first successful read of its source: it was already open, so "first seen" says nothing about when it was posted. */
  baseline: boolean;
  previousCheckAt?: string | null;
  keywords: string[];
  /** Aggregator the job was found on ("Remotive", "Techstars"); its terms ask for credit and a link back. */
  via?: string | null;
}

// ---------------------------------------------------------------- resume
export interface ExperienceEntry { title: string; company: string; location: string; start: string; end: string; bullets: string[] }
export interface EducationEntry { school: string; degree: string; field: string; end: string; details: string[] }
export interface ResumeProfile {
  name: string; headline: string; email: string; phone: string; location: string; links: string[];
  summary: string; skills: string[]; experience: ExperienceEntry[]; education: EducationEntry[];
  projects: { name: string; description: string }[]; certifications: string[]; other: string[];
}
export interface Resume { originalPdf?: string; fileName: string; importedAt: string; updatedAt: string; text: string; profile: ResumeProfile }

// ---------------------------------------------------------------- searches
export type Market = "boards" | "trudvsem" | "hh" | "both";
export interface SearchSpec {
  manualLevels?: boolean;
  experienceTerms?: string[];
  market?: Market;
  startDate?: string | null;
  autoFit?: boolean;
  prompt: string;                                   // "entry level software engineer, data analyst"
  levels: string[];                                 // entry, intern, entry-by-description, unspecified, mid-senior
  location: { mode?: "any" | "remote" | "onsite" | "hybrid"; dfw: boolean; cities: string[]; remoteUS: boolean };
  postedWithinHours: number;                        // time period
  intervalMinutes: number;                          // how often it runs
  hideCitizenship: boolean;
  /** Other ways employers title this work, from the wording agent (or the built-in list); editable by the user. */
  expansion?: Expansion | null;
}
export interface Search extends SearchSpec {
  id: string;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
}

export interface ReportJob {
  startEvidence?: string;
  startup?: boolean;
  key: string; company: string; title: string; url: string; location: string; family: string; level: string;
  postedAt: string | null; postedPrecision: PostedPrecision; postedText: string | null; firstSeenAt: string;
  freshness: "posted-within-window" | "first-seen-within-window" | "posted-since-date"; keywords: string[]; missingKeywords: string[]; citizenOrClearance: boolean;
  fitKey?: string;
  via?: string | null;
  /** AI fit score 0-100 against the resume, with a one-line reason (only when an AI provider is on). */
  fit?: { score: number; reason: string } | null;
}

/** One run of one search: the jobs it found that it had never reported before. */
export interface Report {
  id: string;
  searchId: string;
  searchName: string;
  spec: SearchSpec;
  runId: string;
  createdAt: string;
  summary: string;
  jobs: ReportJob[];
  keywordSuggestions: { keyword: string; jobs: number }[];
  coverage: { sourcesPlanned: number; sourcesPolled: number; sourcesFailed: number; sourcesBlocked: number; sourcesDeferred: number };
}

export interface SavedJob { key: string; savedAt: string; status: "saved" | "applied" | "interviewing" | "offer" | "rejected"; note: string; job: ReportJob; fromSearch: string | null }

export interface Run {
  id: string;
  trigger: "manual" | "schedule";
  searchIds: string[];
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "done" | "failed";
  sourcesPlanned: number;
  sourcesPolled: number;
  sourcesFailed: number;
  newJobs: number;
  reportIds: string[];
  estimateMinutes: number | null;
  error: string | null;
}

/** Details application forms ask for that a resume does not hold. Used only to fill forms in the app's apply window. */
export interface Applicant {
  firstName: string; lastName: string; preferredName: string; email: string; phone: string;
  address1: string; city: string; state: string; postalCode: string; country: string;
  linkedin: string; github: string; website: string;
  authorizedUS: "" | "yes" | "no";        // legally authorized to work in the US
  needsSponsorship: "" | "yes" | "no";    // now or in the future
  over18: "" | "yes" | "no";
  school: string; degree: string; major: string; graduation: string; notice: string;
  relocate: "" | "yes" | "no";
  travel: "" | "yes" | "no"; onsite: "" | "yes" | "no"; hybrid: "" | "yes" | "no";
  disability: "" | "no" | "yes"; veteran: "" | "no" | "yes"; hispanic: "" | "no" | "yes"; race: string;
  salary: string; startDate: string; howHeard: string;
}
export const EMPTY_APPLICANT: Applicant = { firstName: "", lastName: "", preferredName: "", email: "", phone: "", address1: "", city: "", state: "", postalCode: "",
  country: "", disability: "", veteran: "", race: "", hispanic: "", school: "", degree: "", major: "", graduation: "", notice: "", relocate: "", travel: "", onsite: "", hybrid: "", linkedin: "", github: "", website: "", authorizedUS: "", needsSponsorship: "", over18: "", salary: "", startDate: "", howHeard: "" };

export interface Settings {
  tiers: string[];            // which employer tiers to read
  runBudgetMinutes: number;
  lan: boolean;               // let phones/laptops on the home network connect
  ai: AiSettings;             // which model writes the title wordings and scores fit
  searchDefaults?: { market?: Market; prompt:string; mode:"any"|"remote"|"onsite"|"hybrid"; cities:string[] };
  boardUrls?:string[];
  applicantOverrides?: string[];
  applicant: Applicant;       // autofill details
}
export const DEFAULT_SETTINGS: Settings = { tiers: ["A", "B", "C"], runBudgetMinutes: 20, lan: false,
  ai: { provider: "auto", claudeCodePath: "", codexPath: "", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "llama3.1" }, applicant: EMPTY_APPLICANT };

export const DEFAULT_SEARCH: SearchSpec = {
  prompt: "", levels: ["entry", "intern", "entry-by-description", "unspecified", "mid-senior"],
  location: { mode:"any", dfw: false, cities: [], remoteUS: false }, postedWithinHours: 24, intervalMinutes: 60, hideCitizenship: false,
};
