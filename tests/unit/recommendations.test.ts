import test from 'node:test';
import assert from 'node:assert/strict';
import { resumeFieldSuggestions } from '../../packages/talent/src/fields.js';
import { revisionRecommendations } from '../../packages/talent/src/recommendations.js';
import { listing } from '../helpers.js';
test('field suggestions retain exact local evidence, deduplicate and never infer identity or application answers', () => {
  const text = 'Synthetic owner\ncontact@example.com contact@example.com\n+1 312-555-0100\nhttps://portfolio.example.com.\nAuthorized to work?';
  const fields = resumeFieldSuggestions(text); assert.deepEqual(fields.map(f => f.field), ['email', 'phone', 'link']);
  for (const f of fields) assert.equal(text.slice(f.start, f.end), f.value);
  assert.equal(resumeFieldSuggestions('Name without contact details').length, 0);
  assert.equal(resumeFieldSuggestions(Array.from({ length: 40 }, (_, i) => `user${i}@example.com`).join(' ')).length, 30);
  assert.throws(() => resumeFieldSuggestions('x'.repeat(60001))); assert.throws(() => resumeFieldSuggestions('a\u0000b'));
});
test('revision advice distinguishes confirmed, mentioned and unsupported skills without inventing experience', () => {
  const job = listing({ description: 'TypeScript React Python Docker' });
  const resume = { text: 'Synthetic TypeScript and Python work', confirmedSkills: ['TypeScript', 'React'], useForMatching: false, updatedAt: '2026-10-25T00:00:00.000Z' };
  const original = JSON.stringify(resume); const result = revisionRecommendations(job, resume);
  assert.deepEqual(result.items.map(i => i.state), ['confirmed-and-mentioned', 'unconfirmed', 'confirmed-not-mentioned', 'unconfirmed']);
  for (const item of result.items) { assert.ok(`${job.title}\n${job.description}`.includes(item.jobEvidence)); if (item.resumeEvidence) assert.ok(resume.text.includes(item.resumeEvidence)); }
  assert.match(result.items.find(i => i.skill === 'Docker')!.action, /Do not add/); assert.equal(JSON.stringify(resume), original);
  assert.ok(revisionRecommendations(job, null).items.every(i => i.state === 'no-resume'));
});