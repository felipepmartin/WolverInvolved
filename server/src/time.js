/*
 * Ann Arbor (America/Detroit) time helpers. Times are stored in UTC; everything shown to people or passed to Maizy's
 * tools is Ann Arbor local time.
 */

export const TIME_ZONE = 'America/Detroit';

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  weekday: 'short',
});

function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Wall-clock parts of `v` in Ann Arbor. */
export function localParts(v) {
  const d = toDate(v);
  if (!d) return null;
  const p = Object.fromEntries(partsFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: p.weekday,
  };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');

function clock(p) {
  const h = p.hour % 12 || 12;
  return `${h}:${pad(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'}`;
}

/** "Mon, Jan 11 at 7:00 PM – 8:30 PM" */
export function eventTime(start, end) {
  const s = localParts(start);
  if (!s) return '';
  const e = localParts(end);
  return `${s.weekday}, ${MONTHS[s.month - 1].slice(0, 3)} ${s.day} at ${clock(s)}${e ? ' – ' + clock(e) : ''}`;
}

/** "Tue, Dec 15 at 7:00 PM" */
export function niceDate(v) {
  const s = localParts(v);
  return s ? `${s.weekday}, ${MONTHS[s.month - 1].slice(0, 3)} ${s.day} at ${clock(s)}` : '';
}

/** "January 11, 2027" */
export function longDate(v) {
  const s = localParts(v);
  return s ? `${MONTHS[s.month - 1]} ${s.day}, ${s.year}` : '';
}

/** "2026-12-15T19:00 (Tue)": the part before the space can be passed back to Maizy's tools. */
export function localText(v) {
  const s = localParts(v);
  return s ? `${s.year}-${pad(s.month)}-${pad(s.day)}T${pad(s.hour)}:${pad(s.minute)} (${s.weekday})` : null;
}

/** "Saturday, December 20, 2026" for today in Ann Arbor. */
export function todayText() {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: '2-digit',
  }).format(new Date());
}

/** Milliseconds Ann Arbor is ahead of UTC at instant `ms` (negative: it's behind). */
function offsetAt(ms) {
  const p = localParts(new Date(ms));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * A tool's Ann Arbor time ("2026-12-15T19:00", optionally followed by " (Tue)", or with an explicit offset) as a UTC
 * Date, or null when empty. A date alone means midnight, or 23:59 with `endOfDay` (deadlines).
 */
export function parseLocal(value, label, endOfDay = false) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const text = String(value).trim().split(' ')[0];
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(text)) {
    const d = new Date(text);
    if (Number.isNaN(d.getTime())) throw new Error(`${label} must be an Ann Arbor time like 2026-12-15T19:00.`);
    return d;
  }
  const m = text.match(/^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?)?$/);
  if (!m) throw new Error(`${label} must be an Ann Arbor time like 2026-12-15T19:00.`);
  const [, y, mo, d] = m.map(Number);
  let h = m[4] !== undefined ? Number(m[4]) : 0;
  let mi = m[5] !== undefined ? Number(m[5]) : 0;
  if (m[4] === undefined && endOfDay) {
    h = 23;
    mi = 59;
  }
  const wall = Date.UTC(y, mo - 1, d, h, mi, m[6] ? Number(m[6]) : 0);
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc); // settle across a DST change
  return new Date(utc);
}

export function ts(v) {
  const d = toDate(v);
  return d ? d.getTime() : null;
}
