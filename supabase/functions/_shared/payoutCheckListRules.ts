// Pure rules for send-payout-check-list (no Deno, no network), so vitest can
// pin them: the 11 AM Wednesday send date and the "no pay detail" note.
// Tests: src/lib/__tests__/payoutCheckListNoPay.test.js.

// Pacific calendar date (YYYY-MM-DD) — never a UTC slice (CLAUDE.md §3.10).
export function laDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "01";
  return `${g("year")}-${g("month")}-${g("day")}`;
}
export const SEND_HOUR_PT = 11;
export function laHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23",
  }).format(d));
}
function weekdayISO(iso: string): number { // 0 = Sunday … 6 = Saturday
  const [Y, M, D] = iso.split("-").map(Number);
  return new Date(Date.UTC(Y, M - 1, D)).getUTCDay();
}
// The day the scheduled list goes out for a payout on payDate: the Wednesday of
// the payout's Monday–Sunday week (Fri 1/15 -> Wed 1/13; Thu 12/31 -> Wed
// 12/30). If that Wednesday is not BEFORE the payout (a Mon/Tue/Wed payout),
// the weekday before the payout instead, so there is always a day to cut checks.
export function sendDateFor(payDate: string): string {
  const dow = weekdayISO(payDate);
  const mondayOffset = (dow + 6) % 7; // days since Monday
  const wednesday = addDaysISO(payDate, 2 - mondayOffset);
  if (wednesday < payDate) return wednesday;
  let d = addDaysISO(payDate, -1);
  while (weekdayISO(d) === 0 || weekdayISO(d) === 6) d = addDaysISO(d, -1);
  return d;
}
export function addDaysISO(iso: string, days: number): string {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

// The database note can say "Gross X less advance recovery Y" and "Net includes
// +Z adjustment". Keep only the "check 1 of 2 (also <LLC>)" part.
export function checkNote(r: { checks_for_worker?: number; check_index?: number; other_llcs?: string | null }): string {
  const n = Number(r.checks_for_worker || 0);
  if (n <= 1) return "";
  return `PAPERCLIP: check ${r.check_index} of ${n}` + (r.other_llcs ? ` (also ${r.other_llcs})` : "") + ".";
}

