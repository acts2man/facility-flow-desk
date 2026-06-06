/**
 * recurringBillingRun — PHASE 3
 *
 * Two distinct billing paths driven entirely by PayerAlias configuration:
 *
 * calendar_based (e.g. Private Pay):
 *   - Full calendar period only — no proration, no splitting at transfer boundaries
 *   - Facility attribution: find assignment active on period_start (first day of period)
 *   - One invoice per profile per period
 *   - hold_adjustment_type always ignored (full period billed regardless)
 *
 * usage_based (e.g. MasterCare, MediCal):
 *   - Assignment-segmented billing — one invoice per assignment segment within the period
 *   - Prorates by actual days in each segment
 *   - Applies hold_adjustment_type logic per segment
 *
 * No hardcoded canonical name checks anywhere.
 * Idempotency enforced on billing_profile_id + period_start + period_end.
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

   Modification log:
   • 2026-05-15 — PR #111 — Batch-safe rate-limit defense authorized.
     Added per-resident BUDGET_MS=25_000 check + SystemAlert on partial
     completion / fatal failure. Billing math, idempotency model,
     invoice fields, and external contract preserved.
   • 2026-05-15 — Audit attribution: replaced four occurrences of
     performed_by: 'system:recurringBillingRun' with
     backendActorLabel(currentUser, 'recurringBillingRun'). Hoisted
     `currentUser` from the auth.me() admin check so cron runs label
     as "Automation: recurringBillingRun" while manual admin
     invocations record the operator's display name. NO billing math,
     periods, prefixes, or invoice fields changed.
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── Audit attribution helper (inlined — Deno can't cross-import) ──────────────
// Mirrors src/lib/billingAudit.js:displayActor. recurringBillingRun is normally
// cron-triggered (currentUser=null → "Automation: recurringBillingRun").
// Manual admin invocations resolve to the operator's display name.
function backendActorLabel(user, fnName) {
  if (user) {
    if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
    if (user.name && String(user.name).trim()) return String(user.name).trim();
    const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
    if (composed) return composed;
    if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  }
  return `Automation: ${fnName}`;
}

// ─── Private Pay detection — covers Full Rate and Resident's Portion ──────────
function isPrivatePayAlias(alias) {
  if (!alias) return false;
  const c = (alias.canonical || '').toLowerCase();
  const a = (alias.alias || '').toLowerCase();
  return c.includes('private_pay') || a.includes('private pay');
}

// ── HARD LOCK: All date operations use America/Los_Angeles (Pacific Time) ──────
// new Date() in Deno runs in UTC. We NEVER use new Date() for date-only logic.
// todayPT() is the single source of truth for "what day is it right now."
const PT_TIMEZONE = 'America/Los_Angeles';

function todayPT() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

// ─── Date helpers ─────────────────────────────────────────────────────────────
function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function getLastDayOfMonth(year, month) {
  return new Date(year, month, 0).getDate();
}
function daysBetweenInclusive(start, end) {
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}
function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d + days));
}
function fmtDate(isoStr) {
  if (!isoStr) return '—';
  return new Date(isoStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ─── Billing period computation ───────────────────────────────────────────────
function computeBillingPeriod(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);

  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) {
        return { periodStart: new Date(y, m - 1, 16), periodEnd: new Date(y, m - 1, getLastDayOfMonth(y, m)) };
      } else {
        let nm = m + 1, ny = y;
        if (nm > 12) { nm = 1; ny++; }
        return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, 15) };
      }
    } else {
      // monthly: invoice date is 1st of current month → bill next month
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      const ld = getLastDayOfMonth(ny, nm);
      return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, ld) };
    }
  }

  // Reverse (arrears): invoice date is last day of period
  const periodEnd = new Date(y, m - 1, d);
  let periodStart;
  if (frequency === 'semi_monthly') {
    periodStart = d <= 15 ? new Date(y, m - 1, 1) : new Date(y, m - 1, 16);
  } else {
    periodStart = new Date(y, m - 1, 1);
  }
  return { periodStart, periodEnd };
}

// ─── PRORATED ADMISSION HELPERS — REMOVED (Phase 0.6 Option AA) ─────────
// recurringBillingRun no longer produces prorated_admission invoices.
// The single-producer architecture lives in:
//   - base44/_shared/computeAdmissionCatchUp.ts (canonical)
//   - base44/functions/triggerCatchUpOnProfileCreate/entry.ts (inlined copy)
//   - base44/functions/sweepMissedAdmissionInvoices/entry.ts (inlined copy)
// Removing this file's inlined copy eliminates the trigger-recurring race
// for prorated_admission invoices: there is now exactly one path per
// scenario (trigger for create-time, sweep for backstop).
//
// computeBillingPeriod (used by the standard-period path) is defined
// above and remains in use.

function advanceNextInvoiceDate(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) return toLocalDateStr(new Date(y, m - 1, d + 15));
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      return `${ny}-${String(nm).padStart(2, '0')}-${String(d - 15).padStart(2, '0')}`;
    } else {
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      const ld = getLastDayOfMonth(ny, nm);
      return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, ld)).padStart(2, '0')}`;
    }
  }
  if (frequency === 'semi_monthly') {
    if (d === 15) {
      const ld = getLastDayOfMonth(y, m);
      return `${y}-${String(m).padStart(2, '0')}-${String(ld).padStart(2, '0')}`;
    }
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return `${ny}-${String(nm).padStart(2, '0')}-15`;
  } else {
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    const ld = getLastDayOfMonth(ny, nm);
    return `${ny}-${String(nm).padStart(2, '0')}-${String(ld).padStart(2, '0')}`;
  }
}

// ─── Derive llc_id from facility chain (never from resident.llc_id) ──────────
function deriveLlcIdFromFacility(facilityId, facilityMap) {
  const fac = facilityMap[facilityId];
  return fac?.llc_id || null;
}

// ─── CALENDAR_BASED: resolve facility from assignment active on period_start ──
// No segment splitting — one invoice for the full period attributed to one facility
function resolveCalendarBasedFacility(assignments, periodStartStr, bedMap, roomMap, facilityMap, fallbackFacilityId) {
  const pStart = parseLocalDate(periodStartStr);

  // Find assignment active on period_start: start_date <= period_start AND (no end_date OR end_date >= period_start)
  const active = assignments
    .filter(a => {
      const aStart = parseLocalDate(a.start_date);
      const aEnd = a.end_date ? parseLocalDate(a.end_date) : null;
      return aStart <= pStart && (aEnd === null || aEnd >= pStart);
    })
    .sort((a, b) => new Date(b.start_date) - new Date(a.start_date)); // most recent first

  if (active.length > 0) {
    const assignment = active[0];
    const bed = bedMap[assignment.bed_id];
    const room = bed ? roomMap[bed.room_id] : null;
    const facility = room ? facilityMap[room.facility_id] : null;
    if (facility) return { facility_id: facility.id, facility_name: facility.name };
  }

  // Fallback: use resident's current assigned_facility_id
  const fallback = facilityMap[fallbackFacilityId];
  return {
    facility_id: fallbackFacilityId || 'unknown',
    facility_name: fallback?.name || 'Unknown Facility',
  };
}

// ─── USAGE_BASED: derive assignment-based segments within billing window ──────
function deriveUsageBasedSegments(assignments, periodStartStr, periodEndStr, fallbackFacilityId, facilityMap, bedMap, roomMap) {
  const pStart = parseLocalDate(periodStartStr);
  const pEnd = parseLocalDate(periodEndStr);

  assignments.sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

  const segments = [];
  let currentDate = new Date(pStart);

  for (const assignment of assignments) {
    const aStart = parseLocalDate(assignment.start_date);
    const aEnd = assignment.end_date ? parseLocalDate(assignment.end_date) : null;

    // Gap fill: days before this assignment starts
    if (currentDate < aStart && currentDate <= pEnd) {
      const gapEnd = new Date(Math.min(new Date(aStart.getTime() - 86400000).getTime(), pEnd.getTime()));
      if (currentDate <= gapEnd) {
        const fallback = facilityMap[fallbackFacilityId];
        segments.push({
          facility_id: fallbackFacilityId || 'unknown',
          facility_name: fallback?.name || 'Unknown Facility',
          period_start: toLocalDateStr(currentDate),
          period_end: toLocalDateStr(gapEnd),
          days: daysBetweenInclusive(currentDate, gapEnd),
          is_gap_fill: true,
        });
        currentDate = new Date(aStart);
      }
    }

    const segStart = new Date(Math.max(aStart.getTime(), currentDate.getTime()));
    const segEnd = aEnd ? new Date(Math.min(aEnd.getTime(), pEnd.getTime())) : new Date(pEnd);

    if (segStart <= pEnd && segStart <= segEnd) {
      const bed = bedMap[assignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      segments.push({
        facility_id: facility?.id || 'unknown',
        facility_name: facility?.name || 'Unknown Facility',
        period_start: toLocalDateStr(segStart),
        period_end: toLocalDateStr(segEnd),
        days: daysBetweenInclusive(segStart, segEnd),
        is_gap_fill: false,
      });
      currentDate = new Date(segEnd.getTime() + 86400000);
    }
  }

  // Trailing gap fill
  if (currentDate <= pEnd) {
    const fallback = facilityMap[fallbackFacilityId];
    segments.push({
      facility_id: fallbackFacilityId || 'unknown',
      facility_name: fallback?.name || 'Unknown Facility',
      period_start: toLocalDateStr(currentDate),
      period_end: toLocalDateStr(pEnd),
      days: daysBetweenInclusive(currentDate, pEnd),
      is_gap_fill: true,
    });
  }

  return segments;
}

// ─── Hold adjustment — driven by alias.hold_adjustment_type (no canonical checks) ─
function applyHoldAdjustment(segment, holdEvents, holdAdjustmentType, dailyRate) {
  const baseAmount = Math.round(dailyRate * segment.days * 100) / 100;

  if (!holdAdjustmentType || holdAdjustmentType === 'none') {
    return { adjustedAmount: baseAmount, adjustedDays: segment.days, wasAdjusted: false, notes: null };
  }

  const segStart = parseLocalDate(segment.period_start);
  const segEnd = new Date(parseLocalDate(segment.period_end).getTime() + 86400000); // exclusive

  const overlapping = (holdEvents || []).filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    // hospitalization_only: only adjust for admitted_hospital and discharged_snf
    if (holdAdjustmentType === 'hospitalization_only') {
      if (!['admitted_hospital', 'discharged_snf'].includes(h.hold_reason)) return false;
    }
    return hs < segEnd && he > segStart;
  });

  if (overlapping.length === 0) {
    return { adjustedAmount: baseAmount, adjustedDays: segment.days, wasAdjusted: false, notes: null };
  }

  const billableMsBase = segment.days * 86400000;

  if (holdAdjustmentType === 'recuperative_rules') {
    // Calendar-day based: first hold day = billed, subsequent hold days = $0, return day = billed
    let billableDays = segment.days;

    for (const h of overlapping) {
      const hStartDate = parseLocalDate(h.hold_start.slice(0, 10)); // extract date only
      const hEndDate = h.hold_end ? parseLocalDate(h.hold_end.slice(0, 10)) : null;

      // Clip to segment
      const holdDayStart = new Date(Math.max(hStartDate.getTime(), segStart.getTime()));
      const holdDayEnd = hEndDate ? new Date(Math.min(hEndDate.getTime(), segEnd.getTime())) : segEnd;

      // Deduct days: exclude first hold day and return day (both billed at full rate)
      if (holdDayStart <= holdDayEnd) {
        const firstHoldDay = holdDayStart;
        const returnDay = holdDayEnd;
        const middleDaysStart = new Date(firstHoldDay.getTime() + 86400000);

        if (middleDaysStart <= returnDay) {
          const middleDays = daysBetweenInclusive(middleDaysStart, returnDay) - 1;
          billableDays -= Math.max(0, middleDays);
        }
      }
    }

    const adjustedDays = Math.max(0, billableDays);
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;
    const holdDesc = overlapping.map(h => `${fmtDate(h.hold_start)}–${h.hold_end ? fmtDate(h.hold_end) : 'present'}`).join(', ');
    return {
      adjustedAmount, adjustedDays, wasAdjusted,
      notes: wasAdjusted ? `Hold: ${holdDesc}. Recuperative rules: first and return days billed, middle days $0.` : null,
    };
  }

  if (holdAdjustmentType === 'long_term_rules') {
    let adjustedMs = billableMsBase;
    for (const h of overlapping) {
      const hs = new Date(h.hold_start);
      const he = h.hold_end ? new Date(h.hold_end) : new Date();
      const clippedStart = new Date(Math.max(hs.getTime(), segStart.getTime()));
      const clippedEnd = new Date(Math.min(he.getTime(), segEnd.getTime()));
      const tier1End = new Date(hs.getTime() + 15 * 86400000);
      const tier2End = new Date(hs.getTime() + 31 * 86400000);
      const clip = (a, b) => {
        const s = Math.max(a.getTime(), clippedStart.getTime());
        const e = Math.min(b.getTime(), clippedEnd.getTime());
        return Math.max(0, e - s);
      };
      adjustedMs -= clip(tier1End, tier2End) * 0.5; // 50% for days 15–31
      adjustedMs -= clip(tier2End, clippedEnd);     // $0 after day 31
    }
    const adjustedDays = Math.round((Math.max(0, adjustedMs / 86400000)) * 100) / 100;
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;
    const holdDesc = overlapping.map(h => `${fmtDate(h.hold_start)}–${h.hold_end ? fmtDate(h.hold_end) : 'present'}`).join(', ');
    return {
      adjustedAmount, adjustedDays, wasAdjusted,
      notes: wasAdjusted ? `Hold: ${holdDesc}. Long-term rules: 100% d0–15, 50% d15–31, $0 after d31.` : null,
    };
  }

  if (holdAdjustmentType === 'hospitalization_only') {
    // Same as recuperative_rules but only triggers for admitted_hospital/discharged_snf (filtered above)
    let deductMs = 0;
    for (const h of overlapping) {
      const hs = new Date(h.hold_start);
      const he = h.hold_end ? new Date(h.hold_end) : new Date();
      const clippedStart = new Date(Math.max(hs.getTime(), segStart.getTime()));
      const clippedEnd = new Date(Math.min(he.getTime(), segEnd.getTime()));
      if (clippedStart < clippedEnd) deductMs += clippedEnd - clippedStart;
    }
    const adjustedMs = Math.max(0, billableMsBase - deductMs);
    const adjustedDays = Math.round((adjustedMs / 86400000) * 100) / 100;
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;
    return {
      adjustedAmount, adjustedDays, wasAdjusted,
      notes: wasAdjusted ? `Hospitalization hold applied — billing paused for admitted/SNF days.` : null,
    };
  }

  if (holdAdjustmentType === 'manual_override') {
    // Flag for manual review — charge full amount but annotate
    return {
      adjustedAmount: baseAmount, adjustedDays: segment.days, wasAdjusted: false,
      notes: `Manual override: hold event present — review required.`,
    };
  }

  return { adjustedAmount: baseAmount, adjustedDays: segment.days, wasAdjusted: false, notes: null };
}

// ─── Invoice number claim ─────────────────────────────────────────────────────
async function claimInvoiceNumber(base44, { llc_id, customer_id, date, resident_id, billing_profile_id, facility_id, payer_alias_id }) {
  let llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id });
  if (!llcs || llcs.length === 0) throw new Error(`LLC not found for llc_id: ${llc_id}`);
  const llc = llcs[0];
  const llcCode = (llc.llc_id || llc.name || llc_id).toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
  const year = date.slice(0, 4);
  const prefix = `${llcCode}-INV-${year}-`;

  const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id });
  let maxSeq = 0;
  for (const inv of allInvoices) {
    if (inv.number?.startsWith(prefix)) {
      const seq = parseInt(inv.number.slice(prefix.length), 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const invoiceNumber = `${prefix}${(maxSeq + 1 + attempt).toString().padStart(4, '0')}`;
    if (allInvoices.some(inv => inv.number === invoiceNumber)) continue;
    const draft = await base44.asServiceRole.entities.AccountingInvoice.create({
      llc_id, customer_id, number: invoiceNumber, date, status: 'draft',
      invoice_type: 'standard', total: 0, subtotal: 0, tax: 0, balance: 0, amount_paid: 0,
      ...(resident_id && { resident_id }),
      ...(billing_profile_id && { billing_profile_id }),
      ...(facility_id && { facility_id }),
      ...(payer_alias_id && { payer_alias_id }),
    });

    // Phase 0.6 Fix 4: post-claim collision verification. Re-query for non-void
    // invoices with the same llc_id+number. If multiple exist (concurrent
    // writer claimed the same number), sort by created_date; earliest wins.
    // If we're not the earliest, void our draft and retry with the next seq.
    const sameNumber = await base44.asServiceRole.entities.AccountingInvoice.filter({
      llc_id,
      number: invoiceNumber,
      status: { $nin: ['void'] },
    });
    if (sameNumber.length > 1) {
      const sorted = [...sameNumber].sort((a, b) =>
        new Date(a.created_date || 0).getTime() - new Date(b.created_date || 0).getTime()
      );
      const earliest = sorted[0];
      if (earliest.id !== draft.id) {
        // We lost the race — void our draft and try the next sequence.
        console.warn(`[recurringBillingRun.claimInvoiceNumber] Collision on ${invoiceNumber}; voiding our draft (id=${draft.id}); earliest=${earliest.id}; retrying.`);
        try {
          await base44.asServiceRole.entities.AccountingInvoice.update(draft.id, {
            status: 'void',
            notes: 'Voided: invoice number collision (concurrent claim by another writer)',
          });
        } catch (voidErr) {
          console.warn(`[recurringBillingRun.claimInvoiceNumber] Failed to void colliding draft ${draft.id}: ${voidErr.message}`);
        }
        // Reload allInvoices so the next attempt sees the winner and skips its number.
        allInvoices.push(...sameNumber);
        continue;
      }
      // We're the earliest — keep our draft.
      console.warn(`[recurringBillingRun.claimInvoiceNumber] Collision on ${invoiceNumber} but we are the earliest (id=${draft.id}); keeping.`);
    }

    return { id: draft.id, invoice_number: invoiceNumber };
  }
  throw new Error('Could not claim unique invoice number after retries.');
}

// ─── Main handler ─────────────────────────────────────────────────────────────
// ── Batch-safe budget (Base44 platform rate-limit defense) ──────────────
// On 2026-05-15 the 6:00 AM run hit the Base44 rate limit after 29.1s while
// processing 18 invoices (a 15th-of-month MasterCare semi-monthly heavy day).
// Base44 does not surface a programmatic rate-limit header, so we use an
// elapsed-time heuristic with a safety margin under the observed failure
// point. When the budget is exhausted we exit gracefully having processed
// what we could; the next scheduled run picks up remaining profiles via
// the existing next_invoice_date / period idempotency guards.
const BUDGET_MS = 25_000; // ~5s margin below the observed 29.1s rate-limit cutoff

Deno.serve(async (req) => {
  const runTimestamp = new Date();
  const runStartMs = Date.now();
  // PT-locked: runDateStr is always Pacific Time — never UTC
  const runDateStr = todayPT();

  const LOG = '[recurringBillingRun]';

  try {
    const base44 = createClientFromRequest(req);

    let isAdmin = false;
    let currentUser = null;
    try { currentUser = await base44.auth.me(); isAdmin = currentUser?.role === 'admin'; } catch { isAdmin = true; }
    if (!isAdmin) return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });

    console.log(`${LOG} run date=${runDateStr}`);

    // Load all due profiles
    const allProfiles = await base44.asServiceRole.entities.BillingProfile.filter({
      recurring_enabled: true, status: 'active', billing_active: true,
    });
    const candidateProfiles = allProfiles.filter(p => p.next_invoice_date && p.next_invoice_date <= runDateStr);
    console.log(`${LOG} candidates=${candidateProfiles.length}`);

    if (candidateProfiles.length === 0) {
      await base44.asServiceRole.entities.BillingRun.create({
        run_date: runDateStr,
        run_timestamp: runTimestamp.toISOString(),
        status: 'success',
        total_invoices_created: 0,
        total_residents_processed: 0,
        total_residents_failed: 0,
        total_profiles_processed: 0,
        total_profiles_skipped: 0,
        alert_created: false,
        notifications_sent: [],
        completion_timestamp: new Date().toISOString(),
      });
      return Response.json({ message: 'No profiles due today.', generated: 0, skipped: 0 });
    }

    // Load support data in parallel
    const residentIds = [...new Set(candidateProfiles.map(p => p.resident_id))];
    const [residents, payerAliases, customers, allHoldEvents, allFacilities, allBeds, allRooms, allAssignments] = await Promise.all([
      base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: { $in: ['active', 'returned'] } }),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
      base44.asServiceRole.entities.Assignment.filter({
        resident_id: { $in: residentIds },
        status: { $in: ['active', 'completed'] },
      }),
    ]);

    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const bedMap = Object.fromEntries(allBeds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(allRooms.map(r => [r.id, r]));

    const holdsByResident = {};
    for (const h of allHoldEvents) {
      if (!holdsByResident[h.resident_id]) holdsByResident[h.resident_id] = [];
      holdsByResident[h.resident_id].push(h);
    }
    const assignmentsByResident = {};
    for (const a of allAssignments) {
      if (!assignmentsByResident[a.resident_id]) assignmentsByResident[a.resident_id] = [];
      assignmentsByResident[a.resident_id].push(a);
    }

    const generated = [];
    const skipped = [];

    // Group profiles by resident for atomic per-resident execution
    const profilesByResident = {};
    for (const p of candidateProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    // Batch-safe partial-completion tracking. Set to true when the budget is
    // exhausted; loop breaks, and remaining residents are reported via
    // SystemAlert and the BillingRun row for follow-up runs.
    let budgetExhausted = false;
    let processedResidentCount = 0;
    const residentIdList = Object.keys(profilesByResident);

    for (const residentId in profilesByResident) {
      // Per-resident budget check. Idempotency: profiles we have not yet
      // touched still have their original next_invoice_date, so the next
      // scheduled run sees them as candidates and resumes work. Profiles
      // already processed had next_invoice_date advanced after successful
      // invoice creation (see lines further below) and are skipped on
      // subsequent runs by the same `nid <= runDateStr` filter.
      if (Date.now() - runStartMs > BUDGET_MS) {
        budgetExhausted = true;
        const remaining = residentIdList.length - processedResidentCount;
        console.warn(`${LOG} BUDGET_EXHAUSTED at ${((Date.now() - runStartMs) / 1000).toFixed(1)}s — processed ${processedResidentCount}/${residentIdList.length} residents, ${remaining} remaining; exiting gracefully for next run to pick up`);
        break;
      }
      processedResidentCount++;
      const resident = residentMap[residentId];
      if (!resident) { skipped.push({ resident_id: residentId, reason: 'Resident not found' }); continue; }
      // llc_id is NOT sourced from resident — it is derived per-invoice from the facility chain

      const residentProfiles = profilesByResident[residentId];
      const residentHolds = holdsByResident[residentId] || [];
      const residentAssignments = assignmentsByResident[residentId] || [];

      const invoicesToCreate = [];

      for (const profile of residentProfiles) {
        // Resolve PayerAlias
        const alias = profile.payer_alias_id
          ? payerAliases.find(a => a.id === profile.payer_alias_id)
          : (payerAliases.find(a => a.canonical?.toLowerCase() === profile.payer_name?.toLowerCase().replace(/\s+/g, '_'))
            || payerAliases.find(a => a.alias?.toLowerCase() === profile.payer_name?.toLowerCase()));

        const customer = alias
          ? customers.find(c => c.canonical_key === alias.canonical)
            || customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase())
          : null;

        if (!alias?.id || !customer?.id) {
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `No payer alias/customer for "${profile.payer_name}"` });
          continue;
        }

        // ── AUTOMATION GATE: Check if this payer alias has automation enabled ──
        if (!alias.automation_enabled) {
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `${alias.alias}: automation_enabled=false — skipping` });
          continue;
        }

        // ── LOA EXPIRATION HARD BLOCK ───────────────────────────────────────
        // Profiles with authorization_required=true must not generate invoices
        // once authorization_exp_date has passed. Fires a persistent SystemAlert
        // (one per profile, not per cycle) and continues — billing will resume
        // automatically when the LOA is renewed (no billing_active flip).
        if (
          profile.authorization_required &&
          profile.authorization_exp_date &&
          runDateStr > profile.authorization_exp_date
        ) {
          const resName = `${resident.first_name} ${resident.last_name}`;
          const expDate = profile.authorization_exp_date;
          const skipMsg = `Skipped invoice generation for ${resName} — LOA expired on ${expDate}`;
          console.log(`${LOG} ⛔ ${skipMsg}`);
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason: skipMsg });

          const blockKey = `loa_blocked_${profile.id}`;
          try {
            const existingBlock = await base44.asServiceRole.entities.SystemAlert.filter({
              context_key: blockKey,
              resolved_at: null,
            });
            if (!existingBlock || existingBlock.length === 0) {
              const facId = resident?.assigned_facility_id || null;
              const llcId = facId ? deriveLlcIdFromFacility(facId, facilityMap) : null;
              await base44.asServiceRole.entities.SystemAlert.create({
                alert_domain: 'billing',
                alert_type: 'loa_expired_invoice_blocked',
                severity: 'critical',
                resident_id: residentId,
                facility_id: facId || undefined,
                llc_id: llcId || undefined,
                triggered_at: new Date().toISOString(),
                triggered_by_action: 'recurringBillingRun',
                title: `Invoice generation halted: ${resName} — LOA expired ${expDate}`,
                description: `LOA expiration is ${expDate}. New invoices will not generate until LOA is renewed. Click to view profile and renew.`,
                action_url: `/residents/${residentId}?tab=billing`,
                context_key: blockKey,
                notify_roles: ['accounting_manager'],
              });
            }
          } catch (alertErr) {
            console.warn(`${LOG} could not upsert loa_expired_invoice_blocked alert for profile ${profile.id}: ${alertErr.message}`);
          }
          continue;
        }

        // ── LOA path: admission-anchored, CAPPED invoice count (Kaiser + Sutter) ─
        const isLoaAnchored = alias.invoice_schedule === 'admission_date_anchored' && alias.max_invoices;

        // ── Admission-anchored RECURRING path (ASC, CalAIM) — no invoice cap ──
        // 30-day cycles anchored to profile.start_date.
        // Invoice generates 10 days before cycle end → next_invoice_date = period_end - 9.
        // Delivery: portal (not_sent). Bookkeeping alert fires on each generation if alias.alert_bookkeeping_on_generation.
        const isAdmissionAnchoredRecurring = alias.invoice_schedule === 'admission_date_anchored' && !alias.max_invoices;

        if (isAdmissionAnchoredRecurring) {
          // Determine which cycle we are in based on profile.start_date
          const anchorDate = profile.start_date; // ASC-assigned start date — staff entered, not move-in
          const periodDays = alias.billing_period_days || 30;

          // Find current cycle: the cycle whose period_end - 9 <= today (i.e. next_invoice_date is due)
          // Cycle N (0-indexed): period_start = anchor + N*periodDays, period_end = anchor + N*periodDays + (periodDays-1)
          const anchorD = parseLocalDate(anchorDate);
          const todayD = parseLocalDate(runDateStr);

          // Walk cycles until we find the one whose next_invoice_date (period_end - 9) <= today
          let cycleStart = null, cycleEnd = null;
          for (let n = 0; n < 1000; n++) {
            const cs = new Date(anchorD);
            cs.setDate(cs.getDate() + n * periodDays);
            const ce = new Date(cs);
            ce.setDate(ce.getDate() + periodDays - 1);
            const invoiceGenDate = new Date(ce);
            invoiceGenDate.setDate(invoiceGenDate.getDate() - 9); // 10 days before end
            if (toLocalDateStr(invoiceGenDate) <= runDateStr) {
              cycleStart = cs;
              cycleEnd = ce;
            } else {
              break; // future cycle — stop
            }
          }

          if (!cycleStart) {
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `ASC/CalAIM: no cycle due yet for anchor=${anchorDate}` });
            continue;
          }

          const periodStartStr = toLocalDateStr(cycleStart);
          const periodEndStr = toLocalDateStr(cycleEnd);

          // Idempotency: skip if invoice already exists for this cycle
          const existingCycle = await base44.asServiceRole.entities.AccountingInvoice.filter({
            billing_profile_id: profile.id,
            period_start: periodStartStr,
            period_end: periodEndStr,
            status: { $nin: ['void'] },
          });
          if (existingCycle.length > 0) {
            skipped.push({ profile_id: profile.id, reason: `ASC/CalAIM: already invoiced for cycle ${periodStartStr}–${periodEndStr}` });
            // Advance next_invoice_date to next cycle's gen date
            const nextCycleEnd = new Date(cycleEnd);
            nextCycleEnd.setDate(nextCycleEnd.getDate() + periodDays);
            const nextGenDate = new Date(nextCycleEnd);
            nextGenDate.setDate(nextGenDate.getDate() - 9);
            await base44.asServiceRole.entities.BillingProfile.update(profile.id, { next_invoice_date: toLocalDateStr(nextGenDate) });
            continue;
          }

          // Resolve facility from assignment active on period_start
          const ascFacRes = resolveCalendarBasedFacility(residentAssignments, periodStartStr, bedMap, roomMap, facilityMap, resident.assigned_facility_id);
          const facility_id = ascFacRes.facility_id;
          const facility_name = ascFacRes.facility_name;

          if (!facility_id || facility_id === 'unknown') {
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `ASC/CalAIM: no resolvable assignment on period_start ${periodStartStr}` });
            continue;
          }

          const invoiceLlcId = deriveLlcIdFromFacility(facility_id, facilityMap);
          if (!invoiceLlcId) {
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `ASC/CalAIM: cannot resolve LLC from facility_id=${facility_id}` });
            continue;
          }

          const amount = profile.rate_amount; // flat monthly/period rate
          const todayInvoiceDate = runDateStr;
          // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
          const dueDate = calcDueDate(todayInvoiceDate, alias?.payment_terms_days ?? profile.pay_terms ?? 30);
          const displayFacilityName = (facility_name || '').replace(/^#\d+\s*/, '').trim();

          const claimRes = await claimInvoiceNumber(base44, {
            llc_id: invoiceLlcId, customer_id: customer.id,
            date: todayInvoiceDate, resident_id: residentId,
            billing_profile_id: profile.id, facility_id, payer_alias_id: alias.id,
          });

          await base44.asServiceRole.entities.AccountingInvoice.update(claimRes.id, {
            billing_profile_id: profile.id, payer_alias_id: alias.id, facility_id,
            date: todayInvoiceDate, due_date: dueDate,
            period_start: periodStartStr, period_end: periodEndStr,
            subtotal: amount, tax: 0, total: amount, balance: amount, amount_paid: 0,
            status: 'open', invoice_type: 'standard',
            delivery_email: null,
            delivery_status: 'portal_required', // portal payer — surfaced in Portal Queue
            scheduled_send_at: null,
            notes: `${alias.alias} — ${displayFacilityName} | ${periodStartStr}–${periodEndStr} | Admission-anchored 30-day cycle | Portal upload required`,
            last_edited_at: new Date().toISOString(),
          });

          await base44.asServiceRole.entities.InvoiceLineItem.create({
            invoice_id: claimRes.id,
            description: `${alias.alias} | ${periodStartStr}–${periodEndStr} | ${displayFacilityName} | 30-day cycle`,
            quantity: periodDays, unit_price: Math.round((amount / periodDays) * 100) / 100,
            amount, period_start: periodStartStr, period_end: periodEndStr,
          });

          // Bookkeeping alert if configured on alias
          if (alias.alert_bookkeeping_on_generation) {
            const resName = `${resident.first_name} ${resident.last_name}`;
            await base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'billing_setup',
              alert_type: 'bookkeeping_review_required',
              severity: 'info',
              resident_id: residentId,
              facility_id,
              triggered_at: new Date().toISOString(),
              triggered_by_action: 'recurringBillingRun',
              title: `${alias.alias} Invoice Generated — Bookkeeping Review: ${resName}`,
              description: `Invoice ${claimRes.invoice_number} generated for ${alias.alias} cycle ${periodStartStr}–${periodEndStr}. Upload to portal and post payment when received.`,
              action_url: `/residents/${residentId}?tab=billing`,
              context_key: `bookkeeping_${claimRes.id}`,
              notify_roles: ['accounting_manager'],
            });
          }

          // Advance next_invoice_date to next cycle gen date (period_end of next cycle - 9)
          const nextCycleEnd = new Date(cycleEnd);
          nextCycleEnd.setDate(nextCycleEnd.getDate() + periodDays);
          const nextGenDate = new Date(nextCycleEnd);
          nextGenDate.setDate(nextGenDate.getDate() - 9);
          await base44.asServiceRole.entities.BillingProfile.update(profile.id, { next_invoice_date: toLocalDateStr(nextGenDate) });

          generated.push({
            invoice_number: claimRes.invoice_number,
            billing_type: 'admission_anchored_recurring',
            resident_id: residentId, facility_name,
            payer: alias.alias, amount,
            period: `${periodStartStr} → ${periodEndStr}`,
            hold_adjusted: false,
          });
          console.log(`${LOG} ✓ ${claimRes.invoice_number} | admission_anchored_recurring | ${alias.alias} | ${periodStartStr}→${periodEndStr} | $${amount}`);
          continue;
        }

        if (isLoaAnchored) {
          const alreadyGenerated = profile.invoices_generated ?? 0;
          const maxInvoices = profile.max_invoices ?? alias.max_invoices ?? 2;
          const loaFunctionName = alias.canonical === 'sutter' ? 'generateSutterLOAInvoice' : 'generateKaiserLOAInvoice';
          const loaLabel = alias.alias || 'LOA';

          // If already at max, deactivate and skip.
          if (alreadyGenerated >= maxInvoices) {
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `${loaLabel} LOA: ${maxInvoices} invoices already generated — deactivating billing.` });
            await base44.asServiceRole.entities.BillingProfile.update(profile.id, { billing_active: false });
            continue;
          }

          // Hold check: if hold_services = true and active hold exists, defer
          if (profile.hold_services) {
            const activeHolds = (residentHolds || []).filter(h => h.status === 'active');
            if (activeHolds.length > 0) {
              skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `${loaLabel} Invoice ${alreadyGenerated + 1} deferred — active hold. Will retry daily.` });
              continue;
            }
          }

          // Delegate to the appropriate LOA invoice generator
          try {
            const result = await base44.asServiceRole.functions.invoke(loaFunctionName, {
              billing_profile_id: profile.id,
              invoice_number: alreadyGenerated + 1,
            });
            if (result?.skipped) {
              skipped.push({ resident_id: residentId, profile_id: profile.id, reason: result.reason || `${loaLabel} invoice skipped` });
            } else if (result?.success) {
              generated.push({
                invoice_number: result.invoice_number,
                billing_type: `${alias.canonical}_loa`,
                resident_id: residentId,
                payer: alias.alias,
                amount: result.amount,
                period: result.period,
                hold_adjusted: false,
              });
            }
          } catch (err) {
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `${loaLabel} LOA generation failed: ${err.message}` });
          }
          continue; // skip standard billing paths below
        }

        // Read billing behavior from PayerAlias config — NO hardcoded canonical checks
        const billingType = alias.billing_type || 'usage_based'; // default to usage_based for safety
        const prorateAllowed = alias.proration_allowed !== false;  // default true
        const holdAdjType = alias.hold_adjustment_type || 'none';
        const isReverse = alias.billing_period_direction === 'reverse';
        const frequency = profile.recurring_frequency || 'monthly';
        const invoiceDate = profile.next_invoice_date;
        const dailyRate = profile.rate_type === 'daily' ? profile.rate_amount : (profile.rate_amount / 30);

        const { periodStart, periodEnd } = computeBillingPeriod(invoiceDate, frequency, isReverse);
        const periodStartStr = toLocalDateStr(periodStart);
        const periodEndStr = toLocalDateStr(periodEnd);

        // ── Validate billing profile is valid for this period ────────────────
        if (profile.status !== 'active') {
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `BillingProfile status=${profile.status} (must be active)` });
          continue;
        }
        // start_date > period_start guard: applies to calendar_based only.
        // calendar_based bills full periods and cannot honor a mid-period start_date
        // (the calendar_based path generates a separate prorated stub when needed).
        // usage_based clips to the assignment chain via deriveUsageBasedSegments —
        // pre-admission days appear as gap-fills with facility_id='unknown' and are
        // filtered out at LLC derivation, so a mid-period move-in produces exactly
        // one segment-aligned invoice for the actual stay days.
        //
        // Skip-and-warn (not clamp): if next_invoice_date was set inconsistently
        // with start_date, it usually signals a data integrity issue (manual edit,
        // migration mistake, or upstream bug). We do NOT silently clamp — that
        // would mask the underlying bug. Instead we skip the invoice and emit a
        // BillingAuditLog entry so the issue surfaces in audit review.
        if (billingType === 'calendar_based' && profile.start_date && profile.start_date > periodStartStr) {
          const reason = `BillingProfile start_date (${profile.start_date}) is after period_start (${periodStartStr})`;
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason });
          try {
            await base44.asServiceRole.entities.BillingAuditLog.create({
              resident_id: residentId,
              entity_type: 'BillingProfile',
              entity_id: profile.id,
              action: 'edited',
              performed_by: backendActorLabel(currentUser, 'recurringBillingRun'),
              performed_at: new Date().toISOString(),
              notes: `recurringBillingRun skipped: next_invoice_date ${profile.next_invoice_date} earlier than profile.start_date ${profile.start_date}. Investigate — possible data integrity issue.`,
              field_changes: JSON.stringify({
                profile_id: profile.id,
                resident_id: residentId,
                next_invoice_date: profile.next_invoice_date,
                start_date: profile.start_date,
                period_start_attempted: periodStartStr,
              }),
            });
          } catch (auditErr) {
            console.warn(`${LOG} could not write BillingAuditLog for start_date>period_start skip: ${auditErr.message}`);
          }
          continue;
        }
        if (profile.end_date && profile.end_date < periodEndStr) {
          skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `BillingProfile end_date (${profile.end_date}) is before period_end (${periodEndStr})` });
          continue;
        }

        console.log(`${LOG} resident=${residentId} profile=${profile.id} payer=${alias.alias} billing_type=${billingType} period=${periodStartStr}→${periodEndStr}`);

        if (billingType === 'calendar_based') {
          // ── CALENDAR_BASED PATH ────────────────────────────────────────────
          // One invoice for full period, facility from assignment active on period_start
          // No proration, no hold adjustment, no segment splitting

          // Widened idempotency: skip the standard period invoice if any existing non-void
          // invoice on this profile already covers ANY part of the standard period. This
          // catches cases where the trigger or sweep generated a prorated_admission invoice
          // covering through the end of this period (so the standard period is already paid for).
          //
          // Overlap rule: existing.period_start ≤ new.period_end AND existing.period_end ≥ new.period_start.
          // Equivalent to "NOT (existing.end < new.start OR existing.start > new.end)".
          // Empty drafts (null period) are ignored — they're transient.
          const profileInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
            billing_profile_id: profile.id,
            status: { $nin: ['void'] },
          });
          const overlapping = profileInvoices.find(inv =>
            inv.period_start && inv.period_end &&
            inv.period_start <= periodEndStr &&
            inv.period_end >= periodStartStr
          );
          if (overlapping) {
            const reason = `Standard period ${periodStartStr}–${periodEndStr} already covered by ${overlapping.number} (${overlapping.period_start}→${overlapping.period_end})`;
            skipped.push({ profile_id: profile.id, reason });
            // Advance nid — the existing invoice is proof this period was billed.
            try {
              const next = advanceNextInvoiceDate(profile.next_invoice_date, frequency, isReverse);
              await base44.asServiceRole.entities.BillingProfile.update(profile.id, { next_invoice_date: next });
              console.log(`${LOG} ${reason} — advanced nid ${profile.next_invoice_date} → ${next}`);
            } catch (advErr) {
              console.warn(`${LOG} Could not advance nid for overlap-skipped profile ${profile.id}: ${advErr.message}`);
            }
            // Audit-log the skip so the boundary decision is on the record.
            try {
              await base44.asServiceRole.entities.BillingAuditLog.create({
                resident_id: residentId,
                entity_type: 'BillingProfile',
                entity_id: profile.id,
                action: 'edited',
                performed_by: backendActorLabel(currentUser, 'recurringBillingRun'),
                performed_at: new Date().toISOString(),
                notes: `Standard period already covered by existing invoice ${overlapping.number}`,
                field_changes: JSON.stringify({
                  attempted_period_start: periodStartStr,
                  attempted_period_end: periodEndStr,
                  blocking_invoice_number: overlapping.number,
                  blocking_period_start: overlapping.period_start,
                  blocking_period_end: overlapping.period_end,
                }),
              });
            } catch (auditErr) {
              console.warn(`${LOG} could not write BillingAuditLog for overlap skip: ${auditErr.message}`);
            }
            continue;
          }

          // Determine facility from assignment active on period_start — no fallback to resident field
          const calFacRes = resolveCalendarBasedFacility(
            residentAssignments, periodStartStr, bedMap, roomMap, facilityMap, null
          );
          if (!calFacRes.facility_id || calFacRes.facility_id === 'unknown') {
            // No assignment found — do NOT advance next_invoice_date; log failure for retry
            skipped.push({ resident_id: residentId, profile_id: profile.id, reason: `No resolvable assignment on period_start ${periodStartStr}` });
            continue;
          }
          const { facility_id, facility_name } = calFacRes;

          // Full period amount — no proration regardless of proration_allowed.
          // Monthly rate: use rate_amount directly to avoid IEEE 754 rounding from (rate/days)*days.
          // Daily rate: multiply by actual days in the period.
          const totalDays = daysBetweenInclusive(periodStart, periodEnd);
          const amount = profile.rate_type === 'monthly'
            ? profile.rate_amount
            : Math.round(dailyRate * totalDays * 100) / 100;
          // Fix A: persisted invoice.date is runDateStr (line 1199); base due_date on the
          // same date so audited net-days = alias.payment_terms_days, not (next_invoice_date - today) + N.
          // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
          const dueDate = calcDueDate(runDateStr, alias?.payment_terms_days ?? profile.pay_terms ?? 30);
          // Portal-upload payers must NEVER auto-email — route to not_sent
          const isPortalPayer = alias.requires_manual_portal_upload || alias.manual_only;

          // Email resolution priority: profile contact > profile payer > alias invoice > alias default
          const deliveryEmail = (!isPortalPayer)
            ? (profile.billing_contact_email 
                || profile.payer_email 
                || alias.invoice_email 
                || alias.default_invoice_email 
                || resident.responsible_party_email 
                || null)
            : null;
          if (!isPortalPayer && !deliveryEmail) {
            console.warn(`${LOG} resident=${residentId} profile=${profile.id} has no delivery email in any field — invoice will be created but not sent`);
          }
          if (isPortalPayer) {
            console.log(`${LOG} resident=${residentId} profile=${profile.id} payer=${alias.alias} — portal payer, routing to not_sent`);
          }

          // ── First-period catch-up (prorated admission) invoice — REMOVED (Phase 0.6 Option AA) ──
          //
          // Prorated admission invoices are produced exclusively by
          // triggerCatchUpOnProfileCreate (on BillingProfile create) and
          // sweepMissedAdmissionInvoices (daily backstop). recurringBillingRun
          // never produces prorated_admission invoices to avoid the
          // trigger-recurring race condition where both functions could
          // iterate the same backdated profile concurrently and write
          // overlapping invoices.
          //
          // Single-producer architecture per concern:
          //   - prorated_admission: trigger (primary) + sweep (backstop)
          //   - standard period:    recurringBillingRun (only)
          //
          // The widened standard-period idempotency below (was PR #63) plus
          // Fix 2 materialization-time recheck (was PR #65) ensure the
          // standard period is never duplicated when a prorated_admission
          // catch-up already covers it. See the `for (const inv of
          // invoicesToCreate)` loop further down for both layers.

          invoicesToCreate.push({
            type: 'calendar_based',
            profile, alias, customer, resident,
            invoiceDate, dueDate, dailyRate,
            periodStartStr, periodEndStr,
            facility_id, facility_name,
            totalDays, amount,
            wasAdjusted: false,
            deliveryEmail,
            notes: `Auto-generated ${frequency} invoice — ${alias.alias} | ${periodStartStr} to ${periodEndStr} | Full period (${totalDays}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''})`,
          });

        } else {
          // ── USAGE_BASED PATH ───────────────────────────────────────────────
          // Derive assignment segments within billing window
          // Prorate by days, apply hold_adjustment_type per segment

          // Derive segments from assignment chain — no fallback to resident.assigned_facility_id
          let segments = deriveUsageBasedSegments(
            residentAssignments, periodStartStr, periodEndStr,
            null, facilityMap, bedMap, roomMap
          );

          // ── EXISTING-RESIDENT IMPORT CLIP ───────────────────────────────
          // Imports declare a billing_start_date that may fall mid-segment.
          // Without clipping, deriveUsageBasedSegments would emit a segment
          // covering days before profile.start_date — backdated billing for
          // service that was already billed externally. We clip every segment
          // whose start is earlier than profile.start_date so the billable
          // portion begins at the declared boundary. Segments fully before
          // start_date are dropped.
          //
          // Audit: write ONE entry per profile per run when any clip happens
          // (don't spam — segment counts can be high).
          if (profile.activation_mode === 'existing_resident_import' && profile.start_date) {
            const startD = parseLocalDate(profile.start_date);
            const original = segments;
            const clipped = [];
            let firstClippedSeg = null;
            for (const seg of original) {
              if (seg.period_start < profile.start_date) {
                if (firstClippedSeg === null) firstClippedSeg = { ...seg };
                const segEnd = parseLocalDate(seg.period_end);
                if (startD > segEnd) {
                  // Entire segment is before billing start — drop it
                  continue;
                }
                clipped.push({
                  ...seg,
                  period_start: profile.start_date,
                  days: daysBetweenInclusive(startD, segEnd),
                });
              } else {
                clipped.push(seg);
              }
            }
            if (firstClippedSeg) {
              try {
                await base44.asServiceRole.entities.BillingAuditLog.create({
                  resident_id: residentId,
                  entity_type: 'BillingProfile',
                  entity_id: profile.id,
                  action: 'edited',
                  performed_by: backendActorLabel(currentUser, 'recurringBillingRun'),
                  performed_at: new Date().toISOString(),
                  notes: 'Usage-based segment clipped to profile.start_date for existing_resident_import. Prevented backdated billing prior to declared billing start.',
                  field_changes: JSON.stringify({
                    original_segment_start: firstClippedSeg.period_start,
                    clipped_segment_start: profile.start_date,
                    profile_id: profile.id,
                    resident_id: residentId,
                    start_date: profile.start_date,
                  }),
                });
              } catch (auditErr) {
                console.warn(`${LOG} could not write BillingAuditLog for usage-based clip: ${auditErr.message}`);
              }
            }
            segments = clipped;
          }

          for (const segment of segments) {
            // Idempotency per segment
            const existing = await base44.asServiceRole.entities.AccountingInvoice.filter({
              billing_profile_id: profile.id,
              period_start: segment.period_start,
              period_end: segment.period_end,
              status: { $nin: ['void'] },
            });
            if (existing.length > 0) {
              skipped.push({ profile_id: profile.id, reason: `Already invoiced (usage): ${segment.period_start}–${segment.period_end}` });
              continue;
            }

            const holdAdj = prorateAllowed
              ? applyHoldAdjustment(segment, residentHolds, holdAdjType, dailyRate)
              : { adjustedAmount: Math.round(dailyRate * segment.days * 100) / 100, adjustedDays: segment.days, wasAdjusted: false, notes: null };

            // Fix A: persisted invoice.date is runDateStr (line 1199); base due_date on the
            // same date so audited net-days = alias.payment_terms_days, not (next_invoice_date - today) + N.
            // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
            const dueDate = calcDueDate(runDateStr, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

            // Portal-upload payers must NEVER auto-email — route to not_sent
            const isPortalPayerUsage = alias.requires_manual_portal_upload || alias.manual_only;

            // Email resolution priority: profile contact > profile payer > alias invoice > alias default > responsible party
            let deliveryEmail = isPortalPayerUsage
              ? null
              : (profile.billing_contact_email 
                  || profile.payer_email 
                  || alias.invoice_email 
                  || alias.default_invoice_email 
                  || resident.responsible_party_email 
                  || null);
            if (!isPortalPayerUsage && !deliveryEmail) {
              console.warn(`${LOG} resident=${residentId} profile=${profile.id} (payer: ${alias.alias}) has no delivery email in any field — invoice will be created but not sent`);
            }
            if (isPortalPayerUsage) {
              console.log(`${LOG} resident=${residentId} profile=${profile.id} payer=${alias.alias} — portal payer, routing to not_sent`);
            }

            const daysLabel = holdAdj.wasAdjusted ? `${holdAdj.adjustedDays}/${segment.days}d` : `${segment.days}d`;

            invoicesToCreate.push({
              type: 'usage_based',
              profile, alias, customer, resident,
              invoiceDate, dueDate, dailyRate,
              segment,
              facility_id: segment.facility_id,
              facility_name: segment.facility_name,
              periodStartStr: segment.period_start,
              periodEndStr: segment.period_end,
              totalDays: segment.days,
              amount: holdAdj.adjustedAmount,
              adjustedDays: holdAdj.adjustedDays,
              wasAdjusted: holdAdj.wasAdjusted,
              deliveryEmail,
              notes: holdAdj.notes || `Auto-generated recurring invoice — ${alias.alias} | ${segment.facility_name} | ${daysLabel}${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
            });
          }

          // usage_based: date will be advanced only after successful invoice creation below
        }


      }

      if (invoicesToCreate.length === 0) continue;

      // Execute atomically for this resident
      // Track which profiles successfully had at least one invoice created
      const successfullyInvoicedProfileIds = new Set();
      // Count invoices per profile so next_invoice_date can be advanced the
      // instant a profile's FINAL invoice commits (atomicity fix — see below).
      const remainingInvoicesByProfile = new Map();
      for (const inv of invoicesToCreate) {
        remainingInvoicesByProfile.set(inv.profile.id, (remainingInvoicesByProfile.get(inv.profile.id) || 0) + 1);
      }
      try {
        for (const inv of invoicesToCreate) {
          // Derive LLC from the invoice's resolved facility — never from resident.llc_id
          const invoiceLlcId = deriveLlcIdFromFacility(inv.facility_id, facilityMap);
          if (!invoiceLlcId) {
            console.error(`${LOG} Cannot derive llc_id for facility_id=${inv.facility_id} — skipping invoice for ${inv.alias?.alias}`);
            skipped.push({ resident_id: residentId, profile_id: inv.profile.id, reason: `Cannot resolve LLC from facility_id=${inv.facility_id}` });
            // Do NOT advance next_invoice_date — this profile failed
            continue;
          }

          // ─── FIX 2: materialization-time overlap recheck ─────────────────
          // The widened-idempotency check at lines ~908 and the prorated stub's
          // hasPriorAdmissionCatchUp at line ~1023 fetch existing invoices at
          // DECISION time (when we pushed to invoicesToCreate). Between then and
          // now (materialization), another process (trigger, sweep, or a
          // concurrent recurring run) may have committed an overlapping invoice.
          // Re-query immediately before write and skip if so. Defense against
          // the residual race window between decision and write.
          //
          // Overlap rule: existing.period_start ≤ inv.periodEndStr AND
          //               existing.period_end   ≥ inv.periodStartStr.
          // Empty drafts (null period) are ignored — they're transient.
          const liveInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
            billing_profile_id: inv.profile.id,
            status: { $nin: ['void'] },
          });
          const lateOverlap = liveInvoices.find(existing =>
            existing.period_start && existing.period_end &&
            existing.period_start <= inv.periodEndStr &&
            existing.period_end >= inv.periodStartStr
          );
          if (lateOverlap) {
            const reason = `Materialization-time overlap: ${lateOverlap.number} covers ${lateOverlap.period_start}→${lateOverlap.period_end}`;
            console.log(`${LOG} ↳ MATERIALIZE skip ${inv.type} ${inv.periodStartStr}→${inv.periodEndStr} — ${reason}`);
            skipped.push({ resident_id: residentId, profile_id: inv.profile.id, reason });
            try {
              await base44.asServiceRole.entities.BillingAuditLog.create({
                resident_id: residentId,
                entity_type: 'BillingProfile',
                entity_id: inv.profile.id,
                action: 'edited',
                performed_by: backendActorLabel(currentUser, 'recurringBillingRun'),
                performed_at: new Date().toISOString(),
                notes: `Materialization-time overlap recheck blocked invoice creation. Existing ${lateOverlap.number} covers ${lateOverlap.period_start} → ${lateOverlap.period_end}.`,
                field_changes: JSON.stringify({
                  attempted_period_start: inv.periodStartStr,
                  attempted_period_end: inv.periodEndStr,
                  attempted_type: inv.type,
                  blocking_invoice_number: lateOverlap.number,
                  blocking_period_start: lateOverlap.period_start,
                  blocking_period_end: lateOverlap.period_end,
                  blocking_invoice_type: lateOverlap.invoice_type,
                }),
              });
            } catch (auditErr) {
              console.warn(`${LOG} could not write BillingAuditLog for materialization overlap: ${auditErr.message}`);
            }
            continue;
          }

          const claimRes = await claimInvoiceNumber(base44, {
            llc_id: invoiceLlcId,
            customer_id: inv.customer.id,
            date: inv.invoiceDate,
            resident_id: residentId,
            billing_profile_id: inv.profile.id,
            facility_id: inv.facility_id,
            payer_alias_id: inv.alias.id,
          });

          await base44.asServiceRole.entities.AccountingInvoice.update(claimRes.id, {
            billing_profile_id: inv.profile.id,
            payer_alias_id: inv.alias.id,
            facility_id: inv.facility_id,
            date: runDateStr,
            due_date: inv.dueDate,
            period_start: inv.periodStartStr,
            period_end: inv.periodEndStr,
            subtotal: inv.amount,
            tax: 0,
            total: inv.amount,
            balance: inv.amount,
            amount_paid: 0,
            status: 'open',
            // Honor the per-row invoice_type when set (e.g. 'prorated_admission'
            // for the calendar_based prorated stub — used by trigger/sweep/stub
            // idempotency checks via hasPriorAdmissionCatchUp). Default to
            // 'standard' for full-period invoices.
            invoice_type: inv.invoice_type || 'standard',
            delivery_email: inv.deliveryEmail || undefined,
            // Routing: portal payers → portal_required (Portal Queue);
            //         no email and not portal → manual_delivery_required (Manual Delivery Queue);
            //         email present → queued for auto-send.
            delivery_status: (inv.alias?.requires_manual_portal_upload || inv.alias?.manual_only)
              ? 'portal_required'
              : (inv.deliveryEmail ? 'queued' : 'manual_delivery_required'),
            scheduled_send_at: inv.deliveryEmail ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
            notes: inv.notes,
            last_edited_at: new Date().toISOString(),
          });

          // Line item description varies by path. Note: the
          // `calendar_based_prorated` branch was removed in Phase 0.6
          // Option AA — recurringBillingRun no longer produces prorated
          // admission invoices. Trigger and sweep are the only producers.
          const displayFacilityName = (inv.facility_name || '').replace(/^#\d+\s*/, '').trim();
          // Only append "@ $X.XX/d" suffix when the profile bills by daily rate.
          // For monthly-rate profiles the per-day figure was historically baked
          // in even when rate_amount was momentarily null/0 — producing frozen
          // "@ $0.00/d" descriptions. Omit the suffix for non-daily rate_type.
          const rateSuffix = inv.profile?.rate_type === 'daily' ? ` @ $${inv.dailyRate.toFixed(2)}/d` : '';
          const lineItemDesc = inv.type === 'calendar_based'
            ? `${inv.periodStartStr}–${inv.periodEndStr} | ${displayFacilityName} | Full period (${inv.totalDays}d${rateSuffix})`
            : `${inv.periodStartStr}–${inv.periodEndStr} | ${displayFacilityName} | ${inv.wasAdjusted ? `${inv.adjustedDays}/${inv.totalDays}d (hold-adj)` : `${inv.totalDays}d`}${rateSuffix}`;

          await base44.asServiceRole.entities.InvoiceLineItem.create({
            invoice_id: claimRes.id,
            description: lineItemDesc,
            quantity: inv.type === 'calendar_based' ? inv.totalDays : (inv.wasAdjusted ? inv.adjustedDays : inv.totalDays),
            unit_price: inv.dailyRate,
            amount: inv.amount,
            period_start: inv.periodStartStr,
            period_end: inv.periodEndStr,
          });

          // ✅ Invoice successfully created — mark this profile as eligible for date advance
          successfullyInvoicedProfileIds.add(inv.profile.id);

          // Private Pay: no email on file → SystemAlert for manual collection
          if (isPrivatePayAlias(inv.alias) && !inv.deliveryEmail) {
            const resName = `${inv.resident.first_name} ${inv.resident.last_name}`;
            await base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'billing',
              alert_type: 'invoice_no_email',
              severity: 'warning',
              resident_id: residentId,
              facility_id: inv.facility_id,
              triggered_at: new Date().toISOString(),
              triggered_by_action: 'recurringBillingRun',
              title: `${resName} — Invoice requires manual collection (${inv.alias.alias})`,
              description: `No email address on file for this billing profile. Invoice ${claimRes.invoice_number} for ${inv.periodStartStr} to ${inv.periodEndStr} cannot be sent automatically. Manual collection required — call, pickup, or arrange payment with resident/responsible party.`,
              action_url: `/residents/${residentId}?tab=billing`,
              context_key: `invoice_no_email_${claimRes.id}`,
              notify_roles: ['accounting_manager'],
            });
            console.log(`${LOG} ⚠ Private Pay no-email alert: ${claimRes.invoice_number} | ${resName}`);
          }

          generated.push({
            invoice_number: claimRes.invoice_number,
            billing_type: inv.type,
            resident_id: residentId,
            facility_name: inv.facility_name,
            payer: inv.alias.alias || inv.profile.payer_name,
            amount: inv.amount,
            period: `${inv.periodStartStr} → ${inv.periodEndStr}`,
            hold_adjusted: inv.wasAdjusted || false,
          });

          console.log(`${LOG} ✓ ${claimRes.invoice_number} | ${inv.type} | ${inv.alias.alias} | ${inv.periodStartStr}→${inv.periodEndStr} | $${inv.amount}`);

          // ── Atomicity fix (engine-side duplicate-invoice bug) ──────────────
          // Advance next_invoice_date the instant this profile's FINAL invoice
          // for the run commits, in the same await sequence as the invoice
          // write. Previously this was deferred to a post-loop pass; a Base44
          // rate-limit process kill landing in that gap left the invoice
          // committed but next_invoice_date frozen, so the next run re-billed
          // the same period (Vickie/Carlos LLC0010 2026-04-30, Thelma LLC0007).
          // Gating on the LAST invoice (remaining === 0) preserves multi-
          // segment atomicity: a skipped/failed invoice never decrements the
          // counter, so the date is held and the period is retried next run —
          // never advance until ALL of a profile's invoices commit.
          const remainingForProfile = (remainingInvoicesByProfile.get(inv.profile.id) || 1) - 1;
          remainingInvoicesByProfile.set(inv.profile.id, remainingForProfile);
          if (remainingForProfile === 0) {
            const advProfile = residentProfiles.find(p => p.id === inv.profile.id);
            if (advProfile) {
              const advAlias = payerAliases.find(a => a.id === advProfile.payer_alias_id);
              const advReverse = advAlias?.billing_period_direction === 'reverse';
              const advFreq = advProfile.recurring_frequency || 'monthly';
              const next = advanceNextInvoiceDate(advProfile.next_invoice_date, advFreq, advReverse);
              console.log(`${LOG} Advancing next_invoice_date for profile ${advProfile.id}: ${advProfile.next_invoice_date} → ${next}`);
              await base44.asServiceRole.entities.BillingProfile.update(advProfile.id, { next_invoice_date: next });
            }
          }
        }

        // next_invoice_date advancement is now performed inline, the instant
        // each profile's FINAL invoice commits (see the atomicity fix in the
        // loop above). The former deferred post-loop advance passes were
        // removed: they ran after every invoice in invoicesToCreate had already
        // committed, opening a stranding window where a Base44 rate-limit
        // process kill could leave invoices on the books with next_invoice_date
        // frozen — re-billing the same period on the next run.

      } catch (residentErr) {
        console.error(`${LOG} resident ${residentId} cycle failed:`, residentErr.message);
        skipped.push({ resident_id: residentId, reason: `Resident cycle failed: ${residentErr.message}` });
        // next_invoice_date is NOT advanced — the catch block prevents it
      }
    }

    // ── Log BillingRun ────────────────────────────────────────────────────────
    const criticalResidentFailures = [...new Set(skipped.filter(s => s.resident_id && !generated.some(g => g.resident_id === s.resident_id)).map(s => s.resident_id))];
    // Residents that were not touched at all because the budget exhausted before reaching them.
    const remainingResidentIds = budgetExhausted
      ? residentIdList.slice(processedResidentCount)
      : [];
    const runStatus = budgetExhausted
      ? 'partial'
      : (generated.length > 0 && criticalResidentFailures.length === 0 ? 'success' : generated.length > 0 ? 'failure' : 'warning');

    // BillingRun.status enum is {running, success, failure}; map richer
    // runStatus values ('partial', 'warning') down to the closest member.
    const billingRunStatus = (runStatus === 'success') ? 'success'
      : (runStatus === 'partial' && generated.length > 0) ? 'success'
      : 'failure';
    const runRecord = await base44.asServiceRole.entities.BillingRun.create({
      run_date: runDateStr,
      run_timestamp: runTimestamp.toISOString(),
      status: billingRunStatus,
      total_invoices_created: generated.length,
      total_residents_processed: residentIds.length,
      total_residents_failed: criticalResidentFailures.length,
      total_profiles_processed: candidateProfiles.length,
      total_profiles_skipped: skipped.length,
      alert_created: budgetExhausted,
      notifications_sent: [],
      completion_timestamp: new Date().toISOString(),
    });

    // Emit a SystemAlert on partial completion so the daily audit email and
    // future CRM banner pick it up. Severity 'warning' (some work done,
    // remainder will be picked up by the 8 AM / 9 AM scheduled runs).
    if (budgetExhausted) {
      try {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'automation',
          alert_type: 'recurring_billing_partial_completion',
          severity: 'warning',
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'recurringBillingRun',
          title: `Recurring Billing Run partial completion: processed ${generated.length} invoice(s) across ${processedResidentCount}/${residentIdList.length} residents, ${remainingResidentIds.length} residents remaining`,
          description: `Run ${runDateStr} exited gracefully after ${((Date.now() - runStartMs) / 1000).toFixed(1)}s to stay under the Base44 platform rate-limit budget (${BUDGET_MS / 1000}s). Remaining residents will be picked up by the next scheduled run via the existing next_invoice_date idempotency. billing_run_id=${runRecord.id}. Remaining resident IDs: ${remainingResidentIds.join(', ')}.`,
          context_key: `recurring_billing_partial_${runDateStr}_${runRecord.id}`,
          notify_roles: ['accounting_manager', 'app_manager'],
        });
      } catch (alertErr) {
        console.warn(`${LOG} SystemAlert.create failed (non-fatal): ${alertErr?.message}`);
      }
    }

    if (criticalResidentFailures.length > 0) {
      for (const residentId of criticalResidentFailures) {
        const r = residentMap[residentId] || { first_name: 'Unknown', last_name: 'Resident' };
        const reasons = skipped.filter(s => s.resident_id === residentId).map(s => s.reason);
        await base44.asServiceRole.entities.BillingException.create({
          billing_run_id: runRecord.id,
          resident_id: residentId,
          resident_name: `${r.first_name} ${r.last_name}`,
          exception_type: 'critical_failure',
          error_reason: reasons.join(' | '),
          affected_profiles: [],
          status: 'open',
        });
      }
    }

    console.log(`${LOG} DONE date=${runDateStr} generated=${generated.length} skipped=${skipped.length} hold_adjusted=${generated.filter(g => g.hold_adjusted).length}`);

    return Response.json({
      billing_run_id: runRecord.id,
      date: runDateStr,
      status: runStatus,
      generated: generated.length,
      skipped: skipped.length,
      hold_adjusted: generated.filter(g => g.hold_adjusted).length,
      partial_completion: budgetExhausted,
      processed_count: generated.length,
      remaining_count: remainingResidentIds.length,
      remaining_resident_ids: remainingResidentIds,
      elapsed_seconds: Math.round((Date.now() - runStartMs) / 100) / 10,
      details: { generated, skipped },
    });

  } catch (error) {
    console.error(`${LOG} fatal:`, error.message);
    try {
      await base44.asServiceRole.entities.BillingRun.create({
        run_date: runDateStr, run_timestamp: runTimestamp.toISOString(),
        status: 'failure', error_message: error.message,
        alert_created: true, notifications_sent: [],
        completion_timestamp: new Date().toISOString(),
      });
    } catch {}
    try {
      // Re-instantiate the client in the catch scope — `base44` is declared
      // inside the try block so it isn't visible here. createClientFromRequest
      // is cheap.
      const alertClient = createClientFromRequest(req);
      await alertClient.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'automation',
        alert_type: 'recurring_billing_failure',
        severity: 'critical',
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'recurringBillingRun',
        title: `Recurring Billing Run FAILED: ${error.message}`,
        description: `Run ${runDateStr} threw a fatal error after ${((Date.now() - runStartMs) / 1000).toFixed(1)}s. No further invoices generated for this run. Subsequent scheduled runs will retry the same candidate set via the existing next_invoice_date idempotency. Error: ${error.message}`,
        context_key: `recurring_billing_failure_${runDateStr}_${Date.now()}`,
        notify_roles: ['accounting_manager', 'app_manager'],
      });
    } catch {}
    return Response.json({ error: error.message }, { status: 500 });
  }
});