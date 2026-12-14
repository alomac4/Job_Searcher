import test from 'node:test';
import assert from 'node:assert/strict';
import { chatgptPreparation, completedSyntheticDevKitResult, completedSyntheticResponse, denyChatGPTLiveAction, planFailure, syntheticDevKitOptions, syntheticPlanRequest } from '../../packages/talent/src/chatgpt-preparation.js';
async function* stream(...events: unknown[]) { for (const event of events) yield event; }
test('ChatGPT preparation is offline, identity/plan scopes distinct, and all live actions fail closed', () => {
  const data = chatgptPreparation('win32'); assert.equal(data.accountConnected, false); assert.equal(data.signInEnabled, false); assert.equal(data.inferenceEnabled, false); assert.equal(data.sdkInstalled, false); assert.equal(data.licenseAccepted, false);
  assert.equal(data.personalDataTransmissionEnabled, false); assert.equal(data.remainingUsage, null); assert.equal(data.resetAt, null); assert.deepEqual(data.models, []);
  assert.ok(data.requestedScopesForFutureSignIn.includes('chatgpt.tokens.use.direct')); assert.equal(chatgptPreparation('linux').credentialProvider, 'unsupported-platform'); assert.throws(denyChatGPTLiveAction, /preparation only/);
});
test('synthetic future request is fixed, tools/personal text/store/background parameters impossible', () => {
  const request = syntheticPlanRequest('synthetic-model-slug'); assert.equal(request.store, false); assert.equal(request.stream, true); assert.equal(request.input[0]!.content, 'Reply with exactly: Job Monitor synthetic connection check.');
  assert.deepEqual(Object.keys(request).sort(), ['input', 'instructions', 'model', 'store', 'stream']);
  for (const invalid of ['', 'https://arbitrary.example.com', 'a b', 'x'.repeat(151)]) assert.throws(() => syntheticPlanRequest(invalid));
});
test('pinned source review does not imply SDK installation, Windows storage validation or host disclosure consent', () => {
  const data = chatgptPreparation('win32');
  assert.deepEqual(data.sdkReview, { status: 'acquired-isolated-not-app-integrated', acquisitionApproved: true, syntheticTypesCompiled: true, revision: '0a36fefeb913055c8c7a1a29b63d82b96b2e841a', credentialStorage: 'blocked-pending-windows-acl-and-reparse-validation', hostIdTransmissionEnabled: false });
  assert.equal(data.sdkInstalled, false); assert.equal(data.licenseAccepted, false); assert.equal(data.credentialProviderLiveValidated, false);
  assert.match(data.futureDisclosures.join(' '), /sending it is optional, defaults off, and is not authorized/);
  assert.ok(data.blockers.some(b => b.includes('ACLs'))); assert.throws(denyChatGPTLiveAction, /preparation only/);
});
test('offline status discloses failed disconnect commit recovery without claiming revoked tokens work remotely', () => {
  const data = chatgptPreparation('win32');
  assert.ok(data.blockers.some(b => b.includes('durable cross-process disconnect fence') && b.includes('does not prove a revoked token remains usable remotely')));
  assert.equal(data.accountConnected, false); assert.equal(data.signInEnabled, false); assert.equal(data.inferenceEnabled, false);
  assert.throws(denyChatGPTLiveAction, /preparation only/);
});
test('offline public DevKit options mapping contains only fixed synthetic text and no raw-request flags or partial callback', () => {
  const options = syntheticDevKitOptions('synthetic-model-slug'); const raw = syntheticPlanRequest('synthetic-model-slug');
  assert.deepEqual(options, { model: raw.model, input: raw.input, instructions: raw.instructions });
  assert.deepEqual(Object.keys(options).sort(), ['input', 'instructions', 'model']);
  for (const invalid of ['', 'https://arbitrary.example.com', 'a b', 'x'.repeat(151)]) assert.throws(() => syntheticDevKitOptions(invalid));
  options.input[0]!.content = 'Mutated synthetic fixture'; assert.equal(syntheticDevKitOptions('synthetic-model-slug').input[0]!.content, raw.input[0]!.content);
});
test('offline public DevKit result check accepts only exact bounded completed synthetic text without leaking rejected payloads', () => {
  const expected = 'Job Monitor synthetic connection check.';
  assert.equal(completedSyntheticDevKitResult({ text: expected }), expected); assert.equal(completedSyntheticDevKitResult({ text: ` ${expected}\n` }), expected);
  for (const invalid of [null, undefined, expected, [], {}, { text: null }, { text: 1 }, { text: '' }, { text: 'x'.repeat(4001) },
    { text: 'private-synthetic-marker' }, { text: expected, partial: true }, { text: expected, accessToken: 'private-synthetic-marker' }, { type: 'response.completed' }, Object.create({ text: expected })]) {
    assert.throws(() => completedSyntheticDevKitResult(invalid), error => error instanceof Error && !error.message.includes('private-synthetic-marker'));
  }
});
test('subscription failures stop without retry loops, API fallback or invented allowance/reset', () => {
  assert.equal(planFailure(429).reason, 'usage-limit'); assert.equal(planFailure(0, 'subscription_sharing_usage_limit_exceeded').action, 'stop-until-explicit-user-retry'); assert.equal(planFailure(401).action, 'separate-reauthorization-required');
  assert.equal(planFailure(0, 'subscription_sharing_user_not_eligible').reason, 'not-eligible'); assert.equal(planFailure(503).action, 'explicit-later-retry'); assert.equal(planFailure(0, 'subscription_sharing_usage_unavailable').reason, 'temporarily-unavailable'); assert.equal(planFailure(400).fallback, false);
});
test('synthetic stream accepts only complete bounded expected text and rejects partial/quota/error output', async () => {
  const delta = { type: 'response.output_text.delta', delta: 'Job Monitor synthetic connection check.' };
  assert.equal(await completedSyntheticResponse(stream({ type: 'response.created' }, delta, { type: 'response.completed' })), delta.delta);
  await assert.rejects(completedSyntheticResponse(stream(delta)), /without.*completed/);
  await assert.rejects(completedSyntheticResponse(stream(delta, { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } })), /usage-limit/);
  await assert.rejects(completedSyntheticResponse(stream(delta, { type: 'response.incomplete' }))); await assert.rejects(completedSyntheticResponse(stream({ type: 'error' })));
  await assert.rejects(completedSyntheticResponse(stream({ type: 'response.output_text.delta', delta: 42 }))); await assert.rejects(completedSyntheticResponse(stream({ type: 'response.output_text.delta', delta: 'x'.repeat(4001) })));
  await assert.rejects(completedSyntheticResponse(stream(null))); await assert.rejects(completedSyntheticResponse(stream(...Array(1001).fill({ type: 'response.created' }))));
  await assert.rejects(completedSyntheticResponse(stream(delta, { type: 'response.completed' }, delta))); await assert.rejects(completedSyntheticResponse(stream({ type: 'response.completed' })));
  await assert.rejects(completedSyntheticResponse(stream({ type: 'response.output_text.delta', delta: 'Unexpected content' }, { type: 'response.completed' })));
});