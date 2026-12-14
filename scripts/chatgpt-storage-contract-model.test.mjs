// Separate developer contract tests. NOT Windows/SDK security acceptance tests.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SyntheticTransactionStoreModel as Model } from './chatgpt-storage-contract-model.mjs';

if (globalThis[Symbol.for('job-monitor-isolated-network-denied')] !== true) throw new Error('Required network-denial preload missing.');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const restart = store => new Model(store.snapshot());
// Production-style error handling deliberately catches provider exceptions.
// Track forbidden calls outside callbacks so swallowed assertions cannot pass.
let forbiddenCalls = 0;
beforeEach(() => { forbiddenCalls = 0; });
afterEach(() => { assert.equal(forbiddenCalls, 0, 'A forbidden provider callback ran'); });
function forbidden(message) { forbiddenCalls++; assert.fail(message); }

test('model assumptions are synthetic: shared clients serialize generation-checked writes', async () => {
  const store = new Model(); let calls = 0;
  const rotate = () => store.rotate(0, async old => { calls++; return old + 1; });
  const outcomes = await Promise.all([rotate(), rotate()]);
  assert.deepEqual(outcomes.map(o => o.status), ['committed', 'not-committed']);
  assert.equal(outcomes[1].reason, 'stale-generation'); assert.equal(calls, 1);
  assert.deepEqual(restart(store).read(), { status: 'ready', generation: 1, successor: 1 });
});

test('undurable rotation intent does not call the provider or change saved state', async () => {
  const store = new Model(); const before = store.snapshot();
  assert.equal((await store.rotate(0, () => forbidden('No rotation'), 'prepare')).status, 'not-committed');
  assert.deepEqual(store.snapshot(), before);
});

for (const phase of ['response', 'journal', 'replace', 'validate']) {
  test(`rotation fault at ${phase} never reports unchanged or replays old state on restart`, async () => {
    const store = new Model(); let calls = 0;
    const outcome = await store.rotate(0, async old => { calls++; return old + 1; }, phase);
    assert.equal(outcome.status, 'recovery-required'); assert.equal(calls, 1);
    const fresh = restart(store); assert.equal(fresh.read().status, 'blocked');
    assert.equal((await fresh.rotate(0, () => forbidden('No old-token replay'))).status, 'not-committed');
    assert.equal((await fresh.work(() => forbidden('No inference'))).status, 'blocked');
    const recovery = await fresh.recover();
    if (['replace', 'validate'].includes(phase)) {
      assert.equal(recovery.status, 'committed');
      assert.deepEqual(fresh.read(), { status: 'ready', generation: 1, successor: 1 });
      assert.equal((await fresh.recover()).reason, 'nothing-to-recover');
    } else {
      assert.equal(recovery.status, 'recovery-required'); assert.equal(fresh.read().status, 'blocked');
    }
  });
}

test('unknown remote rotation outcome stays blocked and redacts arbitrary exceptions', async () => {
  const store = new Model();
  const outcome = await store.rotate(0, async () => { throw new Error('synthetic-private-marker'); });
  assert.equal(outcome.status, 'recovery-required');
  assert.ok(!JSON.stringify(outcome).includes('synthetic-private-marker'));
  assert.equal((await restart(store).recover()).reason, 'reauthorization-required');
});

test('unexpected successor cannot be committed or recovered', async () => {
  const store = new Model();
  assert.equal((await store.rotate(0, async () => 99)).status, 'recovery-required');
  assert.equal((await restart(store).recover()).status, 'recovery-required');
});

for (const mutation of [
  s => { s.binding.subject = 'foreign'; },
  s => { s.journal.binding.profile = 'foreign'; },
  s => { s.generation += 4; },
  s => { s.successor += 4; },
  s => { s.journal.next = 100; }
]) {
  test('binding or generation mismatch never restores an unverified journal', async () => {
    const store = new Model(); await store.rotate(0, async old => old + 1, 'replace');
    const image = store.snapshot(); mutation(image); const fresh = new Model(image); const before = fresh.snapshot();
    assert.equal(fresh.read().status, 'blocked');
    assert.equal((await fresh.recover()).status, 'recovery-required'); assert.deepEqual(fresh.snapshot(), before);
    await fresh.work(() => forbidden('No provider work'));
  });
}

test('failed disconnect fence persistence stops before remote revoke', async () => {
  const store = new Model(); const before = store.snapshot();
  assert.deepEqual(await store.disconnect(() => forbidden('No revoke'), 'fence'), { local: 'not-committed', remote: 'not-attempted' });
  assert.deepEqual(store.snapshot(), before);
});

for (const phase of ['after-fence', 'cleanup']) {
  test(`durable disconnect intent survives ${phase} failure and restart with stale sharing true`, async () => {
    const store = new Model(); let calls = 0;
    const outcome = await store.disconnect(async () => { calls++; return true; }, phase);
    assert.equal(outcome.local, 'recovery-required');
    assert.equal(outcome.remote, phase === 'cleanup' ? 'confirmed' : 'not-attempted');
    assert.equal(calls, phase === 'cleanup' ? 1 : 0); assert.equal(store.snapshot().sharing, true);
    const fresh = restart(store); assert.equal(fresh.read().reason, 'disconnect-intent');
    await fresh.work(() => forbidden('No inference'));
    await fresh.rotate(0, () => forbidden('No refresh'));
    assert.equal((await fresh.recover()).reason, 'nothing-to-recover');
    assert.equal(fresh.read().reason, 'disconnect-intent');
  });
}

for (const remote of ['confirmed', 'rejected', 'throws']) {
  test(`disconnect separates durable local cleanup from ${remote} remote outcome`, async () => {
    const store = new Model(); let calls = 0;
    const outcome = await store.disconnect(async () => { calls++; if (remote === 'throws') throw new Error('synthetic-private-marker'); return remote === 'confirmed'; });
    assert.deepEqual(outcome, { local: 'committed', remote: remote === 'confirmed' ? 'confirmed' : 'unconfirmed' });
    assert.equal(calls, 1); assert.equal(restart(store).read().reason, 'disconnect-intent');
    assert.equal(store.snapshot().sharing, false); assert.ok(!JSON.stringify(outcome).includes('synthetic-private-marker'));
    assert.deepEqual(await store.disconnect(() => forbidden('No duplicate revoke')), { local: 'committed', remote: 'not-attempted' });
  });
}

test('disconnect during refresh fences all clients before revoke and uses only committed successor', async () => {
  const store = new Model(); const entered = deferred(); const release = deferred(); const revoked = [];
  const rotation = store.rotate(0, async old => { entered.resolve(); await release.promise; return old + 1; });
  await entered.promise;
  const disconnect = store.disconnect(async successor => { revoked.push(successor); return true; });
  assert.equal(restart(store).read().reason, 'disconnect-intent'); assert.deepEqual(revoked, []);
  const work = store.work(() => forbidden('No late work'));
  release.resolve(); assert.deepEqual(await rotation, { status: 'committed', reason: 'output-withheld' });
  assert.deepEqual(await disconnect, { local: 'committed', remote: 'confirmed' });
  assert.equal((await work).status, 'blocked'); assert.deepEqual(revoked, [1]);
  assert.equal(restart(store).read().reason, 'disconnect-intent');
});

test('ambiguous rotation plus disconnect never revokes the possibly obsolete predecessor', async () => {
  const store = new Model(); await store.rotate(0, async old => old + 1, 'journal');
  assert.deepEqual(await store.disconnect(() => forbidden('No obsolete revoke')), { local: 'recovery-required', remote: 'not-attempted' });
  const fresh = restart(store); assert.equal((await fresh.recover()).status, 'recovery-required');
  assert.equal(fresh.read().reason, 'disconnect-intent');
});

test('verified journal recovery cannot remove a persisted disconnect fence', async () => {
  const store = new Model(); await store.rotate(0, async old => old + 1, 'replace');
  await store.disconnect(() => forbidden('Recovery first'));
  const fresh = restart(store);
  assert.equal((await fresh.recover()).reason, 'disconnect-intent-retained');
  assert.equal(fresh.read().reason, 'disconnect-intent');
  assert.deepEqual(await fresh.disconnect(async successor => { assert.equal(successor, 1); return true; }), { local: 'committed', remote: 'confirmed' });
});

test('disconnect before dispatch blocks provider work at a deterministic barrier', async () => {
  const store = new Model(); const entered = deferred(); const release = deferred();
  const work = store.work(() => forbidden('No dispatch'), async () => { entered.resolve(); await release.promise; });
  await entered.promise; const disconnect = store.disconnect(async () => true);
  release.resolve(); assert.equal((await work).status, 'blocked'); await disconnect;
});

test('disconnect during provider work withholds completed output and retains restart fence', async () => {
  const store = new Model(); const entered = deferred(); const release = deferred(); let calls = 0;
  const work = store.work(async () => { calls++; entered.resolve(); await release.promise; });
  await entered.promise; const disconnect = store.disconnect(async () => true);
  release.resolve(); assert.equal((await work).status, 'blocked'); await disconnect;
  assert.equal(calls, 1); assert.equal(restart(store).read().reason, 'disconnect-intent');
});

for (const image of [null, {}, { journal: undefined }]) {
  test('malformed restart state fails closed without provider work or mutation', async () => {
    const store = new Model(image); const before = store.snapshot();
    assert.equal(store.read().reason, 'invalid-state');
    assert.equal((await store.recover()).status, 'recovery-required');
    assert.equal((await store.disconnect(() => forbidden('No revoke'))).local, 'recovery-required');
    await store.work(() => forbidden('No inference'));
    await store.rotate(0, () => forbidden('No refresh'));
    assert.deepEqual(store.snapshot(), before);
  });
}