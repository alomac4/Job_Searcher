// No external employer requests. Uses fresh profiles in the dedicated test database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Socket } from 'node:net';
import { Store } from '../dist/packages/storage/src/index.js';
import { pilotSource } from '../dist/packages/research/src/employer-pilot.js';
if (process.argv.length !== 3 || process.argv[2] !== '--saved-observations-only') throw new Error('Use --saved-observations-only. No dispatch, no existing record cleanup.');
const uri = process.env.TEST_MONGO_URI;
let target;
try { target = new URL(uri); } catch { throw new Error('Explicit loopback TEST_MONGO_URI required.'); }
if (target.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(target.hostname) || !target.port) throw new Error('Explicit loopback TEST_MONGO_URI required.');
// Unlike the SDK's all-network-denied guard, this replay permits only the
// configured loopback MongoDB TCP port. Every non-loopback connection fails.
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const values = Array.isArray(args[0]) ? args[0] : args;
  const options = typeof values[0] === 'object' && values[0] !== null ? values[0] : { port: values[0], host: typeof values[1] === 'string' ? values[1] : 'localhost' };
  if (options.path || !['127.0.0.1', 'localhost'].includes(options.host) || Number(options.port) !== Number(target.port)) throw new Error('Saved-pilot replay allows only the configured loopback MongoDB port.');
  return connect.apply(this, args);
};
const directory = resolve('.local/checkpoint-062');
const dbName = 'job_monitor_tests'; const replayId = randomUUID();
const store = await Store.connect(uri, dbName); const evidence = [];
try {
  for (const name of (await readdir(directory)).filter(name => name.startsWith('pilot-'))) {
    const saved = JSON.parse(await readFile(resolve(directory, name, 'result.json'), 'utf8'));
    const profile = await store.createProfile({ name: `Saved ${saved.employer} pilot replay ${replayId}, never dispatch`, titles: ['engineer', 'software', 'developer'], locations: [], country: 'US', includeRemote: true,
      requiredKeywords: [], excludedKeywords: [], sources: [pilotSource(saved.employer)], schedule: { enabled: false, intervalMinutes: null } }, saved.startedAt);
    const reports = [];
    for (const [i, fixture] of [...saved.passes, saved.passes[0]].entries()) {
      const at = new Date(Date.parse(saved.finishedAt) + i * 1000).toISOString();
      const queued = await store.enqueue(profile._id, `offline-saved-pass-${i}`, at);
      // Select only this replay's run. Never claim an unrelated test record.
      const run = await store.runs.findOneAndUpdate({ _id: queued._id, active: true, status: 'pending' },
        { $set: { status: 'running', leaseToken: randomUUID(), leaseUntil: new Date(Date.parse(at) + 60000).toISOString() }, $inc: { attempts: 1 } }, { returnDocument: 'after' });
      assert.ok(run);
      await store.saveDiscovery(run, fixture, at); reports.push(await store.commit(run, at));
    }
    const observations = await store.observations.countDocuments({ profileId: profile._id });
    assert.equal(observations, saved.reviews.length); assert.equal(reports.at(-1).discoveredJobCount, 0); assert.equal(reports.at(-1).newJobCount, 0);
    assert.equal((await store.profile(profile._id)).schedule.enabled, false);
    evidence.push({ employer: saved.employer, profileId: profile._id, observations, reports, networkRequests: 0, schedulesEnabled: false });
  }
  assert.equal(evidence.length, 2); assert.equal(await store.runs.countDocuments({ profileId: { $in: evidence.map(item => item.profileId) }, active: true }), 0);
  await writeFile(resolve(directory, 'saved-pilot-replay.json'), JSON.stringify({ success: true, at: new Date().toISOString(), database: dbName, replayId, networkRequests: 0, evidence,
    label: 'Offline replay of already-fetched public jobs; distinct observations and repeat-report deduplication only. Application database untouched. Fresh profiles in dedicated test database; normal test cleanup may later remove them. No automatic monitoring.' }, null, 2));
  console.log(JSON.stringify({ success: true, database: dbName, employers: evidence.map(({ employer, observations }) => ({ employer, observations })), networkRequests: 0 }));
} finally { await store.close(); }