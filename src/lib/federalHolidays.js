// US federal banking (Federal Reserve) holidays — the client mirror of the SQL
// helpers in 20260910190000_payout_check_list.sql. It answers one question for
// the payout screen: is this pay_date a day banks are closed, so live checks
// can't be cashed and ACH won't settle? We FLAG such a date; we never move it.
//
// Federal Reserve observance:
//   • a fixed-date holiday on SUNDAY is observed the following Monday;
//   • on SATURDAY the Fed does NOT close (banks open the preceding Friday), so
//     there is no bank holiday for a Saturday date or its Friday.
// Floating Monday/Thursday holidays already sit on a weekday.
//
// Dates are handled as 'YYYY-MM-DD' strings in UTC so there is no timezone drift
// (these are calendar dates, not instants).

function ymd(y, m, d) {
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  return `${y}-${mm}-${dd}`;
}
// Day of week for a 'YYYY-MM-DD' date, 0=Sun..6=Sat, computed in UTC.
function dow(iso) {
  const [Y, M, D] = iso.split("-").map(Number);
  return new Date(Date.UTC(Y, M - 1, D)).getUTCDay();
}
function addDays(iso, n) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + n));
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
// The Fed closure date for a fixed-date holiday, or null (fell on Saturday).
function fixedClosure(year, month, day) {
  const iso = ymd(year, month, day);
  const w = dow(iso);
  if (w === 0) return addDays(iso, 1); // Sunday -> Monday
  if (w === 6) return null;            // Saturday -> no closure
  return iso;
}
// The n-th `weekday` (0=Sun..6=Sat) of a month.
function nthWeekday(year, month, weekday, n) {
  const first = ymd(year, month, 1);
  const shift = (weekday - dow(first) + 7) % 7;
  return addDays(first, shift + (n - 1) * 7);
}
// The last `weekday` of a month.
function lastWeekday(year, month, weekday) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(); // day 0 of next month
  const iso = ymd(year, month, lastDay);
  const back = (dow(iso) - weekday + 7) % 7;
  return addDays(iso, -back);
}

/**
 * The US federal banking-holiday name for a 'YYYY-MM-DD' date, or null.
 */
export function federalBankingHolidayName(iso) {
  if (!iso || typeof iso !== "string") return null;
  const year = Number(iso.slice(0, 4));
  const checks = [
    [fixedClosure(year, 1, 1), "New Year's Day"],
    [nthWeekday(year, 1, 1, 3), "Birthday of Martin Luther King, Jr."],
    [nthWeekday(year, 2, 1, 3), "Washington's Birthday"],
    [lastWeekday(year, 5, 1), "Memorial Day"],
    [fixedClosure(year, 6, 19), "Juneteenth National Independence Day"],
    [fixedClosure(year, 7, 4), "Independence Day"],
    [nthWeekday(year, 9, 1, 1), "Labor Day"],
    [nthWeekday(year, 10, 1, 2), "Columbus Day"],
    [fixedClosure(year, 11, 11), "Veterans Day"],
    [nthWeekday(year, 11, 4, 4), "Thanksgiving Day"],
    [fixedClosure(year, 12, 25), "Christmas Day"],
  ];
  for (const [d, name] of checks) if (d === iso) return name;
  return null;
}

export function isFederalBankingHoliday(iso) {
  return federalBankingHolidayName(iso) !== null;
}

/**
 * Is the loaded pay schedule running out? True when the last known pay_date is
 * within `withinDays` of today (or already past), so the UI can warn that new
 * periods must be loaded before the automation silently stops.
 * @param {string} lastPayDateISO the max pay_date in pay_period
 * @param {string} todayISO today's Pacific date (YYYY-MM-DD)
 */
export function payScheduleRunningOut(lastPayDateISO, todayISO, withinDays = 28) {
  if (!lastPayDateISO || !todayISO) return false;
  const a = Date.parse(`${lastPayDateISO}T00:00:00Z`);
  const b = Date.parse(`${todayISO}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return Math.round((a - b) / 86400000) <= withinDays;
}
