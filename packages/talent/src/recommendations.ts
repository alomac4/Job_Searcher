import type { Listing } from '../../domain/src/index.js';
import { extractSkills, type Resume } from './index.js';

export function revisionRecommendations(job: Listing, resume: Resume | null) {
  const jobText = `${job.title}\n${job.description}`;
  const resumeSkills = extractSkills(resume?.text ?? '');
  const confirmed = new Set(resume?.confirmedSkills.map(s => s.toLowerCase()) ?? []);
  return { version: 'resume-recommendations-v1', label: 'Local literal evidence only. Suggestions never edit your resume, confirm a skill, assert experience, or fill/submit an application.',
    items: extractSkills(jobText).map(skill => {
      const mention = resumeSkills.find(s => s.skill === skill.skill);
      const state = !resume ? 'no-resume' : !confirmed.has(skill.skill.toLowerCase()) ? 'unconfirmed' : mention ? 'confirmed-and-mentioned' : 'confirmed-not-mentioned';
      return { skill: skill.skill, state, jobEvidence: skill.evidence, jobStart: skill.start,
        resumeEvidence: mention && resume ? resume.text.slice(mention.start, mention.end) : null, resumeStart: mention?.start ?? null,
        action: state === 'confirmed-not-mentioned' ? 'If still accurate, describe a specific example of your own work using this confirmed skill. Supply your own facts; no generated experience.'
          : state === 'confirmed-and-mentioned' ? 'Review the existing mention for clarity and relevance; do not add unsupported requirements or outcomes.'
          : state === 'no-resume' ? 'Import or paste a resume and review it before comparing.'
          : mention ? 'A literal resume mention exists, but this skill is not confirmed. Review context and confirm only if accurate.'
          : 'No confirmed skill or literal resume evidence. Do not add this keyword unless you genuinely have the skill.' };
    }) };
}