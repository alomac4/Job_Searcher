import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { InputError, hash, type Listing } from '../../domain/src/index.js';

export const ANALYSIS_VERSION = 'literal-skills-v1';
export const SKILLS = ['TypeScript', 'JavaScript', 'Python', 'Java', 'C++', 'C#', 'SQL', 'React', 'React Native', 'Node.js', 'MongoDB', 'PostgreSQL', 'AWS', 'Azure', 'Docker', 'Kubernetes', 'Git', 'GraphQL', 'REST', 'HTML', 'CSS', 'Go', 'Rust', 'Swift', 'Kotlin', 'Excel', 'Salesforce', 'Project management', 'Communication', 'Leadership', 'Data analysis', 'Machine learning', 'Figma'] as const;
const aliases: Record<string, string[]> = { 'Node.js': ['node.js', 'nodejs'], PostgreSQL: ['postgresql', 'postgres'], AWS: ['aws', 'amazon web services'], JavaScript: ['javascript'], TypeScript: ['typescript'] };
export interface Resume { text: string; confirmedSkills: string[]; useForMatching: boolean; updatedAt: string }
export interface Sealed { iv: string; tag: string; ciphertext: string; version: 1 }
export function seal(value: unknown, token: string, context: string): Sealed {
  const key = Buffer.from(hkdfSync('sha256', token, 'job-monitor-local-resume-v1', context, 32));
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
}
export function unseal<T>(value: Sealed, token: string, context: string): T {
  try {
    if (value.version !== 1) throw new Error();
    const key = Buffer.from(hkdfSync('sha256', token, 'job-monitor-local-resume-v1', context, 32));
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64')); decipher.setAAD(Buffer.from(context)); decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString()) as T;
  } catch { throw new InputError('Cannot decrypt saved resume with this owner token. Restore the original token or explicitly delete/reimport the resume.'); }
}
export function validateResume(value: Resume): void {
  if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 60000 || /\u0000/.test(value.text)
    || !Array.isArray(value.confirmedSkills) || value.confirmedSkills.length > 100 || value.confirmedSkills.some(s => typeof s !== 'string' || !s.trim() || s.length > 100)
    || typeof value.useForMatching !== 'boolean') throw new InputError('Invalid resume. Use up to 60,000 text characters and 100 confirmed skills.');
}
function literal(text: string, term: string): RegExpExecArray | null {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])(${escaped})(?=$|[^\\p{L}\\p{N}_])`, 'iu').exec(text);
}
export function extractSkills(text: string) {
  return SKILLS.flatMap(skill => {
    for (const term of aliases[skill] ?? [skill]) {
      const match = literal(text, term); if (!match) continue;
      const start = match.index + match[0].length - match[1]!.length;
      return [{ skill, evidence: text.slice(Math.max(0, start - 45), Math.min(text.length, start + term.length + 65)), start, end: start + match[1]!.length }];
    }
    return [];
  });
}
export function analyseJob(job: Listing, resume: Resume | null) {
  const skills = extractSkills(`${job.title}\n${job.description}`);
  const confirmed = new Set(resume?.confirmedSkills.map(s => s.toLowerCase()) ?? []);
  const resumeMentions = new Set(extractSkills(resume?.text ?? '').map(s => s.skill));
  return { version: ANALYSIS_VERSION, basis: 'literal-mentions-not-proof-of-required-skills-or-candidate-qualification', skills,
    matched: skills.filter(s => confirmed.has(s.skill.toLowerCase())).map(s => s.skill),
    suggestions: skills.filter(s => !confirmed.has(s.skill.toLowerCase())).map(s => ({ ...s, action: resumeMentions.has(s.skill) ? 'Review the existing resume mention; confirm only if accurate.' : 'Not established by your confirmed profile. Add only if you genuinely have this skill.' })),
    fit: !resume ? 'no-resume' : !resume.useForMatching ? 'matching-disabled' : skills.some(s => confirmed.has(s.skill.toLowerCase())) ? 'confirmed-skill-overlap' : 'no-confirmed-skill-overlap',
    matchingPolicy: 'Advisory only; never changes publication eligibility or silently hides jobs.' };
}
export function skillStatistics(jobs: { id: string; listing: Listing; firstSeenAt?: string; lastSeenAt?: string }[]) {
  const distinct = [...new Map(jobs.map(j => [j.id, j])).entries()];
  const accumulator = new SkillStatistics();
  for (const [, observation] of distinct) accumulator.add(observation);
  return accumulator.result();
}
/** Keeps IDs and taxonomy counters, never full descriptions or per-job dates. */
export class SkillStatistics {
  private readonly seen = new Set<string>();
  private readonly counts = new Map<string, { count: number; exampleJobIds: string[] }>();
  private withoutRecognizedSkills = 0; private unknownPublication = 0; private unknownObservationDates = 0;
  private firstObservedAt: string | null = null; private lastObservedAt: string | null = null;
  private earliestPublicationAt: string | null = null; private latestPublicationAt: string | null = null;
  add(observation: { id: string; listing: Listing; firstSeenAt?: string; lastSeenAt?: string }) {
    const { id, listing: job } = observation; if (this.seen.has(id)) return; this.seen.add(id);
    const skills = extractSkills(`${job.title}\n${job.description}`);
    if (!skills.length) this.withoutRecognizedSkills++;
    const validDate = (value: string | undefined) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
    const first = validDate(observation.firstSeenAt), last = validDate(observation.lastSeenAt);
    if (first && (!this.firstObservedAt || first < this.firstObservedAt)) this.firstObservedAt = first;
    if (last && (!this.lastObservedAt || last > this.lastObservedAt)) this.lastObservedAt = last;
    if (!first || !last) this.unknownObservationDates++;
    const date = job.publicationEvidence?.trim() ? validDate(job.postedAt) : null;
    if (!date) this.unknownPublication++;
    else {
      if (!this.earliestPublicationAt || date < this.earliestPublicationAt) this.earliestPublicationAt = date;
      if (!this.latestPublicationAt || date > this.latestPublicationAt) this.latestPublicationAt = date;
    }
    for (const { skill } of skills) {
      const item = this.counts.get(skill) ?? { count: 0, exampleJobIds: [] }; item.count++;
      if (item.exampleJobIds.length < 3) item.exampleJobIds.push(id); this.counts.set(skill, item);
    }
  }
  result() {
    const denominator = this.seen.size;
    return { version: ANALYSIS_VERSION, denominator, denominatorLabel: 'distinct observed jobs for this search, not report snapshots or the entire job market',
      coverage: { firstObservedAt: this.firstObservedAt, lastObservedAt: this.lastObservedAt,
        earliestPublicationAt: this.earliestPublicationAt, latestPublicationAt: this.latestPublicationAt,
        unknownPublication: this.unknownPublication, unknownObservationDates: this.unknownObservationDates, withoutRecognizedSkills: this.withoutRecognizedSkills,
        label: 'Observation range is not publication age. Publication dates require recorded evidence, not independent verification. No recognized taxonomy skill does not mean no skills required.' },
      skills: [...this.counts].map(([skill, item]) => ({ skill, count: item.count, exampleJobIds: [...item.exampleJobIds], percentage: denominator ? Math.round(item.count / denominator * 1000) / 10 : 0 })).sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill)) };
  }
}
export function analysisCacheKey(job: Listing, resume: Resume | null, model = 'none') { return hash(JSON.stringify([ANALYSIS_VERSION, job.title, job.description, resume, model])); }