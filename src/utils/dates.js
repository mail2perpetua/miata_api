import { env } from '../config/env.js';

const dayFmt = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A calendar date for messages: 'YYYY-MM-DD' → '4 Oct 2026'. */
export const formatDay = (isoDate) => dayFmt.format(new Date(`${isoDate}T00:00:00Z`));

/** The calendar date of an instant in APP_TIMEZONE as 'YYYY-MM-DD'. */
export const calendarDate = (instant) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: env.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));

/** Today's calendar date in APP_TIMEZONE as 'YYYY-MM-DD'. */
export const today = () => calendarDate(Date.now());

/** ISO weekday of a 'YYYY-MM-DD': 1 = Monday … 7 = Sunday. */
export const isoWeekday = (isoDate) => ((new Date(`${isoDate}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** How far `timeZone` is ahead of UTC at the instant `ms`, in milliseconds. */
function zoneOffset(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant of a wall-clock date and time ('YYYY-MM-DD', 'HH:MM' or 'HH:MM:SS') in `timeZone`, as an ISO string. A time
 * skipped when clocks go forward moves forward with them; a time repeated when clocks go back is the first of the two.
 */
export function zonedInstant(isoDate, time, timeZone = env.timeZone) {
  const [y, mo, d] = isoDate.split('-').map(Number);
  const [h, mi, s = 0] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  // The zone's offsets a day either side: equal except around a daylight-saving change.
  const before = zoneOffset(wall - 86_400_000, timeZone);
  const after = zoneOffset(wall + 86_400_000, timeZone);
  const valid = [wall - before, wall - after].filter((ms, i) => zoneOffset(ms, timeZone) === (i ? after : before));
  return new Date(valid.length ? Math.min(...valid) : wall - before).toISOString();
}

/**
 * The instant to store for a recorded event (joining, completion) an admin dates `isoDate`: the `current` instant when it
 * is already on that day (its time is kept), now when the day is today, else midday of that day in APP_TIMEZONE (so it
 * reads as that day everywhere).
 */
export function instantOnDay(isoDate, current = null) {
  if (current && calendarDate(current) === isoDate) return new Date(current).toISOString();
  if (isoDate === today()) return new Date().toISOString();
  return zonedInstant(isoDate, '12:00');
}

/** 'YYYY-MM-DD' plus `days` calendar days. */
export function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Calendar days from one 'YYYY-MM-DD' to another (negative when `to` is earlier). */
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Programme weeks from a start to an end date inclusive (week 1 begins on the start date): 19 Oct 2026 – 18 Apr 2027 → 26. */
export const weeksInRange = (start, end) => Math.ceil((daysBetween(start, end) + 1) / 7);
