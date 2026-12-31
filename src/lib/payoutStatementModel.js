// ── 1099 Payout Statements: view model ──────────────────────────────────────
// Pure functions, no fetching and no writes. Input: one person's
// contractor_payment rows plus the llc, pay_period and timecard rows around
// them. Output: one statement per paying company (llc_id) — never two
// companies on one statement — and the review lists staff must see first.
//
// Rules (see docs/PAYMENT_1099_ARCHITECTURE.md for the ledger itself):
//   • status = 'voided' never appears.
//   • Amount = what was paid before any loan / advance installment came out:
//     net_amount + loan_deduction (2026-12-22). The deduction itself and the
//     net-after-advance are never shown. Same rule as form_1099_report_rows,
//     so a statement and the 1099 report agree. Not `gross`: gross is
//     days x rate and misses extra pay added at payout time.
//   • Only taxable_1099 rows count toward the total. Others still show, marked.
//   • Two payments for the same period stay two rows. Nothing is merged.
//   • Payout Date = pay_period.pay_date for the row's period; Payment Issued =
//     contractor_payment.pay_date. Period Covered = the pay_period's dates; a
//     row whose own period disagrees is listed in `mismatches`.
//   • Possible double entries are listed in `duplicates` and are only dropped
//     when staff pick "Exclude this row" for that pair.
//   • Timecard money (the duplicate check, the scheduled row) uses each
//     timecard's `rate`, which the caller resolves through
//     public.payout_rate_at_home() for that (staff, home) — the one place a pay
//     rate is resolved (docs/PAYMENT_1099_ARCHITECTURE.md §12 rule 10). Never
//     staff.pay_rate on its own.

import { getStatementTemplate, NO_TEMPLATE_MESSAGE, NO_EIN_MESSAGE } from "@/lib/payoutStatementTemplates";

export const SOURCE_CHECK_REGISTER_BACKFILL = "check_register_backfill";
const COUNTED_TIMECARD_STATUSES = new Set(["approved", "paid"]);
const DUPLICATE_WINDOW_DAYS = 3;
const PARENT_NAME_RE = /sacramento senior care/i;

// ── dates (plain YYYY-MM-DD strings, compared as UTC days) ──────────────────
const DAY_MS = 86400000;
const toDay = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY_MS;
const pad2 = (n) => String(n).padStart(2, "0");
const fromDay = (n) => {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
const yearOf = (s) => Number(String(s).slice(0, 4));
const dow = (s) => new Date(toDay(s) * DAY_MS).getUTCDay();

function nthWeekday(year, month, weekday, n) {
  // month 1-12, weekday 0=Sun; n >= 1, or -1 for the last one.
  if (n > 0) {
    const first = toDay(`${year}-${String(month).padStart(2, "0")}-01`);
    const offset = (weekday - new Date(first * DAY_MS).getUTCDay() + 7) % 7;
    return fromDay(first + offset + (n - 1) * 7);
  }
  const nextFirst = month === 12 ? toDay(`${year + 1}-01-01`) : toDay(`${year}-${String(month + 1).padStart(2, "0")}-01`);
  const last = nextFirst - 1;
  const back = (new Date(last * DAY_MS).getUTCDay() - weekday + 7) % 7;
  return fromDay(last - back);
}

/**
 * US bank holidays (Federal Reserve schedule) for a year, as date → name.
 * A fixed-date holiday on Sunday is observed Monday; on Saturday the banks
 * stay open the Friday before, so nothing is observed.
 */
export function usBankHolidays(year) {
  const out = new Map();
  const fixed = (md, name) => {
    let d = `${year}-${md}`;
    if (dow(d) === 0) d = fromDay(toDay(d) + 1);
    if (dow(d) !== 6) out.set(d, name);
  };
  fixed("01-01", "New Year's Day");
  out.set(nthWeekday(year, 1, 1, 3), "Martin Luther King Jr. Day");
  out.set(nthWeekday(year, 2, 1, 3), "Presidents Day");
  out.set(nthWeekday(year, 5, 1, -1), "Memorial Day");
  fixed("06-19", "Juneteenth");
  fixed("07-04", "Independence Day");
  out.set(nthWeekday(year, 9, 1, 1), "Labor Day");
  out.set(nthWeekday(year, 10, 1, 2), "Columbus Day");
  fixed("11-11", "Veterans Day");
  out.set(nthWeekday(year, 11, 4, 4), "Thanksgiving Day");
  fixed("12-25", "Christmas Day");
  return out;
}

/** Weekend / bank-holiday reason for a date, or null. */
export function nonBusinessDayReason(date) {
  const d = dow(date);
  if (d === 0) return "Sunday";
  if (d === 6) return "Saturday";
  return usBankHolidays(yearOf(date)).get(date) || null;
}

// ── people ──────────────────────────────────────────────────────────────────
const SERVICES_BY_ROLE = {
  caregiver: "Caregiving services",
  stationed_administrator: "Care home administration services",
  roaming_administrator: "Care home administration services",
  administrator_overseer: "Care home administration oversight services",
  care_home_director: "Care home management services",
  home_director: "Care home management services",
  licensee: "Care home services",
};

/** Plain-words services description from staff.role. */
export function servicesDescription(role) {
  return SERVICES_BY_ROLE[role] || "Contracted services";
}

/**
 * Payer block: legal name always in full, DBA when set, EIN. Nothing else.
 * Owner decision 2026-10-31: no address, ever, on any statement.
 */
export function payerOf(llc) {
  const legalName = String(llc?.name || "").trim();
  const dba = String(llc?.dba_name || "").trim();
  return {
    displayName: dba || legalName,
    legalName,
    dba: dba || null,
    ein: String(llc?.ein || "").trim() || null,
  };
}

// ── range ───────────────────────────────────────────────────────────────────
/**
 * Resolve the picked range. mode 'period' (a pay_period id), 'range' (from/to,
 * one calendar year) or 'ytd' (tax year; through today for the current year).
 */
export function resolveRange(range, payPeriods, today) {
  if (range?.mode === "period") {
    const pp = payPeriods.find((p) => p.id === range.payPeriodId);
    if (!pp) return { error: "Pick a pay period." };
    return { mode: "period", payPeriod: pp, from: pp.period_start, to: pp.period_end, taxYear: yearOf(pp.pay_date) };
  }
  if (range?.mode === "range") {
    const { from, to } = range;
    if (!from || !to) return { error: "Pick a start and end date." };
    if (from > to) return { error: "The start date is after the end date." };
    if (yearOf(from) !== yearOf(to)) return { error: "A custom range must stay inside one tax year." };
    return { mode: "range", from, to, taxYear: yearOf(to) };
  }
  const year = Number(range?.year);
  if (!year) return { error: "Pick a tax year." };
  const end = `${year}-12-31`;
  return { mode: "ytd", from: `${year}-01-01`, to: today && today < end ? today : end, taxYear: year };
}

// ── pay-period matching ─────────────────────────────────────────────────────
/** The pay_period a payment belongs to, and why it was matched that way. */
/**
 * Pay periods the "Single pay period" picker offers, newest first: every
 * period that has started by `today` (Pacific date string). Future periods
 * have no payouts yet, so they are left out of the list. The model itself
 * still gets every pay_period row (the scheduled-payout row needs them).
 */
export function pickablePayPeriods(payPeriods, today) {
  return [...(payPeriods || [])]
    .filter((p) => p.period_start && p.period_start <= today)
    .sort((a, b) => (a.period_start < b.period_start ? 1 : -1));
}

/**
 * The period the picker starts on: the newest one whose pay date has come
 * (today or earlier), so it is the latest period that can have been paid.
 * Falls back to the newest started period, then null.
 */
export function defaultPayPeriodId(payPeriods, today) {
  const list = pickablePayPeriods(payPeriods, today);
  const paid = list.find((p) => p.pay_date && p.pay_date <= today);
  return (paid || list[0] || null)?.id ?? null;
}

export function matchPayPeriod(payment, payPeriods) {
  const within = (d) => payPeriods.find((p) => p.period_start <= d && d <= p.period_end);
  if (payment.period_start) {
    const pp = within(payment.period_start);
    if (pp) return { pp, how: "period" };
  }
  if (payment.period_end) {
    const pp = within(payment.period_end);
    if (pp) return { pp, how: "period" };
  }
  // No usable period on the payment: the pay period whose pay date is nearest
  // the date the money went out, within two weeks.
  const issued = toDay(payment.pay_date);
  let best = null;
  for (const p of payPeriods) {
    const gap = Math.abs(toDay(p.pay_date) - issued);
    if (gap <= 14 && (!best || gap < best.gap)) best = { p, gap };
  }
  return best ? { pp: best.p, how: "pay_date" } : { pp: null, how: "none" };
}

export const amountOf = (p) => Number(p.net_amount ?? 0) + Number(p.loan_deduction ?? 0);
const cents = (n) => Math.round(Number(n || 0) * 100);

// Days, money (pay_days × that home's rate), whether any counted day had no
// rate, and the latest work_date with pay_days > 0, for one company's
// timecards in [start, end].
function timecardSum(timecards, llcId, start, end, statuses) {
  let days = 0; let totalCents = 0; let missingRate = false; let latest = null; const rates = new Set();
  for (const t of timecards) {
    if (t.llc_id !== llcId || !statuses.has(t.status)) continue;
    if (t.work_date < start || t.work_date > end) continue;
    const d = Number(t.pay_days || 0);
    days += d;
    if (d > 0 && (!latest || t.work_date > latest)) latest = t.work_date;
    if (t.rate == null) { if (d > 0) missingRate = true; continue; }
    totalCents += cents(d * Number(t.rate));
    rates.add(Number(t.rate));
  }
  return { days, total: totalCents / 100, missingRate, rates: [...rates], latest };
}

/** Stable key for a flagged pair (the check-register row first). */
export const pairKey = (a, b) => `${a.id}|${b.id}`;

/**
 * Possible double entries: same company, same amount, paid within 3 days, one
 * row from the check-register backfill and the other from any other source,
 * AND the timecards for that period only add up to one payment (less than the
 * two amounts together). Each pair names the check-register row as the one
 * staff may exclude.
 */
export function findPossibleDuplicates(payments, payPeriods, timecards) {
  const live = payments.filter((p) => p.status !== "voided");
  const pairs = [];
  for (const a of live) {
    if (a.source !== SOURCE_CHECK_REGISTER_BACKFILL) continue;
    for (const b of live) {
      if (b === a || b.source === SOURCE_CHECK_REGISTER_BACKFILL) continue;
      if (b.llc_id !== a.llc_id || cents(amountOf(a)) !== cents(amountOf(b))) continue;
      if (Math.abs(toDay(a.pay_date) - toDay(b.pay_date)) > DUPLICATE_WINDOW_DAYS) continue;
      const { pp } = matchPayPeriod(b.period_start ? b : a, payPeriods);
      const start = pp?.period_start || b.period_start || a.period_start;
      const end = pp?.period_end || b.period_end || a.period_end;
      const tc = start && end
        ? timecardSum(timecards, a.llc_id, start, end, COUNTED_TIMECARD_STATUSES)
        : { days: 0, total: 0 };
      const days = tc.days;
      const timecardTotal = tc.total;
      if (cents(timecardTotal) >= cents(amountOf(a)) + cents(amountOf(b))) continue; // timecards cover both
      pairs.push({
        key: pairKey(a, b),
        llcId: a.llc_id,
        amount: amountOf(a),
        suspect: a,   // the check-register backfill row — the one "Exclude" drops
        other: b,
        periodStart: start || null,
        periodEnd: end || null,
        timecardDays: days,
        timecardTotal,
      });
    }
  }
  return pairs;
}

/**
 * Build every statement for one person.
 *
 * @param {object} args
 * @param {{name:string, role?:string|null}} args.person
 * @param {object[]} args.payments      contractor_payment rows for the person (any range)
 * @param {object[]} args.llcs          llc rows
 * @param {object[]} args.payPeriods    every pay_period row
 * @param {object[]} args.timecards     the person's timecards: {work_date, status, pay_days, llc_id,
 *                                      rate} — rate from payout_rate_at_home() for that home
 * @param {object}   args.range         see resolveRange
 * @param {string}   args.today         YYYY-MM-DD, Pacific (todayLA())
 * @param {boolean}  args.includeScheduled
 * @param {Object<string,'include'|'exclude'>} args.duplicateDecisions keyed by pairKey
 */
export function buildPayoutStatements({
  person, payments = [], llcs = [], payPeriods = [], timecards = [],
  range, today, includeScheduled = false, duplicateDecisions = {},
}) {
  const periods = [...payPeriods].sort((a, b) => (a.period_start < b.period_start ? -1 : 1));
  const resolved = resolveRange(range, periods, today);
  if (resolved.error) return { error: resolved.error };
  const { from, to, taxYear } = resolved;

  const live = payments.filter((p) => p.status !== "voided");
  const matched = new Map(live.map((p) => [p.id, matchPayPeriod(p, periods)]));
  const inRange = (p) => resolved.mode === "period"
    ? matched.get(p.id)?.pp?.id === resolved.payPeriod.id
    : p.pay_date >= from && p.pay_date <= to;

  // Duplicate guard: pairs with at least one row in this statement's range.
  const duplicates = findPossibleDuplicates(live, periods, timecards)
    .filter((d) => inRange(d.suspect) || inRange(d.other))
    .map((d) => ({ ...d, decision: duplicateDecisions[d.key] || null }));
  const excluded = new Set(duplicates.filter((d) => d.decision === "exclude").map((d) => d.suspect.id));

  const llcById = new Map(llcs.map((l) => [l.llc_id, l]));
  const mismatches = [];
  const byLlc = new Map();
  for (const p of live) {
    if (!inRange(p) || excluded.has(p.id)) continue;
    const { pp, how } = matched.get(p.id);
    const payer = payerOf(llcById.get(p.llc_id));
    if (!pp) {
      mismatches.push({ paymentId: p.id, company: payer.displayName, issued: p.pay_date, amount: amountOf(p), rowPeriod: [p.period_start, p.period_end], payPeriod: null, reason: "No pay period on file for this payment; its own period is shown and Payout Date is blank." });
    } else if (how === "pay_date") {
      mismatches.push({ paymentId: p.id, company: payer.displayName, issued: p.pay_date, amount: amountOf(p), rowPeriod: [p.period_start, p.period_end], payPeriod: [pp.period_start, pp.period_end], reason: "Payment has no period; matched to the pay period with the nearest pay date." });
    } else if (p.period_start !== pp.period_start || p.period_end !== pp.period_end) {
      mismatches.push({ paymentId: p.id, company: payer.displayName, issued: p.pay_date, amount: amountOf(p), rowPeriod: [p.period_start, p.period_end], payPeriod: [pp.period_start, pp.period_end], reason: "Payment's own period differs from the pay period; the pay period is shown." });
    }
    const row = {
      id: p.id,
      payoutDate: pp?.pay_date || null,
      issued: p.pay_date,
      periodStart: pp ? pp.period_start : p.period_start || null,
      periodEnd: pp ? pp.period_end : p.period_end || null,
      days: p.days == null ? null : Number(p.days),
      rate: p.rate == null ? null : Number(p.rate),
      amount: amountOf(p),
      taxable: p.taxable_1099 === true,
      payPeriodId: pp?.id || null,
    };
    if (!byLlc.has(p.llc_id)) byLlc.set(p.llc_id, []);
    byLlc.get(p.llc_id).push(row);
  }

  const calendar = periods
    .filter((p) => yearOf(p.pay_date) === taxYear)
    .sort((a, b) => (a.pay_date < b.pay_date ? -1 : 1))
    .map((p) => ({ payDate: p.pay_date, periodStart: p.period_start, periodEnd: p.period_end }));

  // Every pay_period on file whose pay date is a weekend or bank holiday.
  // Flagged for staff, never moved.
  const holidayFlags = periods
    .map((p) => ({ payDate: p.pay_date, periodStart: p.period_start, periodEnd: p.period_end, reason: nonBusinessDayReason(p.pay_date) }))
    .filter((f) => f.reason);

  const statements = [...byLlc.entries()].map(([llcId, rows]) => {
    const llc = llcById.get(llcId);
    const payer = payerOf(llc);
    const template = getStatementTemplate(llc?.statement_template_id);
    rows.sort((a, b) => {
      const ka = a.payoutDate || a.issued; const kb = b.payoutDate || b.issued;
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.issued < b.issued ? -1 : a.issued > b.issued ? 1 : 0;
    });
    const totalCents = rows.filter((r) => r.taxable).reduce((s, r) => s + cents(r.amount), 0);
    const warnings = [];
    if (!payer.ein) warnings.push(`${payer.displayName}: no EIN on file. ${NO_EIN_MESSAGE}`);
    if (PARENT_NAME_RE.test(payer.displayName)) warnings.push(`${payer.displayName}: the paying company's name contains "Sacramento Senior Care". It is printed as shown.`);
    let scheduled = includeScheduled
      ? scheduledRow({ llcId, live, matched, periods, timecards, today, taxYear })
      : null;
    if (scheduled?.missingRate) {
      warnings.push(`${payer.displayName}: the scheduled payout for ${scheduled.periodStart} – ${scheduled.periodEnd} is left off — a home on those timecards has no pay rate.`);
      scheduled = null;
    }
    return {
      llcId,
      payer,
      templateId: llc?.statement_template_id || null,
      template,
      // No template, or no EIN: the statement is not printed (owner decision
      // 2026-10-19 for the EIN). blockReason is the message staff see.
      blocked: !template || !payer.ein,
      blockReason: !template ? NO_TEMPLATE_MESSAGE : !payer.ein ? NO_EIN_MESSAGE : null,
      rows,
      total: totalCents / 100,
      hasNonTaxable: rows.some((r) => !r.taxable),
      scheduled,
      warnings,
    };
  }).sort((a, b) => a.payer.displayName.localeCompare(b.payer.displayName));

  return {
    taxYear, from, to, mode: resolved.mode, payPeriod: resolved.payPeriod || null,
    statementDate: today,
    statements, duplicates, mismatches, holidayFlags, calendar,
    unresolvedDuplicates: duplicates.filter((d) => !d.decision).length,
  };
}

/**
 * The next unpaid pay period after the last paid row at this company: its pay
 * date, its period, and approved timecard pay_days × each home's rate. Only
 * when that pay date is today or later, inside the tax year, nothing is paid
 * against it yet, and approved days exist. A day with no resolvable rate
 * returns { missingRate: true } instead of a guessed amount. Never counted in
 * the total.
 *
 * Also returned, so the box explains itself (owner decision 2026-10-31):
 * - approvedThrough: the latest work_date among the approved timecards counted
 *   (pay_days > 0, inside the period).
 * - pending: the same company and period's "pending" timecards as
 *   { days, rate (the single rate, else null), amount (null when a home has no
 *   rate) }, or null when there are no pending days. It never decides whether
 *   the row appears, and is never in the amount. "rejected" and "paid" never
 *   count here.
 */
function scheduledRow({ llcId, live, matched, periods, timecards, today, taxYear }) {
  const atLlc = live.filter((p) => p.llc_id === llcId);
  if (atLlc.length === 0) return null;
  let lastEnd = null;
  for (const p of atLlc) {
    const end = matched.get(p.id)?.pp?.period_end || p.period_end;
    if (end && (!lastEnd || end > lastEnd)) lastEnd = end;
  }
  if (!lastEnd) return null;
  const next = periods.find((p) => p.period_start > lastEnd);
  if (!next || next.pay_date < today || yearOf(next.pay_date) !== taxYear) return null;
  if (atLlc.some((p) => matched.get(p.id)?.pp?.id === next.id)) return null;
  const tc = timecardSum(timecards, llcId, next.period_start, next.period_end, new Set(["approved"]));
  if (!(tc.days > 0)) return null;
  const pend = timecardSum(timecards, llcId, next.period_start, next.period_end, new Set(["pending"]));
  const pending = pend.days > 0
    ? { days: pend.days, rate: pend.rates.length === 1 ? pend.rates[0] : null, amount: pend.missingRate ? null : pend.total }
    : null;
  const base = {
    payoutDate: next.pay_date, periodStart: next.period_start, periodEnd: next.period_end, days: tc.days,
    approvedThrough: tc.latest, pending,
  };
  if (tc.missingRate) return { ...base, missingRate: true, rate: null, amount: null };
  return {
    ...base,
    // One rate across the period is shown as the daily rate; mixed home rates show "—".
    rate: tc.rates.length === 1 ? tc.rates[0] : null,
    amount: tc.total,
  };
}
