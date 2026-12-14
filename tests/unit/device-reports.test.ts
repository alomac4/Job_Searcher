import test from 'node:test';
import assert from 'node:assert/strict';
import { devicePage, DEVICE_PAGE_BYTES } from '../../packages/storage/src/device-reports.js';
test('device pages preserve whole multibyte descriptions and resume at the last emitted record', () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: `job-${i}`, description: '界'.repeat(80000) }));
  const page = devicePage({ label: 'fixture' }, rows, 'jobs', 20) as { jobs: typeof rows; nextCursor: string };
  assert.ok(page.jobs.length > 0 && page.jobs.length < 20); assert.equal(page.nextCursor, page.jobs.at(-1)!.id); assert.ok(Buffer.byteLength(JSON.stringify(page)) <= DEVICE_PAGE_BYTES);
  assert.ok(page.jobs.every(row => row.description === rows[0]!.description));
  const second = devicePage({}, rows.slice(page.jobs.length), 'jobs', 20) as { jobs: typeof rows }; assert.equal(second.jobs[0]!.id, rows[page.jobs.length]!.id);
});
test('oversized records and metadata fail explicitly, while count boundaries never invent a cursor', () => {
  assert.throws(() => devicePage({}, [{ id: 'too-big', description: 'x'.repeat(DEVICE_PAGE_BYTES) }], 'jobs', 20), /no record was truncated/);
  assert.throws(() => devicePage({ label: 'x'.repeat(DEVICE_PAGE_BYTES) }, [], 'jobs', 20), /metadata/);
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: `id-${i}` }));
  assert.equal(devicePage({}, rows.slice(0,20), 'jobs', 20).nextCursor, null); assert.equal(devicePage({}, rows, 'jobs', 20).nextCursor, 'id-19');
  assert.equal(devicePage({}, [], 'jobs', 20).nextCursor, null);
});