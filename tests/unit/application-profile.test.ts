import test from 'node:test';
import assert from 'node:assert/strict';
import { APPLICATION_FIELD_NAMES, validateApplicationValues } from '../../packages/talent/src/application.js';

test('application contacts are explicit, bounded, normalized without identity or eligibility inference', () => {
  const draft = { firstName: ' Synthetic ', lastName: '', email: 'contact@example.com', phone: '+1 312-555-0100', website: 'https://portfolio.example.com', linkedin: 'https://www.linkedin.com/in/synthetic' };
  const before = JSON.stringify(draft); const fields = validateApplicationValues(draft);
  assert.equal(fields.firstName, 'Synthetic'); assert.equal(fields.lastName, undefined); assert.equal(JSON.stringify(draft), before);
  assert.deepEqual(APPLICATION_FIELD_NAMES, ['firstName', 'lastName', 'email', 'phone', 'city', 'region', 'country', 'postalCode', 'website', 'linkedin']);
});
test('application contacts reject unsupported sensitive fields, control characters and unsafe URLs', () => {
  for (const fields of [null, [], {}, { firstName: '' }, { firstName: 1 }, { firstName: 'x'.repeat(101) }, { city: 'a\u0000b' }, { city: 'a\nb' }, { email: 'bad' }, { email: 'a@b.com b@c.com' }, { phone: '123' }, { phone: '1234567<script>' },
    { website: 'javascript:alert(1)' }, { website: 'http://example.com' }, { website: 'https://user:secret@example.com' }, { linkedin: 'https://linkedin.com.attacker.example/in/user' }, { workAuthorization: 'yes' }, { password: 'secret' }, { __proto__: null, constructor: 'bad' }]) assert.throws(() => validateApplicationValues(fields));
  assert.throws(() => validateApplicationValues(JSON.parse('{"__proto__":"polluted"}')));
});