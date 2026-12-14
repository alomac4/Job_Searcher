import { InputError, instant, type Schedule } from './index.js';

/** Daily local slots. Nonexistent slots are skipped; folds run once at the earliest instant. */
export function wallClockNext(schedule: Schedule, now: string): string | null {
  const wall = schedule.wallClock;
  if (!wall || schedule.intervalMinutes !== null || !wall.times.length || wall.times.length > 24
    || new Set(wall.times).size !== wall.times.length || wall.times.some(time => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new InputError('Choose unique daily HH:mm times and no interval');
  let format: Intl.DateTimeFormat;
  try {
    if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(wall.timezone)) throw new Error();
    format = new Intl.DateTimeFormat('en-CA', { timeZone: wall.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  } catch { throw new InputError('A supported IANA timezone is required'); }
  const reference = instant(now);
  if (reference === null) throw new InputError('Invalid clock');
  if (!schedule.enabled) return null;
  const local = (timestamp: number) => {
    const values = Object.fromEntries(format.formatToParts(timestamp).map(part => [part.type, part.value]));
    return Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute), Number(values.second));
  };
  const start = new Date(local(reference)); start.setUTCHours(0, 0, 0, 0);
  // Include adjacent-day offsets to find both fold candidates without relying on the host TZ.
  for (let day = 0; day < 8; day++) {
    const midnight = start.getTime() + day * 86_400_000;
    const offsets = new Set<number>();
    for (let hour = -36; hour <= 36; hour += 6) {
      const sample = midnight + hour * 3_600_000;
      offsets.add(local(sample) - sample);
    }
    const slots = wall.times.map(time => {
      const [hour, minute] = time.split(':').map(Number);
      const target = midnight + hour! * 3_600_000 + minute! * 60_000;
      const matches = [...offsets].map(offset => target - offset).filter(candidate => local(candidate) === target);
      return matches.length ? Math.min(...matches) : Infinity;
    }).filter(candidate => candidate > reference && Number.isFinite(candidate));
    if (slots.length) return new Date(Math.min(...slots)).toISOString();
  }
  throw new InputError('No wall-clock slot found in the next week');
}