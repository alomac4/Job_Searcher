import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProfile } from '../../packages/domain/src/index.js';
import { approvedDestination } from '../../packages/source-adapters/src/transport.js';
import { NOW, profileInput } from '../helpers.js';
test('browser resource grants are exact, employer-domain-only and exclude ATS/auth/application destinations', () => {
  const input = profileInput(); const source = input.sources[0]!;
  source.live = { adapter: 'browser-html', entryUrl: `${source.origin}/careers`, paths: ['/careers'], resources: ['https://api.acme.example.com/data/jobs.json'] };
  validateProfile(input, NOW); assert.equal(approvedDestination(source, source.live.resources![0]!).hostname, 'api.acme.example.com');
  assert.throws(() => approvedDestination(source, 'https://api.acme.example.com/data/jobs.json?other=1'));
  assert.throws(() => approvedDestination(source, `${source.origin}/careers/application/submit`));
  for (const url of ['https://acme.example.com.evil.com/jobs.json', 'https://evil.example.com/jobs.json', 'https://jobs.lever.co/acme', 'https://acme.example.com/login', 'https://acme.example.com/apply/1', 'http://127.0.0.1/secret']) {
    source.live.resources = [url]; assert.throws(() => validateProfile(input, NOW));
  }
});