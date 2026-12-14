import test from 'node:test';
import assert from 'node:assert/strict';
import { jobTitleQuery } from '../../packages/storage/src/job-query.js';

test('title query trims bounded literal input without regex semantics or controls', () => {
  assert.deepEqual(jobTitleQuery('   '), { query: '', filter: {} });
  for (const title of ['C++ [remote] (.*)', '工程師😀', '^$|a?\\b']) {
    const result = jobTitleQuery(` ${title} `); assert.equal(result.query, title);
    const regex = new RegExp(result.filter['listing.title']!.$regex, 'i'); assert.equal(regex.test(`prefix ${title} suffix`), true); assert.equal(regex.test('unrelated'), false);
  }
  for (const title of ['a'.repeat(101), 'bad\nquery', '\u0000', '\u007f']) assert.throws(() => jobTitleQuery(title), /100 printable/);
});