import test from 'node:test';
import assert from 'node:assert/strict';
import { resumeDifference } from '../../packages/talent/src/revision-diff.js';
import type { Resume } from '../../packages/talent/src/index.js';
const previous: Resume = { text: 'Synthetic developer\nBuild TypeScript\nEducation', confirmedSkills: ['TypeScript', 'React'], useForMatching: false, updatedAt: '2026-10-25T00:00:00Z' };
test('resume comparison bounds contiguous changed range and compares confirmed skills without fabricating claims', () => {
  const diff = resumeDifference(previous, { text: 'Synthetic developer\nBuild Python\nReview data\nEducation', confirmedSkills: ['typescript', 'Python'], useForMatching: true });
  assert.equal(diff.unchangedLeadingLines, 1); assert.equal(diff.unchangedTrailingLines, 1); assert.equal(diff.previousChangedLines, 1); assert.equal(diff.draftChangedLines, 2);
  assert.deepEqual(diff.addedSkills, ['Python']); assert.deepEqual(diff.removedSkills, ['React']); assert.equal(diff.matchingChanged, true); assert.match(diff.label, /not a complete/);
});
test('resume comparison handles identical, inserted, removed and large multiline drafts in linear space', () => {
  assert.equal(resumeDifference(previous, previous).previousChangedLines, 0);
  assert.equal(resumeDifference(previous, { ...previous, text: `${previous.text}\nAdded` }).draftChangedLines, 1);
  assert.equal(resumeDifference(previous, { ...previous, text: 'Synthetic developer\nEducation' }).previousChangedLines, 1);
  assert.equal(resumeDifference({ ...previous, text: 'x\n'.repeat(30000) }, { ...previous, text: 'y\n'.repeat(30000) }).beforeLines, 30001);
});