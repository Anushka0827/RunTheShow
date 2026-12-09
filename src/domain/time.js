/** Small, pure date/time helpers. All dates are ISO "YYYY-MM-DD" and handled in UTC to avoid DST drift. */

const MS_PER_DAY = 86_400_000;

export function parseISODate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  const valid = date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return valid ? date : null;
}

export function toISODate(date) {
  return date.toISOString().slice(0, 10);
}

export function daysBetween(fromISO, toISO) {
  const a = parseISODate(fromISO);
  const b = parseISODate(toISO);
  if (!a || !b) return NaN;
  return Math.round((b - a) / MS_PER_DAY);
}

export function addDays(iso, days) {
  const d = parseISODate(iso);
  return toISODate(new Date(d.getTime() + days * MS_PER_DAY));
}

export function parseHHMM(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes since midnight (may be negative or >1440) -> "HH:MM" wrapped to a 24h clock. */
export function formatMinutes(total) {
  const wrapped = ((Math.round(total) % 1440) + 1440) % 1440;
  const h = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const m = String(wrapped % 60).padStart(2, '0');
  return `${h}:${m}`;
}
