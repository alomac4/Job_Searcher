import test from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_PAGE_BYTES, reportId, wholeRecordPage } from '../../packages/storage/src/owner-reports.js';

test('owner record pages count serialized UTF-8, keep complete records and resume at last emitted ID', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ _id: `row-${i}`, text: '界'.repeat(100000) }));
  const first = wholeRecordPage(rows, 20); assert.equal(first.rows.length, 5); assert.equal(first.nextCursor, 'row-4');
  assert.ok(first.rows.every(row => row.text.length === 100000)); assert.ok(Buffer.byteLength(JSON.stringify(first)) <= OWNER_PAGE_BYTES);
  assert.equal(wholeRecordPage(rows.slice(5), 20).rows[0]?._id, 'row-5');
});
test('owner record pages explicitly reject oversize metadata/record and do not invent a final cursor', () => {
  assert.throws(() => wholeRecordPage([{ _id: 'large', text: 'x'.repeat(OWNER_PAGE_BYTES) }], 20), /nothing was truncated/);
  assert.throws(() => wholeRecordPage([], 20, OWNER_PAGE_BYTES, { label: 'x'.repeat(OWNER_PAGE_BYTES) }), /metadata/);
  const rows = Array.from({ length: 20 }, (_, i) => ({ _id: String(i) })); assert.equal(wholeRecordPage(rows, 20).nextCursor, null);
  assert.equal(wholeRecordPage([...rows, { _id: '21' }], 20).nextCursor, '19'); assert.deepEqual(wholeRecordPage([], 20), { rows: [], nextCursor: null });
});
test('owner cursor syntax supports existing IDs and rejects traversal, query injection, empty or excessive values', () => {
  assert.equal(reportId('historical-ready-report'), 'historical-ready-report');
  for (const value of ['', '../report', 'a?after=x', 'a.b', 'x'.repeat(129)]) assert.throws(() => reportId(value), /Invalid/);
});