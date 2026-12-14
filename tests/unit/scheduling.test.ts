import test from 'node:test';
import assert from 'node:assert/strict';
import { intervalNext, eligibility, type Schedule } from '../../packages/domain/src/index.js';
import { listing, NOW, profile } from '../helpers.js';

const schedule = (timezone: string, times: string[], enabled = true): Schedule => ({ enabled, intervalMinutes: null, wallClock: { timezone, times } });
test('daily slots are sorted by next instant, independent of host timezone', () => {
  assert.equal(intervalNext(schedule('America/Chicago', ['18:30', '08:00']), NOW), '2026-10-25T23:30:00.000Z');
  assert.equal(intervalNext(schedule('Asia/Kolkata', ['09:00']), NOW), '2026-10-26T03:30:00.000Z');
});
test('spring DST gap skips a nonexistent slot rather than shifting user-selected time', () => {
  assert.equal(intervalNext(schedule('America/New_York', ['02:30']), '2026-03-08T05:00:00.000Z'), '2026-03-09T06:30:00.000Z');
});
test('autumn DST repeated slot runs only at its first occurrence', () => {
  const input = schedule('America/New_York', ['01:30']);
  assert.equal(intervalNext(input, '2026-11-01T04:00:00.000Z'), '2026-11-01T05:30:00.000Z');
  assert.equal(intervalNext(input, '2026-11-01T05:30:00.000Z'), '2026-11-02T06:30:00.000Z');
  assert.equal(intervalNext(input, '2026-11-01T06:00:00.000Z'), '2026-11-02T06:30:00.000Z');
});
test('half-hour DST fold obeys once-per-local-slot rule', () => {
  const input = schedule('Australia/Lord_Howe', ['01:45']);
  assert.equal(intervalNext(input, '2026-04-04T13:00:00.000Z'), '2026-04-04T14:45:00.000Z');
  assert.equal(intervalNext(input, '2026-04-04T14:45:00.000Z'), '2026-04-05T15:15:00.000Z');
});
test('paused daily schedule stays manual; changing slots never changes freshness', () => {
  assert.equal(intervalNext(schedule('UTC', ['09:00'], false), NOW), null);
  const p = profile(); const initial = eligibility(p, listing(), NOW);
  p.schedule = schedule('Asia/Tokyo', ['09:00']); assert.equal(eligibility(p, listing(), NOW), initial);
});
test('invalid timezone, times, mixed interval/daily and duplicate slots are rejected even when paused', () => {
  for (const input of [schedule('Not/AZone', ['09:00']), schedule('UTC', ['24:00']), schedule('UTC', []), schedule('UTC', ['09:00', '09:00']),
    schedule('+05:00', ['09:00']), { ...schedule('UTC', ['09:00']), intervalMinutes: 15 }]) assert.throws(() => intervalNext(input, NOW));
});