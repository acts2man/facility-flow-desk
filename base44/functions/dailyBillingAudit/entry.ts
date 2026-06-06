/**
 * dailyBillingAudit
 *
 * Scheduled daily automation. Runs every morning at 06:00 PT, performs
 * comprehensive billing audits, and emails a summary report to operator.
 *
 * Five sections:
 *   1. Headline summary + day-over-day deltas (via BillingAuditSnapshot)
 *   2. Invoice audit (delegates to auditAllResidentBillingInvoices)
 *   3. Billing-start-aware coverage compliance (inline — PRIMARY signal)
 *   4. Missing or incomplete profile setup (delegates to consistencyAudit)
 *   5. Action required (derived from sections 2+3+4)
 *
 * Admin-gated: 401 if unauthenticated, 403 if not admin.
 *
 * Body: { "send_email": true|false } (default true). When false, returns
 * the full report as JSON and skips the email send (manual diagnostic mode).
 *
 * Writes:
 *   - BillingAuditSnapshot.create (1 row per run, for day-over-day deltas)
 *   - Resend API email send (when send_email=true)
 *   No other entity writes. No invoice/profile/resident/payment mutations.
 *
 * Scheduling: configured externally via Base44 Admin → Scheduled
 * Automations. Base44 does not support source-controlled cron declaration.
 * See PR description for the manual schedule configuration steps.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── PT date helpers ─────────────────────────────────────────────────────
const PT_TIMEZONE = 'America/Los_Angeles';
function todayPT(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function parseLocalDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function addDays(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  r.setDate(r.getDate() + n);
  return r;
}
function getLastDayOfMonth(y: number, m1: number): number {
  return new Date(y, m1, 0).getDate();
}
function daysBetweenInclusive(start: Date, end: Date): number {
  return Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

// ── Email recipients ────────────────────────────────────────────────────
const EMAIL_RECIPIENTS = [
  'ninaj1984@gmail.com',
  'reputationanalysts@gmail.com',
];

// ── Expected-coverage computation per alias ─────────────────────────────
type ExpectedPeriod = { start: string; end: string; amount: number; label: string };

function dailyRateOf(profile: any): number {
  if (!profile?.rate_amount) return 0;
  if (profile.rate_type === 'daily') return Number(profile.rate_amount);
  // monthly → /30 to match invoice engine
  return Number(profile.rate_amount) / 30;
}
function round2(n: number): number { return Math.round(n * 100) / 100; }

/**
 * Returns ordered list of completed billing periods between
 * profile.start_date (billing_start) and todayStr — i.e. periods whose
 * end date has already passed (an invoice for them should already exist).
 * The current in-progress period is NOT included.
 */
function computeExpectedPeriods(
  profile: any,
  alias: any,
  todayStr: string,
  moveInDateStr: string | null,
  residentHolds: any[],
): { periods: ExpectedPeriod[]; stopReason: string | null } {
  const periods: ExpectedPeriod[] = [];
  const canonical = (alias?.canonical || '').toLowerCase();
  const schedule = alias?.invoice_schedule;
  const direction = alias?.billing_period_direction;

  if (!profile?.start_date) return { periods, stopReason: 'no billing_start' };
  if (canonical === 'charity' || canonical === 'subsidy') return { periods, stopReason: 'charity/subsidy — zero invoices ever' };

  const start = parseLocalDate(profile.start_date);
  const today = parseLocalDate(todayStr);
  if (start.getTime() > today.getTime()) return { periods, stopReason: 'billing_start is in the future' };

  const dailyRate = dailyRateOf(profile);
  const monthlyRate = profile.rate_type === 'monthly' ? Number(profile.rate_amount || 0) : Number(profile.rate_amount || 0) * 30;

  // ── MasterCare Recuperative (15th_and_last, semi-monthly, reverse, cap at day 90) ──
  // ── MasterCare Long-Term  (15th_and_last or last_day_of_month, monthly, split_15_50)
  // Both use period_end-passed gating.
  if (schedule === '15th_and_last') {
    const isRecup = canonical === 'mastercare_recuperative' || canonical === 'mc_recuperative';
    const cap = isRecup && moveInDateStr
      ? addDays(parseLocalDate(moveInDateStr), 89) // day 90 inclusive
      : null;

    // Period 1: start → 15th (or last day if start>15)
    // Period 2: 16th → last (only if start ≤15)
    // Period 3+: 1st→15th, 16th→last, alternating monthly
    let cursor = new Date(start.getTime());
    let firstIter = true;
    let safety = 0;
    while (safety++ < 60) {
      const cy = cursor.getFullYear();
      const cm1 = cursor.getMonth() + 1;
      const cd = cursor.getDate();
      let periodStart: Date, periodEnd: Date;

      if (firstIter) {
        periodStart = new Date(cursor.getTime());
        if (cd <= 15) {
          periodEnd = new Date(cy, cm1 - 1, 15);
        } else {
          periodEnd = new Date(cy, cm1 - 1, getLastDayOfMonth(cy, cm1));
        }
        firstIter = false;
      } else {
        // cursor is the first day of the next half-period (16th or 1st of next month)
        periodStart = new Date(cursor.getTime());
        if (cursor.getDate() === 1) {
          periodEnd = new Date(cy, cm1 - 1, 15);
        } else {
          periodEnd = new Date(cy, cm1 - 1, getLastDayOfMonth(cy, cm1));
        }
      }

      // Cap by 90-day recoup window
      if (cap && periodStart.getTime() > cap.getTime()) break;
      if (cap && periodEnd.getTime() > cap.getTime()) {
        periodEnd = new Date(cap.getTime());
      }

      // Only include if period_end has already passed (current period in-progress doesn't count)
      if (periodEnd.getTime() >= today.getTime()) break;

      const days = daysBetweenInclusive(periodStart, periodEnd);
      // MC math: daily-rate × days using monthlyRate/30 denominator (matches invoice engine for monthly rates)
      const amount = profile.rate_type === 'daily'
        ? round2(dailyRate * days)
        : round2((monthlyRate / 30) * days);

      periods.push({
        start: toLocalDateStr(periodStart),
        end: toLocalDateStr(periodEnd),
        amount,
        label: `${toLocalDateStr(periodStart)} → ${toLocalDateStr(periodEnd)} (${days}d)`,
      });

      // Advance cursor to day after periodEnd
      cursor = addDays(periodEnd, 1);
      if (cap && cursor.getTime() > cap.getTime()) break;
    }
    return { periods, stopReason: cap ? `capped at day-90 (${toLocalDateStr(cap)})` : null };
  }

  // ── ILS (last_day_of_month, forward) ── invoice on last day of month for upcoming month
  // ── MC Long-Term (last_day_of_month variant — monthly, split_15_50) ──
  if (schedule === 'last_day_of_month') {
    const isMcLt = canonical === 'mastercare_long_term' || canonical === 'mc_long_term';
    let cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    let safety = 0;
    while (safety++ < 36) {
      const cy = cursor.getFullYear();
      const cm1 = cursor.getMonth() + 1;
      const periodStart = new Date(cy, cm1 - 1, 1);
      const periodEnd = new Date(cy, cm1 - 1, getLastDayOfMonth(cy, cm1));
      // First month: clip to billing_start
      const effectiveStart = periodStart.getTime() < start.getTime() ? new Date(start.getTime()) : periodStart;
      if (periodEnd.getTime() >= today.getTime()) break; // not yet complete
      const days = daysBetweenInclusive(effectiveStart, periodEnd);
      let amount: number;
      if (isMcLt) {
        // split_15_50 is a HOLD ADJUSTMENT, not a tenure ladder. Mirror the
        // live engine (recurringBillingRun applyHoldAdjustment, long_term_rules):
        // bill full daily rate every day, then for each overlapping
        // ResidentHoldEvent subtract 50% across [hold_start+15d, hold_start+31d]
        // and 100% past hold_start+31d, clipped to this period. Tier days are
        // keyed off hold_start — never off move-in.
        const dPerMonth = getLastDayOfMonth(cy, cm1);
        const dRate = monthlyRate / dPerMonth;
        const segStartMs = effectiveStart.getTime();
        const segEndExclusiveMs = addDays(periodEnd, 1).getTime();
        const baseMs = segEndExclusiveMs - segStartMs;
        let adjustedMs = baseMs;
        for (const h of (residentHolds || [])) {
          if (!h?.hold_start) continue;
          const hs = parseLocalDate(String(h.hold_start).slice(0, 10)).getTime();
          const he = h.hold_end
            ? addDays(parseLocalDate(String(h.hold_end).slice(0, 10)), 1).getTime()
            : Date.now(); // open hold: mirror engine (`new Date()`); clipped below
          const clippedStart = Math.max(hs, segStartMs);
          const clippedEnd = Math.min(he, segEndExclusiveMs);
          if (clippedEnd <= clippedStart) continue;
          const tier1EndMs = hs + 15 * 86_400_000;
          const tier2EndMs = hs + 31 * 86_400_000;
          const overlap = (aMs: number, bMs: number) => {
            const s = Math.max(aMs, clippedStart);
            const e = Math.min(bMs, clippedEnd);
            return Math.max(0, e - s);
          };
          adjustedMs -= overlap(tier1EndMs, tier2EndMs) * 0.5;
          adjustedMs -= overlap(tier2EndMs, clippedEnd);
        }
        const adjustedDays = Math.max(0, adjustedMs / 86_400_000);
        amount = round2(dRate * adjustedDays);
      } else {
        // ILS: forward monthly flat — invoice for upcoming month covers the calendar month
        amount = profile.rate_type === 'daily'
          ? round2(dailyRate * days)
          : round2(monthlyRate);
      }
      periods.push({
        start: toLocalDateStr(effectiveStart),
        end: toLocalDateStr(periodEnd),
        amount,
        label: `${toLocalDateStr(effectiveStart)} → ${toLocalDateStr(periodEnd)} (${days}d)`,
      });
      cursor = new Date(cy, cm1, 1); // next month
    }
    return { periods, stopReason: null };
  }

  // ── 20th_of_month forward (Private Pay Full/Resident's Portion, ASC) ──
  // Prorated admission for partial first month + recurring on 20th for upcoming month.
  if (schedule === '20th_of_month') {
    // Prorated admission: start → end of start month (if start not on 1st)
    const sy = start.getFullYear(), sm1 = start.getMonth() + 1, sd = start.getDate();
    const startMonthLast = getLastDayOfMonth(sy, sm1);
    if (sd > 1) {
      const periodEnd = new Date(sy, sm1 - 1, startMonthLast);
      if (periodEnd.getTime() < today.getTime()) {
        const days = daysBetweenInclusive(start, periodEnd);
        const amount = profile.rate_type === 'daily'
          ? round2(dailyRate * days)
          : round2((monthlyRate / startMonthLast) * days);
        periods.push({
          start: toLocalDateStr(start),
          end: toLocalDateStr(periodEnd),
          amount,
          label: `prorated admission ${toLocalDateStr(start)} → ${toLocalDateStr(periodEnd)} (${days}d)`,
        });
      }
    }
    // Recurring: each 20th from start month onward fires an invoice for the upcoming full calendar month
    // (Anchor: 20th of month N invoices for month N+1.) We list the month-N+1 period only when its end (last day of N+1) ≤ today.
    let cursor = new Date(sy, sm1 - 1, 20);
    if (cursor.getTime() < start.getTime()) cursor = new Date(sy, sm1, 20); // shift to next month if start past 20
    let safety = 0;
    while (safety++ < 36) {
      const anchorY = cursor.getFullYear();
      const anchorM1 = cursor.getMonth() + 1;
      // The invoice fires on the 20th and covers month (anchorM1 + 1).
      const targetMonth0 = cursor.getMonth() + 1;
      const targetY = targetMonth0 > 11 ? anchorY + 1 : anchorY;
      const targetM1 = (targetMonth0 % 12) + 1;
      const periodStart = new Date(targetY, targetM1 - 1, 1);
      const periodEnd = new Date(targetY, targetM1 - 1, getLastDayOfMonth(targetY, targetM1));
      if (cursor.getTime() > today.getTime()) break; // anchor hasn't fired yet
      const days = daysBetweenInclusive(periodStart, periodEnd);
      const amount = profile.rate_type === 'daily'
        ? round2(dailyRate * days)
        : round2(monthlyRate);
      periods.push({
        start: toLocalDateStr(periodStart),
        end: toLocalDateStr(periodEnd),
        amount,
        label: `${toLocalDateStr(periodStart)} → ${toLocalDateStr(periodEnd)} (anchored 20th ${toLocalDateStr(cursor)})`,
      });
      cursor = new Date(anchorY, anchorM1, 20);
    }
    return { periods, stopReason: null };
  }

  // ── 1st_of_month forward (Alta) ── on 1st of month, invoice for that month
  if (schedule === '1st_of_month') {
    let cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    if (cursor.getTime() < start.getTime()) {
      // First month: prorated admission for start → end of month
      const periodEnd = new Date(start.getFullYear(), start.getMonth(), getLastDayOfMonth(start.getFullYear(), start.getMonth() + 1));
      if (periodEnd.getTime() < today.getTime()) {
        const days = daysBetweenInclusive(start, periodEnd);
        const dim = getLastDayOfMonth(start.getFullYear(), start.getMonth() + 1);
        const amount = profile.rate_type === 'daily' ? round2(dailyRate * days) : round2((monthlyRate / dim) * days);
        periods.push({
          start: toLocalDateStr(start), end: toLocalDateStr(periodEnd),
          amount, label: `prorated admission ${toLocalDateStr(start)} → ${toLocalDateStr(periodEnd)} (${days}d)`,
        });
      }
      cursor = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    }
    let safety = 0;
    while (safety++ < 36) {
      const cy = cursor.getFullYear(), cm1 = cursor.getMonth() + 1;
      const periodStart = new Date(cy, cm1 - 1, 1);
      const periodEnd = new Date(cy, cm1 - 1, getLastDayOfMonth(cy, cm1));
      if (cursor.getTime() > today.getTime()) break;
      const days = daysBetweenInclusive(periodStart, periodEnd);
      const amount = profile.rate_type === 'daily' ? round2(dailyRate * days) : round2(monthlyRate);
      periods.push({
        start: toLocalDateStr(periodStart), end: toLocalDateStr(periodEnd),
        amount, label: `${toLocalDateStr(periodStart)} → ${toLocalDateStr(periodEnd)} (anchored 1st)`,
      });
      cursor = new Date(cy, cm1, 1);
    }
    return { periods, stopReason: null };
  }

  // ── admission_date_anchored ── Kaiser/Sutter (max 2, reverse) or CalAIM (forward, no max)
  if (schedule === 'admission_date_anchored') {
    const isReverse = direction === 'reverse';
    const cycleDays = alias.billing_period_days || 30;
    const maxN = alias.max_invoices || 24;
    for (let n = 0; n < maxN; n++) {
      const cycleStart = addDays(start, n * cycleDays);
      const cycleEnd = addDays(cycleStart, cycleDays - 1);
      // Reverse: invoice fires at cycleEnd (need today > cycleEnd). Forward: fires at cycleStart (need today ≥ cycleStart).
      if (isReverse) {
        if (cycleEnd.getTime() >= today.getTime()) break;
      } else {
        if (cycleStart.getTime() > today.getTime()) break;
      }
      const days = cycleDays;
      const amount = profile.rate_type === 'daily'
        ? round2(dailyRate * days)
        : round2(monthlyRate); // flat per cycle for these payers
      periods.push({
        start: toLocalDateStr(cycleStart),
        end: toLocalDateStr(cycleEnd),
        amount,
        label: `${toLocalDateStr(cycleStart)} → ${toLocalDateStr(cycleEnd)} (cycle ${n + 1}/${maxN}, ${isReverse ? 'reverse' : 'forward'})`,
      });
    }
    return { periods, stopReason: `${schedule} ${isReverse ? 'reverse' : 'forward'} max=${maxN}` };
  }

  // ── manual / unknown ──
  return { periods, stopReason: `schedule "${schedule}" — no expected-coverage rule defined` };
}

// Discrepancy detection: compare expected vs actual invoice periods
type Discrepancy = {
  kind: 'MISSED_PERIOD' | 'DUPLICATE_PERIOD' | 'AMOUNT_MISMATCH' | 'UNEXPECTED_PERIOD' | 'COVERAGE_GAP';
  severity: 'critical' | 'warning' | 'info';
  label: string;
  detail: string;
  delta_amount?: number;
};

function periodsOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && aEnd >= bStart;
}

function compareCoverage(
  expected: ExpectedPeriod[],
  actualInvoices: any[],
): { discrepancies: Discrepancy[]; expectedTotal: number; actualTotal: number } {
  const discrepancies: Discrepancy[] = [];
  const expectedTotal = expected.reduce((a, p) => a + p.amount, 0);
  const nonVoid = (actualInvoices || []).filter(i => i.status !== 'void' && i.period_start && i.period_end);
  const actualTotal = nonVoid.reduce((a, i) => a + Number(i.total || 0), 0);

  // MISSED_PERIOD + AMOUNT_MISMATCH + DUPLICATE_PERIOD
  for (const exp of expected) {
    const overlapping = nonVoid.filter(i => periodsOverlap(exp.start, exp.end, i.period_start, i.period_end));
    if (overlapping.length === 0) {
      discrepancies.push({
        kind: 'MISSED_PERIOD',
        severity: 'critical',
        label: `${exp.start} → ${exp.end}`,
        detail: `Expected invoice for ${exp.label} totaling $${exp.amount.toFixed(2)} — no actual invoice covers this period.`,
        delta_amount: -exp.amount,
      });
    } else if (overlapping.length > 1) {
      const numbers = overlapping.map(i => i.number || i.id).join(', ');
      const overTotal = overlapping.reduce((a, i) => a + Number(i.total || 0), 0);
      discrepancies.push({
        kind: 'DUPLICATE_PERIOD',
        severity: 'critical',
        label: `${exp.start} → ${exp.end}`,
        detail: `${overlapping.length} invoices cover this expected period: ${numbers}. Total billed $${overTotal.toFixed(2)}, expected $${exp.amount.toFixed(2)}.`,
        delta_amount: overTotal - exp.amount,
      });
    } else {
      const inv = overlapping[0];
      const diff = Math.abs(Number(inv.total || 0) - exp.amount);
      if (diff > 0.5) {
        discrepancies.push({
          kind: 'AMOUNT_MISMATCH',
          severity: 'warning',
          label: `${inv.number || inv.id} (${exp.start} → ${exp.end})`,
          detail: `Invoice covers expected period but total $${Number(inv.total).toFixed(2)} differs from expected $${exp.amount.toFixed(2)} (delta $${diff.toFixed(2)}).`,
          delta_amount: Number(inv.total || 0) - exp.amount,
        });
      }
    }
  }

  // UNEXPECTED_PERIOD: actual invoices that don't overlap ANY expected period
  for (const inv of nonVoid) {
    const matched = expected.some(e => periodsOverlap(e.start, e.end, inv.period_start, inv.period_end));
    if (!matched) {
      discrepancies.push({
        kind: 'UNEXPECTED_PERIOD',
        severity: 'warning',
        label: `${inv.number || inv.id} (${inv.period_start} → ${inv.period_end})`,
        detail: `Actual invoice covers a period not in the expected schedule. Total $${Number(inv.total || 0).toFixed(2)}.`,
        delta_amount: Number(inv.total || 0),
      });
    }
  }

  // COVERAGE_GAP: between consecutive actual invoices, days uncovered while expected coverage exists
  const sorted = [...nonVoid].sort((a, b) => a.period_start.localeCompare(b.period_start));
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (a.period_end < b.period_start) {
      const gapStart = toLocalDateStr(addDays(parseLocalDate(a.period_end), 1));
      const gapEnd = toLocalDateStr(addDays(parseLocalDate(b.period_start), -1));
      // Only flag if any expected period falls inside the gap
      const gapHit = expected.find(e => e.start <= gapEnd && e.end >= gapStart);
      if (gapHit) {
        discrepancies.push({
          kind: 'COVERAGE_GAP',
          severity: 'info',
          label: `${gapStart} → ${gapEnd}`,
          detail: `Gap between ${a.number || a.id} and ${b.number || b.id} — expected period ${gapHit.label} falls in this gap.`,
        });
      }
    }
  }

  return { discrepancies, expectedTotal: round2(expectedTotal), actualTotal: round2(actualTotal) };
}

// ── Email rendering ─────────────────────────────────────────────────────
function renderEmail(sections: any, todayStr: string): { subject: string; text: string } {
  const critical = sections.headline.critical_count;
  const warning = sections.headline.warning_count;
  const subject = `Sac Senior Care Billing Audit — ${todayStr} — ${critical} critical issues`;
  const L: string[] = [];
  const bar = '═══════════════════════════════════════════════════════════';

  L.push(`Daily Billing Audit — ${todayStr}`);
  L.push(`Generated ${new Date().toISOString()}`);
  L.push('');
  L.push(bar);
  L.push('SECTION 1: HEADLINE');
  L.push(bar);
  L.push(`Total billing profiles: ${sections.headline.total_profiles}`);
  L.push(`Total non-void invoices: ${sections.headline.total_invoices}`);
  if (sections.headline.delta) {
    L.push(`Day-over-day Δ profiles: ${sections.headline.delta.profiles >= 0 ? '+' : ''}${sections.headline.delta.profiles}`);
    L.push(`Day-over-day Δ invoices: ${sections.headline.delta.invoices >= 0 ? '+' : ''}${sections.headline.delta.invoices}`);
  } else {
    L.push(`(no prior snapshot for day-over-day comparison)`);
  }
  L.push(`Issue counts: 🔴 ${critical} critical | 🟠 ${warning} warning | ⚠️ ${sections.headline.info_count} info`);
  L.push('');

  L.push(bar);
  L.push('SECTION 2: INVOICE AUDIT');
  L.push(bar);
  const s2 = sections.invoice_audit;
  if (s2.error) {
    L.push(`⚠️ auditAllResidentBillingInvoices failed: ${s2.error}`);
  } else {
    L.push(`Prefix collapse: ${s2.prefix_collapse.length} invoice(s) affected`);
    for (const p of s2.prefix_collapse.slice(0, 20)) {
      L.push(`  🔴 ${p.invoice_count} invoices share collapsed prefix "${p.collapsed_prefix}" — true LLC codes: ${p.true_llc_codes.join(', ')}`);
    }
    L.push(`Duplicate invoice numbers (global): ${s2.duplicate_numbers.length}`);
    for (const d of s2.duplicate_numbers.slice(0, 20)) {
      L.push(`  🔴 ${d.number || JSON.stringify(d)}`);
    }
    L.push(`Voiding recommendation: ${s2.voiding.safe_to_void_count} safe | ${s2.voiding.requires_review_count} review | ${s2.voiding.do_not_void_count} do-not-void`);
  }
  L.push('');

  L.push(bar);
  L.push('SECTION 3: BILLING-START COVERAGE COMPLIANCE');
  L.push(bar);
  const s3 = sections.coverage;
  L.push(`Profiles audited: ${s3.audited}`);
  L.push(`✅ Compliant: ${s3.compliant_count}`);
  L.push(`🔴 With discrepancies: ${s3.with_discrepancies.length}`);
  L.push('');
  for (const r of s3.with_discrepancies) {
    L.push(`${r.resident_name} (${r.payer_alias}, billing_start ${r.billing_start})`);
    L.push(`  Expected: ${r.expected_count} invoices totaling $${r.expected_total.toFixed(2)}`);
    L.push(`  Actual:   ${r.actual_count} invoices totaling $${r.actual_total.toFixed(2)}`);
    if (r.stop_reason) L.push(`  Note: ${r.stop_reason}`);
    if (r.legacy_skipped > 0) L.push(`  ℹ️ ${r.legacy_skipped} legacy imported invoice(s) excluded from comparison`);
        L.push(`  Discrepancies:`);
    for (const d of r.discrepancies) {
      const icon = d.kind === 'MISSED_PERIOD' || d.kind === 'DUPLICATE_PERIOD' ? '🔴'
        : d.kind === 'AMOUNT_MISMATCH' || d.kind === 'UNEXPECTED_PERIOD' ? '🟠' : '⚠️';
      L.push(`    ${icon} ${d.kind} ${d.label}`);
      L.push(`       ${d.detail}`);
      if (d.delta_amount !== undefined) {
        const sign = d.delta_amount >= 0 ? '+' : '';
        L.push(`       Net delta: ${sign}$${d.delta_amount.toFixed(2)}`);
      }
    }
    L.push('');
  }

  L.push(bar);
  L.push('SECTION 4: MISSING OR INCOMPLETE PROFILE SETUP');
  L.push(bar);
  const s4 = sections.setup_issues;
  if (s4.error) {
    L.push(`⚠️ consistencyAudit failed: ${s4.error}`);
  } else {
    L.push(`Placed residents without active billing profile: ${s4.placed_no_profile.length}`);
    for (const x of s4.placed_no_profile.slice(0, 30)) L.push(`  🔴 ${x}`);
    L.push(`Resident's-Portion profile without primary: ${s4.residents_portion_orphan.length}`);
    for (const x of s4.residents_portion_orphan.slice(0, 30)) L.push(`  🔴 ${x}`);
    L.push(`MC Recup past day-90 still active: ${s4.recoup_past_90.length}`);
    for (const x of s4.recoup_past_90.slice(0, 30)) L.push(`  🟠 ${x}`);
    L.push(`Kaiser/Sutter LOA past expiration: ${s4.loa_expired.length}`);
    for (const x of s4.loa_expired.slice(0, 30)) L.push(`  🟠 ${x}`);
  }
  L.push('');

  L.push(bar);
  L.push('SECTION 5: ACTION REQUIRED');
  L.push(bar);
  const s5 = sections.actions;
  if (s5.length === 0) {
    L.push('✅ No operator actions required today.');
  } else {
    for (const a of s5) L.push(`  • ${a}`);
  }
  L.push('');

  L.push('—');
  L.push('Open https://sacseniorcarecrm.com/admin/functions to invoke individual audits for full detail:');
  L.push('  • auditAllResidentBillingInvoices — full invoice audit');
  L.push('  • consistencyAudit — 18-point data integrity check');
  L.push('  • auditStaleProfilePayTerms — net-terms drift');
  L.push('  • auditFacilityLlcLinkage — facility ↔ LLC linkage');

  return { subject, text: L.join('\n') };
}

// ── Main ────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }
    const sendEmail = body?.send_email !== false; // default true

    const todayStr = todayPT();

    // ── Bulk load ──────────────────────────────────────────────────────
    const [profiles, aliases, residents, invoices, assignments, holdEvents] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.AccountingInvoice.list(),
      base44.asServiceRole.entities.Assignment.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: { $in: ['active', 'returned'] } }),
    ]);
    const holdsByResident = new Map<string, any[]>();
    for (const h of holdEvents || []) {
      if (!h?.resident_id) continue;
      const arr = holdsByResident.get(h.resident_id) || [];
      arr.push(h);
      holdsByResident.set(h.resident_id, arr);
    }

    const aliasById = new Map((aliases || []).map((a: any) => [a.id, a]));
    const residentById = new Map((residents || []).map((r: any) => [r.id, r]));
    const invoicesByProfile = new Map<string, any[]>();
    for (const inv of invoices || []) {
      if (!inv.billing_profile_id) continue;
      const arr = invoicesByProfile.get(inv.billing_profile_id) || [];
      arr.push(inv);
      invoicesByProfile.set(inv.billing_profile_id, arr);
    }
    const earliestAssignmentByResident = new Map<string, string>();
    for (const a of assignments || []) {
      if (!a.resident_id || !a.start_date) continue;
      const cur = earliestAssignmentByResident.get(a.resident_id);
      if (!cur || a.start_date < cur) earliestAssignmentByResident.set(a.resident_id, a.start_date);
    }

    // ── Section 2: delegate to auditAllResidentBillingInvoices ─────────
    const s2: any = { prefix_collapse: [], duplicate_numbers: [], voiding: { safe_to_void_count: 0, requires_review_count: 0, do_not_void_count: 0 } };
    try {
      const r = await base44.asServiceRole.functions.invoke('auditAllResidentBillingInvoices', {});
      const data = r?.data ?? r;
      s2.prefix_collapse = data?.global_anomalies?.prefix_collapse_evidence || [];
      s2.duplicate_numbers = data?.global_anomalies?.duplicate_invoice_numbers || [];
      s2.voiding = data?.voiding_recommendation || s2.voiding;
    } catch (e: any) {
      s2.error = e?.message || String(e);
    }

    // ── Section 4: delegate to consistencyAudit ────────────────────────
    const s4: any = { placed_no_profile: [], residents_portion_orphan: [], recoup_past_90: [], loa_expired: [] };
    try {
      const r = await base44.asServiceRole.functions.invoke('consistencyAudit', {});
      const data = r?.data ?? r;
      const issues: any[] = data?.issues || [];
      for (const issue of issues) {
        const t = (issue.type || '').toLowerCase();
        const desc = issue.description || '';
        if (t.includes('no_billing_profile') || t.includes('placed_without_billing')) s4.placed_no_profile.push(desc);
        else if (t.includes('residents_portion') || t.includes('secondary_without_primary')) s4.residents_portion_orphan.push(desc);
        else if (t.includes('recoup_past') || t.includes('day_90')) s4.recoup_past_90.push(desc);
        else if (t.includes('loa_expired') || t.includes('kaiser_expired')) s4.loa_expired.push(desc);
      }
    } catch (e: any) {
      s4.error = e?.message || String(e);
    }

    // Local supplements to Section 4 (independent of consistencyAudit's exact issue codes):
    // MC Recup past day-90 still active
    for (const p of profiles as any[]) {
      const alias = aliasById.get(p.payer_alias_id);
      const canonical = ((alias as any)?.canonical || '').toLowerCase();
      if (canonical !== 'mastercare_recuperative' && canonical !== 'mc_recuperative') continue;
      if (p.status !== 'active') continue;
      const moveIn = earliestAssignmentByResident.get(p.resident_id) || p.start_date;
      if (!moveIn) continue;
      const day90 = toLocalDateStr(addDays(parseLocalDate(moveIn), 89));
      if (todayStr > day90) {
        const r = residentById.get(p.resident_id) as any;
        const name = r ? `${r.first_name || ''} ${r.last_name || ''}`.trim() : p.resident_id;
        s4.recoup_past_90.push(`${name} — day-90 was ${day90}, profile still active (autoStopRecuperativeBilling did not fire)`);
      }
    }
    // Kaiser/Sutter LOA past expiration (day 60+) still active
    for (const p of profiles as any[]) {
      const alias: any = aliasById.get(p.payer_alias_id);
      const canonical = (alias?.canonical || '').toLowerCase();
      if (canonical !== 'kaiser' && canonical !== 'sutter') continue;
      if (p.status !== 'active') continue;
      if (!p.start_date) continue;
      const expiry = toLocalDateStr(addDays(parseLocalDate(p.start_date), 60));
      if (todayStr > expiry) {
        const r = residentById.get(p.resident_id) as any;
        const name = r ? `${r.first_name || ''} ${r.last_name || ''}`.trim() : p.resident_id;
        s4.loa_expired.push(`${name} (${alias?.alias || canonical}) — LOA window ended ${expiry}, profile still active`);
      }
    }

    // ── Section 3: billing-start coverage compliance ───────────────────
    let totalCritical = 0, totalWarning = 0, totalInfo = 0;
    const coverageRows: any[] = [];
    let compliantCount = 0;
    for (const p of profiles as any[]) {
      if (p.status !== 'active') continue;
      if (p.billing_active === false) continue;
      const alias: any = aliasById.get(p.payer_alias_id);
      if (!alias) continue;
      const moveIn = earliestAssignmentByResident.get(p.resident_id) || p.start_date || null;
      const residentHolds = holdsByResident.get(p.resident_id) || [];
      const { periods, stopReason } = computeExpectedPeriods(p, alias, todayStr, moveIn, residentHolds);
      const allActual = invoicesByProfile.get(p.id) || [];
      const legacyActual = allActual.filter((i: any) => i.is_legacy_import === true || i.is_imported === true);
      const actual = allActual.filter((i: any) => i.is_legacy_import !== true && i.is_imported !== true);
      const { discrepancies, expectedTotal, actualTotal } = compareCoverage(periods, actual);
      if (discrepancies.length === 0) {
        compliantCount++;
        continue;
      }
      const r = residentById.get(p.resident_id) as any;
      const name = r ? `${r.first_name || ''} ${r.last_name || ''}`.trim() : p.resident_id;
      for (const d of discrepancies) {
        if (d.severity === 'critical') totalCritical++;
        else if (d.severity === 'warning') totalWarning++;
        else totalInfo++;
      }
      coverageRows.push({
        profile_id: p.id,
        resident_id: p.resident_id,
        resident_name: name,
        payer_alias: alias.alias || alias.canonical,
        billing_start: p.start_date,
        move_in: moveIn,
        expected_count: periods.length,
        expected_total: expectedTotal,
        actual_count: (actual || []).filter((i: any) => i.status !== 'void').length,
        legacy_skipped: legacyActual.length,
        actual_total: actualTotal,
        stop_reason: stopReason,
        discrepancies,
      });
    }

    // Roll up Section 2 + Section 4 into critical/warning counts too
    totalCritical += (s2.prefix_collapse?.length || 0) + (s2.duplicate_numbers?.length || 0);
    totalCritical += s4.placed_no_profile.length + s4.residents_portion_orphan.length;
    totalWarning += s4.recoup_past_90.length + s4.loa_expired.length;
    totalWarning += s2.voiding?.requires_review_count || 0;

    // ── Section 1: headline + day-over-day deltas ──────────────────────
    let yesterdaySnap: any = null;
    try {
      const yesterday = toLocalDateStr(addDays(parseLocalDate(todayStr), -1));
      const prior = await base44.asServiceRole.entities.BillingAuditSnapshot.filter({ audit_date: yesterday });
      yesterdaySnap = (prior || [])[0] || null;
    } catch { /* entity may not exist yet on first run */ }

    const totalProfiles = (profiles || []).length;
    const totalInvoicesNonVoid = (invoices || []).filter((i: any) => i.status !== 'void').length;
    const headline = {
      total_profiles: totalProfiles,
      total_invoices: totalInvoicesNonVoid,
      total_invoices_qb: null, // not yet wired
      critical_count: totalCritical,
      warning_count: totalWarning,
      info_count: totalInfo,
      delta: yesterdaySnap ? {
        profiles: totalProfiles - (yesterdaySnap.total_profiles || 0),
        invoices: totalInvoicesNonVoid - (yesterdaySnap.total_invoices || 0),
      } : null,
    };

    // ── Section 5: action items derived from above ─────────────────────
    const actions: string[] = [];
    for (const r of coverageRows) {
      const dup = r.discrepancies.find((d: any) => d.kind === 'DUPLICATE_PERIOD');
      if (dup) actions.push(`Void duplicate invoice on ${r.resident_name} (${dup.label}) — ${dup.detail}`);
      const miss = r.discrepancies.find((d: any) => d.kind === 'MISSED_PERIOD');
      if (miss) actions.push(`Generate missed invoice on ${r.resident_name} (${miss.label})`);
    }
    for (const x of s4.recoup_past_90) actions.push(`Decide payer change or discharge: ${x}`);
    for (const x of s4.loa_expired) actions.push(`Renew LOA or transition: ${x}`);
    for (const x of s4.residents_portion_orphan) actions.push(`Add primary insurance profile: ${x}`);
    if ((s2.voiding?.requires_review_count || 0) > 0) {
      actions.push(`Review ${s2.voiding.requires_review_count} invoice(s) in "requires review" voiding bucket (auditAllResidentBillingInvoices)`);
    }

    const sections = {
      headline,
      invoice_audit: s2,
      coverage: {
        audited: coverageRows.length + compliantCount,
        compliant_count: compliantCount,
        with_discrepancies: coverageRows,
      },
      setup_issues: s4,
      actions,
    };

    // ── Email render + send ────────────────────────────────────────────
    const { subject, text } = renderEmail(sections, todayStr);

    let emailSent = false;
    let emailMessageId: string | null = null;
    let emailError: string | null = null;

    if (sendEmail) {
      const resendApiKey = Deno.env.get('RESEND_API_KEY');
      if (!resendApiKey) {
        emailError = 'RESEND_API_KEY not configured';
      } else {
        const testMode = Deno.env.get('TEST_MODE') === 'true';
        const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;
        const finalTo = (testMode && testEmailOverride) ? [testEmailOverride] : EMAIL_RECIPIENTS;
        try {
          const sendRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${resendApiKey}`,
            },
            body: JSON.stringify({
              from: 'Sac Senior Care CRM <Billing@sacseniorcarecrm.com>',
              to: finalTo,
              subject,
              text,
            }),
          });
          if (!sendRes.ok) {
            const txt = await sendRes.text();
            emailError = `Resend HTTP ${sendRes.status}: ${txt}`;
          } else {
            const r = await sendRes.json();
            emailSent = true;
            emailMessageId = r?.id || null;
          }
        } catch (e: any) {
          emailError = e?.message || String(e);
        }
      }
    }

    // ── Snapshot write (the only entity write in this function) ────────
    try {
      await base44.asServiceRole.entities.BillingAuditSnapshot.create({
        audit_date: todayStr,
        total_invoices: totalInvoicesNonVoid,
        total_profiles: totalProfiles,
        critical_count: totalCritical,
        warning_count: totalWarning,
        info_count: totalInfo,
        summary_json: JSON.stringify(sections).slice(0, 200_000),
        email_sent: emailSent,
        email_message_id: emailMessageId || undefined,
      });
    } catch (snapErr: any) {
      console.warn(`[dailyBillingAudit] BillingAuditSnapshot.create failed (non-fatal): ${snapErr?.message}`);
    }

    return Response.json({
      audit_at: new Date().toISOString(),
      audit_date: todayStr,
      email: {
        sent: emailSent,
        message_id: emailMessageId,
        error: emailError,
        recipients: sendEmail ? EMAIL_RECIPIENTS : [],
        subject,
      },
      sections,
      note: 'dailyBillingAudit performs functions.invoke orchestration for read-only audits and writes one BillingAuditSnapshot row per run. No invoice, profile, resident, or payment mutations.',
    });
  } catch (error: any) {
    console.error('[dailyBillingAudit] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
