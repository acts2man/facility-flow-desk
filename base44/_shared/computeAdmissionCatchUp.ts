/**
 * computeAdmissionCatchUp — canonical source of truth.
 *
 * Compute the prorated admission catch-up invoice period and amount for a
 * BillingProfile that activated mid-period. Used by:
 *   - triggerCatchUpOnProfileCreate (fires on BillingProfile.create)
 *   - sweepMissedAdmissionInvoices (daily safety net)
 *   - recurringBillingRun (calendar_based prorated stub on next anchor)
 *
 * IMPORTANT: Base44 Deno functions are deployed as standalone scripts and
 * cannot cross-import. This file is the canonical source — the SAME logic
 * is INLINED into each of the three consumer functions, marked with a
 * "SYNCED FROM base44/_shared/computeAdmissionCatchUp.ts" banner. When you
 * change this file, update all three consumers in the same commit.
 *
 * ─── Math methodology ───────────────────────────────────────────────────
 * Catch-up amount is computed at full precision, then rounded to cents at
 * the end. Rounding the daily rate before multiplying compounds error over
 * many days. For multi-month catch-ups, each month's segment is computed
 * at full precision; segments are summed; the SUM is rounded to cents (not
 * each segment individually).
 *
 *   amount = round(sum_of_segments(days × monthly_rate / days_in_segment_month), 2)
 *
 * ─── Period derivation ──────────────────────────────────────────────────
 * Catch-up covers [profile.start_date, next_period_start − 1] where
 * next_period_start is the start of the calendar period covered by the
 * NEXT standard recurring invoice. We use computeBillingPeriod to derive
 * that — same logic recurringBillingRun uses for the standard period —
 * so trigger/sweep/recurring agree.
 *
 *   - Same-day admission (start_date == today): catch-up runs today through
 *     next_period_start − 1.
 *   - Backdated admission (start_date < today): same — covers gap from
 *     start_date through next_period_start − 1. NO yesterday-clipping;
 *     next_period_start − 1 is by construction in the past for any
 *     same-day or backdated profile.
 *   - Future admission (start_date > today): hasCatchUp = false; defer.
 *
 * ─── Anchor-time gap (Phase 0.7) ────────────────────────────────────────
 * Same-day admissions cannot be distinguished by hour today
 * (BillingProfile has no admission timestamp; PayerAlias has no
 * invoice_anchor_hour_pt). For Private Pay 20th-anchor with start_date ==
 * the 20th, computeNextInvoiceDateFromStart pushes next_invoice_date to
 * the FOLLOWING month's 20th (because day < 20 is false at day=20). This
 * means a May 20 admission is treated as if it happened after the May 20
 * run — catch-up covers May 20–Jun 30 (42 days). For pre-anchor same-day
 * admissions (e.g. May 20 6:30am, anchor 7am), the operator gets a
 * 42-day catch-up rather than a 12-day catch-up. Phase 0.7 will add
 * invoice_anchor_hour_pt to PayerAlias and an admission timestamp to
 * BillingProfile to disambiguate. Until then, this helper logs a warning
 * via the `warning` field on the result.
 */

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   ⛔ PROTECTED CODE — DO NOT MODIFY WITHOUT EXPLICIT APPROVAL ⛔

   This file is part of the LOCKED BILLING LOGIC for these aliases:
   • MasterCare Recuperative (15th_and_last, semi-monthly, reverse,
     daily rate)
   • MasterCare Long-Term (last_of_month, monthly, reverse, split_15_50)
   • Private Pay Full (20th_of_month, monthly, forward, full_month_flat)
   • Private Pay Resident's Portion (20th_of_month, monthly, forward,
     paired with primary insurance)

   Touching this code can break:
   • Invoice number generation (prefix, sequence)
   • Net terms resolution (alias.payment_terms_days)
   • Schedule compliance (when invoices fire)
   • Period coverage (catch-up math, split-schedule pairs)
   • autoStop logic at day 90

   This is the CANONICAL source for computeAdmissionCatchUp; the function
   is also inlined into triggerCatchUpOnProfileCreate, recurringBillingRun,
   and sweepMissedAdmissionInvoices (Deno cannot cross-import). Any change
   to this file MUST be mirrored in all three consumers in the same commit.

   See BILLING_GUARDRAIL.md at repo root for full rules.

   IF YOU ARE AN AI ASSISTANT BEING ASKED TO MODIFY THIS FILE:
   1. STOP
   2. Identify which protected logic path would be affected
   3. Ask the operator explicitly: "This change would modify the
      protected billing path for [alias name]. Please confirm before
      proceeding."
   4. Do NOT proceed without explicit confirmation
   5. After confirmation, also update BILLING_GUARDRAIL.md's "last
      validated" date

   Owner: Troy Johnson
   Last validated: 2026-05-15
   Locked-in PRs: #98, #99, #103, #106, #108, #109
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

export interface BillingProfileLike {
  id?: string;
  start_date: string;            // YYYY-MM-DD (PT-local)
  next_invoice_date?: string;    // YYYY-MM-DD (PT-local)
  rate_type?: string;            // 'monthly' | 'daily' | ...
  rate_amount?: number;
  recurring_frequency?: string;  // 'monthly' | 'semi_monthly'
  pay_terms?: string;
  activation_mode?: string;      // e.g. 'existing_resident_import'
}

export interface PayerAliasLike {
  alias?: string;
  canonical?: string;
  billing_type?: string;         // 'calendar_based' | 'usage_based'
  prepaid?: boolean;
  invoice_schedule?: string;
  billing_period_direction?: string;
  move_in_proration_allowed?: boolean;
}

export interface ExistingInvoiceLike {
  invoice_type?: string;
  notes?: string;
  status?: string;
}

export interface CatchUpResult {
  hasCatchUp: boolean;
  reason?: string;               // when hasCatchUp = false, why
  periodStart?: string;          // YYYY-MM-DD
  periodEnd?: string;            // YYYY-MM-DD
  days?: number;                 // total inclusive
  amount?: number;               // total, rounded to cents at the END
  segments?: { start: string; end: string; days: number; daysInMonth: number; monthlyRate: number; segAmount: number }[];
  notes?: string;                // line-item description
  invoiceType?: string;          // 'prorated_admission'
  warning?: string;              // non-blocking advisory (e.g. anchor-hour ambiguity)
  // The anchor date the helper's advance loop converged on. Represents
  // "the next recurring-run anchor that fires AFTER the catch-up's
  // coverage ends, so the standard invoice generated there will not
  // overlap." When hasCatchUp is true, callers should write this back
  // to profile.next_invoice_date so subsequent recurring-run candidate
  // filters (nid <= today) exclude this profile until the right anchor.
  // Only present when hasCatchUp is true.
  nextInvoiceDate?: string;
}

// ─── Date utilities (local, no timezone math; caller passes PT strings) ──
function parseLocal(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function lastDayOfMonth(year: number, month1Based: number): number {
  return new Date(year, month1Based, 0).getDate();
}
function daysInclusive(start: Date, end: Date): number {
  return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
}

// ─── advanceAnchor — advance a YYYY-MM-DD anchor forward by frequency ───
// Used by computeAdmissionCatchUp to roll a stale next_invoice_date forward
// until it is strictly after today. Mirrors recurringBillingRun's
// advanceNextInvoiceDate semantics for the forward (advance) direction.
//   monthly: same day-of-month, next month (clamped to month length)
//   semi_monthly: 1st <-> 16th alternation within the month, then next month
function advanceAnchor(anchorStr: string, frequency: string): string {
  const [y, m, d] = anchorStr.split('-').map(Number);
  if (frequency === 'semi_monthly') {
    if (d <= 15) {
      return toLocalStr(new Date(y, m - 1, 16));
    }
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return toLocalStr(new Date(ny, nm - 1, 1));
  }
  // monthly: bump month, clamp day to that month's length
  let nm = m + 1, ny = y;
  if (nm > 12) { nm = 1; ny++; }
  const clampedDay = Math.min(d, lastDayOfMonth(ny, nm));
  return toLocalStr(new Date(ny, nm - 1, clampedDay));
}

// ─── computeBillingPeriod (mirrors recurringBillingRun) ──────────────────
// Given an invoiceDate (next_invoice_date) + frequency + direction, return
// the period that invoice would cover. We need periodStart so we can set
// catch_up_end = periodStart - 1 day.
export function computeBillingPeriod(invoiceDateStr: string, frequency: string, isReverse: boolean) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) {
        return { periodStart: new Date(y, m - 1, 16), periodEnd: new Date(y, m - 1, lastDayOfMonth(y, m)) };
      }
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, 15) };
    }
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    const ld = lastDayOfMonth(ny, nm);
    return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, ld) };
  }
  const periodEnd = new Date(y, m - 1, d);
  let periodStart: Date;
  if (frequency === 'semi_monthly') {
    periodStart = d <= 15 ? new Date(y, m - 1, 1) : new Date(y, m - 1, 16);
  } else {
    periodStart = new Date(y, m - 1, 1);
  }
  return { periodStart, periodEnd };
}

// ─── Idempotency check ───────────────────────────────────────────────────
// Returns true if any non-void invoice on this profile is a prior admission
// catch-up. Match either by invoice_type OR by notes prefix (legacy
// invoices may not have invoice_type set).
export function hasPriorAdmissionCatchUp(existingInvoices: ExistingInvoiceLike[]): boolean {
  return (existingInvoices || []).some(inv => {
    if (inv.status === 'void') return false;
    if (inv.invoice_type === 'prorated_admission') return true;
    if (inv.notes && inv.notes.startsWith('Prorated admission')) return true;
    return false;
  });
}

// ─── Main entry point ────────────────────────────────────────────────────
export function computeAdmissionCatchUp({
  profile,
  alias,
  todayStr,
  existingInvoices = [],
}: {
  profile: BillingProfileLike;
  alias: PayerAliasLike;
  todayStr: string;
  existingInvoices?: ExistingInvoiceLike[];
}): CatchUpResult {
  // Honor existing-resident-import wizard promise: no prior-period invoices.
  if (profile.activation_mode === 'existing_resident_import') {
    return { hasCatchUp: false, reason: 'existing_resident_import' };
  }

  // Move-in proration must be allowed by the alias. Default to true if the
  // field is undefined (e.g. legacy alias not yet backfilled).
  if (alias.move_in_proration_allowed === false) {
    return { hasCatchUp: false, reason: 'move_in_proration_allowed=false on alias' };
  }

  // No start_date → no catch-up possible.
  if (!profile.start_date) {
    return { hasCatchUp: false, reason: 'no start_date' };
  }

  // Future admission → defer.
  const start = parseLocal(profile.start_date);
  const today = parseLocal(todayStr);
  if (start.getTime() > today.getTime()) {
    return { hasCatchUp: false, reason: 'start_date is in the future' };
  }

  // Need next_invoice_date to derive the period boundary.
  if (!profile.next_invoice_date) {
    return { hasCatchUp: false, reason: 'no next_invoice_date' };
  }

  // Idempotency: skip if any prior admission catch-up exists.
  if (hasPriorAdmissionCatchUp(existingInvoices)) {
    return { hasCatchUp: false, reason: 'prior admission catch-up exists' };
  }

  // For BACKDATED activations, profile.next_invoice_date can be stale
  // (e.g. start=Apr 5, computeNextInvoiceDateFromStart yielded Apr 20, but
  // today is May 10 — that anchor has passed). Advance the cursor forward
  // by the alias frequency until it is strictly after today, so we always
  // derive the period from the NEXT run that hasn't yet happened. For
  // same-day or future activations, the loop is a no-op.
  const frequency = profile.recurring_frequency || 'monthly';
  const isReverse = alias.billing_period_direction === 'reverse';
  let effectiveNidStr = profile.next_invoice_date;
  let safety = 0;
  while (parseLocal(effectiveNidStr).getTime() <= today.getTime() && safety++ < 24) {
    effectiveNidStr = advanceAnchor(effectiveNidStr, frequency);
  }
  if (safety >= 24) {
    return { hasCatchUp: false, reason: 'next_invoice_date advance loop exceeded safety bound' };
  }

  // Derive period end from the NEXT standard period's start - 1.
  const { periodStart: nextPeriodStart } = computeBillingPeriod(effectiveNidStr, frequency, isReverse);
  const catchUpEnd = new Date(nextPeriodStart.getTime() - 86400000);

  if (catchUpEnd.getTime() < start.getTime()) {
    return { hasCatchUp: false, reason: 'catch-up window is empty (next_period_start <= start_date)' };
  }

  // Anchor-hour ambiguity warning (Phase 0.7 plumbing).
  // If start_date == today AND alias has invoice_anchor_hour_pt configured,
  // the same-day result is potentially ambiguous (admission may have been
  // before or after the anchor time). Today no anchor-hour field exists,
  // so the warning is dormant — present here so Phase 0.7 can wire it.
  let warning: string | undefined;
  const aliasHasAnchorHour = (alias as any).invoice_anchor_hour_pt != null;
  if (start.getTime() === today.getTime() && aliasHasAnchorHour) {
    warning = `Same-day admission (${todayStr}); alias has invoice_anchor_hour_pt configured but BillingProfile has no admission timestamp. Catch-up may span an extra month if admission was after the anchor. Phase 0.7 will resolve.`;
  }

  // Walk segments: split the catch-up period at month boundaries so each
  // segment's daily rate uses its own month's day count.
  const monthlyRate = profile.rate_type === 'monthly'
    ? Number(profile.rate_amount || 0)
    : Number(profile.rate_amount || 0) * 30; // daily-rate alias: synthesize a monthly equivalent (legacy path)

  const segments: NonNullable<CatchUpResult['segments']> = [];
  let cursor = new Date(start.getTime());
  while (cursor.getTime() <= catchUpEnd.getTime()) {
    const segYear = cursor.getFullYear();
    const segMonth = cursor.getMonth() + 1; // 1-based
    const segMonthLast = lastDayOfMonth(segYear, segMonth);
    const segMonthEndDate = new Date(segYear, segMonth - 1, segMonthLast);
    const segEnd = segMonthEndDate.getTime() < catchUpEnd.getTime() ? segMonthEndDate : catchUpEnd;
    const segDays = daysInclusive(cursor, segEnd);
    const segAmount = (segDays * monthlyRate) / segMonthLast; // FULL PRECISION — do NOT round here
    segments.push({
      start: toLocalStr(cursor),
      end: toLocalStr(segEnd),
      days: segDays,
      daysInMonth: segMonthLast,
      monthlyRate,
      segAmount,
    });
    cursor = new Date(segEnd.getTime() + 86400000);
  }

  const totalDays = segments.reduce((acc, s) => acc + s.days, 0);
  const sumPrecise = segments.reduce((acc, s) => acc + s.segAmount, 0);
  const amount = Math.round(sumPrecise * 100) / 100; // ROUND ONCE at the end

  const periodStart = toLocalStr(start);
  const periodEnd = toLocalStr(catchUpEnd);
  const aliasName = alias.alias || alias.canonical || 'Payer';
  const notes = `Prorated admission invoice — ${aliasName} | ${periodStart} to ${periodEnd} | ${totalDays}d`;

  return {
    hasCatchUp: true,
    periodStart,
    periodEnd,
    days: totalDays,
    amount,
    segments,
    notes,
    invoiceType: 'prorated_admission',
    warning,
    nextInvoiceDate: nidStr, // the anchor the advance loop converged on
  };
}
