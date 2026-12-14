import type { Resume } from './index.js';

// Bounded contiguous-change summary, deliberately not a quadratic line-alignment algorithm.
export function resumeDifference(previous: Resume, draft: Pick<Resume, 'text' | 'confirmedSkills' | 'useForMatching'>) {
  const before = previous.text.replace(/\r\n?/g, '\n').split('\n'); const after = draft.text.replace(/\r\n?/g, '\n').split('\n');
  let prefix = 0; while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0; while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const previousSkills = new Set(previous.confirmedSkills.map(s => s.toLowerCase())); const draftSkills = new Set(draft.confirmedSkills.map(s => s.toLowerCase()));
  return { textChanged: previous.text !== draft.text, beforeLines: before.length, afterLines: after.length,
    unchangedLeadingLines: prefix, unchangedTrailingLines: suffix, previousChangedLines: before.length - prefix - suffix, draftChangedLines: after.length - prefix - suffix,
    addedSkills: draft.confirmedSkills.filter(s => !previousSkills.has(s.toLowerCase())), removedSkills: previous.confirmedSkills.filter(s => !draftSkills.has(s.toLowerCase())),
    matchingChanged: previous.useForMatching !== draft.useForMatching, label: 'Contiguous changed-line range, not a complete line-by-line diff or verification of resume claims.' };
}