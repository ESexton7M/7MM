/**
 * Date helpers.
 *
 * Asana sends two kinds of values: full timestamps ("2026-11-15T21:04:00.000Z")
 * and calendar dates ("2026-11-15", e.g. due_on). `new Date("2026-11-15")`
 * is midnight UTC, which is the previous evening in US time zones, so
 * calendar dates must never go through UTC conversion.
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
export const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n: number) => String(n).padStart(2, '0');

/** Local-time YYYY-MM-DD for a Date. */
export function toLocalDateString(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Formats an Asana timestamp or calendar date as YYYY-MM-DD in the viewer's time zone. */
export function formatDate(value?: string | null): string {
  if (!value) return 'N/A';
  if (DATE_ONLY.test(value)) return value;
  const date = new Date(value);
  return isNaN(date.getTime()) ? 'N/A' : toLocalDateString(date);
}

/** Parses a YYYY-MM-DD value (e.g. from <input type="date">) as a *local* date. */
export function parseLocalDate(value: string, endOfDay = false): Date | null {
  const m = DATE_ONLY.exec(value);
  if (!m) return null;
  const [, y, mo, d] = m;
  return endOfDay
    ? new Date(Number(y), Number(mo) - 1, Number(d), 23, 59, 59, 999)
    : new Date(Number(y), Number(mo) - 1, Number(d));
}

/** Parses an Asana value (timestamp or calendar date) into a Date, or null. */
export function parseAsanaDate(value?: string | null): Date | null {
  if (!value) return null;
  const local = parseLocalDate(value);
  if (local) return local;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

/** "Nov 16, 2026, 10:36 AM" in the viewer's locale/time zone. */
export function formatDateTime(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
