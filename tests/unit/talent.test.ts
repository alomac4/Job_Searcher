import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseJob, extractSkills, seal, SkillStatistics, skillStatistics, unseal, validateResume, type Resume } from '../../packages/talent/src/index.js';
import { embeddingSpike, installedModels, localReview, type LocalCall } from '../../packages/talent/src/local-model.js';
import { listing } from '../helpers.js';
const resume: Resume = { text: 'Synthetic software developer with TypeScript and React experience.', confirmedSkills: ['TypeScript'], useForMatching: true, updatedAt: '2026-10-25T00:00:00Z' };
test('AES-GCM protects resume and rejects wrong key, profile context and tampering', () => {
  const sealed = seal(resume, 'long synthetic owner token', 'profile-one');
  assert.equal(JSON.stringify(sealed).includes('Synthetic'), false); assert.deepEqual(unseal(sealed, 'long synthetic owner token', 'profile-one'), resume);
  assert.throws(() => unseal(sealed, 'wrong', 'profile-one')); assert.throws(() => unseal(sealed, 'long synthetic owner token', 'profile-two'));
  assert.throws(() => unseal({ ...sealed, ciphertext: 'AAAA' }, 'long synthetic owner token', 'profile-one'));
  assert.notEqual(seal(resume, 'long synthetic owner token', 'profile-one').iv, sealed.iv);
});
test('resume validation rejects missing/oversized/unconfirmed shape', () => { validateResume(resume); assert.throws(() => validateResume({ ...resume, text: '' })); assert.throws(() => validateResume({ ...resume, text: 'x'.repeat(60001) })); assert.throws(() => validateResume({ ...resume, confirmedSkills: Array(101).fill('x') })); });
test('literal taxonomy handles symbols and boundaries with exact evidence offsets', () => {
  const text = 'JavaScript TypeScript C++ C# Node.js PostgreSQL. Not JavaScripted or Rusty or ongoing.';
  const skills = extractSkills(text); assert.deepEqual(skills.map(s => s.skill), ['TypeScript', 'JavaScript', 'C++', 'C#', 'Node.js', 'PostgreSQL']);
  for (const s of skills) assert.ok(s.evidence.includes(text.slice(s.start, s.start + 2)));
});
test('analysis is advisory, confirmed overlap is not fabricated; disabled matching respected', () => {
  const job = listing({ description: 'TypeScript React Docker and Kubernetes.' }); const result = analyseJob(job, resume);
  assert.deepEqual(result.matched, ['TypeScript']); assert.equal(result.fit, 'confirmed-skill-overlap'); assert.match(result.suggestions.find(s => s.skill === 'Docker')!.action, /only if/);
  assert.equal(analyseJob(job, { ...resume, useForMatching: false }).fit, 'matching-disabled'); assert.equal(analyseJob(job, null).fit, 'no-resume');
});
test('statistics denominator is distinct canonical jobs, one mention per job', () => {
  const a = listing({ description: 'TypeScript TypeScript' }); const stats = skillStatistics([{ id: 'one', listing: a }, { id: 'one', listing: a }, { id: 'two', listing: listing({ description: 'React' }) }]);
  assert.equal(stats.denominator, 2); assert.equal(stats.skills.find(s => s.skill === 'TypeScript')?.count, 1); assert.equal(stats.skills.find(s => s.skill === 'TypeScript')?.percentage, 50);
});
test('statistics show observation/publication ranges and unknown taxonomy/date coverage without changing denominator', () => {
  const stats = skillStatistics([
    { id: 'a', listing: listing(), firstSeenAt: '2026-10-25T22:00:00Z', lastSeenAt: '2026-10-26T22:00:00Z' },
    { id: 'b', listing: listing({ description: 'No taxonomy terms', postedAt: 'invalid' }) },
    { id: 'c', listing: listing({ description: '', publicationEvidence: '' }), firstSeenAt: 'invalid', lastSeenAt: 'invalid' }
  ]);
  assert.equal(stats.denominator, 3); assert.equal(stats.coverage.unknownPublication, 2); assert.equal(stats.coverage.withoutRecognizedSkills, 2);
  assert.equal(stats.coverage.unknownObservationDates, 2); assert.equal(stats.coverage.firstObservedAt, '2026-10-25T22:00:00.000Z');
  assert.equal(stats.coverage.lastObservedAt, '2026-10-26T22:00:00.000Z'); assert.equal(stats.coverage.earliestPublicationAt, '2026-10-25T21:00:00.000Z');
  const empty = skillStatistics([]); assert.equal(empty.coverage.firstObservedAt, null); assert.equal(empty.coverage.earliestPublicationAt, null);
  const disjoint = skillStatistics([{ id: 'first', listing: listing(), firstSeenAt: '2026-10-25T22:00:00Z' }, { id: 'last', listing: listing(), lastSeenAt: '2026-10-25T22:00:00Z' }]); assert.equal(disjoint.coverage.unknownObservationDates, 2);
});
test('streamed statistics match array statistics, deduplicate first-seen identities and keep stable result snapshots', () => {
  const jobs = Array.from({ length: 41 }, (_, i) => ({ id: `job-${i}`, listing: listing({ description: i % 2 ? 'TypeScript TypeScript SQL' : 'No taxonomy terms',
    postedAt: i % 3 ? '2026-10-25T21:00:00Z' : 'invalid', publicationEvidence: i % 5 ? 'recorded' : '' }), firstSeenAt: `2026-10-${i % 2 ? '24' : '25'}T22:00:00Z` }));
  const stats = new SkillStatistics(); for (const job of jobs) stats.add(job);
  assert.deepEqual(stats.result(), skillStatistics(jobs)); const before = stats.result();
  stats.add({ id: 'job-0', listing: listing({ description: 'Python' }) }); assert.deepEqual(stats.result(), before);
  stats.add({ id: 'new', listing: listing({ description: 'TypeScript' }) }); assert.equal(stats.result().denominator, 42);
  assert.equal(before.denominator, 41); assert.equal(stats.result().skills.find(s => s.skill === 'TypeScript')!.exampleJobIds.length, 3);
});
test('local provider consent prevents any request; no downloads or cloud fallback', async () => {
  let calls = 0; const call: LocalCall = async () => { calls++; return {}; };
  await assert.rejects(localReview('model', false, 'Text', [], call)); await assert.rejects(embeddingSpike('model', false, call)); assert.equal(calls, 0);
  assert.deepEqual(await installedModels(async () => ({ models: [{ name: 'x:cloud' }, { name: 'local:latest' }, { name: 'remote', remote_host: 'https://remote' }] })), ['local:latest']);
});
test('local review admits only grounded quotes; forbids remote model metadata', async () => {
  const call: LocalCall = async route => route === '/api/tags' ? { models: [{ name: 'local' }] } : route === '/api/show' ? {} : { done: true, done_reason: 'stop', response: JSON.stringify({ mentions: [{ skill: 'React', quote: 'Build React interfaces' }] }) };
  assert.equal((await localReview('local', true, 'Build React interfaces', [], call)).mentions.length, 1);
  await assert.rejects(localReview('local', true, 'No matching evidence', [], call));
  await assert.rejects(localReview('local', true, 'Build React interfaces', [], async route => route === '/api/tags' ? { models: [{ name: 'local' }] } : { remote_host: 'cloud' }));
});
test('embedding spike is synthetic and validates dimensions and zero vectors', async () => {
  const call: LocalCall = async route => route === '/api/tags' ? { models: [{ name: 'local' }] } : route === '/api/show' ? {} : { embeddings: [[1, 0], [0, 1], [1, 0]] };
  const result = await embeddingSpike('local', true, call); assert.equal(result.dimensions, 2); assert.equal(result.similarCosine, 1); assert.equal(result.contrastCosine, 0);
  await assert.rejects(embeddingSpike('local', true, async (route, body) => route === '/api/embed' ? { embeddings: [[0], [0], [0]] } : call(route, body)));
});
test('unsupported local embedding capability rejected before inference', async () => {
  const routes: string[] = [];
  await assert.rejects(embeddingSpike('generation-only', true, async route => { routes.push(route); return route === '/api/tags' ? { models: [{ name: 'generation-only' }] } : { capabilities: ['completion'] }; }), /does not advertise embedding/);
  assert.deepEqual(routes, ['/api/tags', '/api/show']);
});