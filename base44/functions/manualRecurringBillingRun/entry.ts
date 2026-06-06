/**
 * manualRecurringBillingRun
 * Manual trigger for recurring billing (testing + operational control).
 *
 * Billing direction:
 *  - REVERSE (arrears): MasterCare payers (recoup, long term, alft)
 *      invoice_date = period END, period_start derived from frequency:
 *      semi_monthly: 15th → 1st–15th;  last day → 16th–last
 *      monthly: last day → 1st–last
 *  - FORWARD: all other payers (invoice_date = period start)
 *
 * Daily rate profiles: baseAmount = rate_amount × days_in_period
 * Monthly rate profiles: baseAmount = rate_amount flat
 *
 * Hold adjustment applied for MasterCare payers.
 *
 * Usage:
 * {
 *   "resident_ids": ["res_123"],         // optional scope
 *   "billing_profile_ids": ["bp_789"],   // optional scope
 *   "facility_ids": ["fac_456"],         // optional scope
 *   "ignore_billing_date": true,         // skip next_invoice_date check
 *   "dry_run": true                      // preview only, no DB writes
 * }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const MASTERCARE_CANONICALS = ["mastercare_recoup", "mastercare_alft", "mastercare_long_term"];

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

/**
 * Compute billing period.
 * Reverse (arrears): invoice_date = period_end
 * Forward: invoice_date = period_start
 */
function computeBillingPeriod(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  const invoiceDate = new Date(y, m - 1, d);

  if (!isReverse) {
    const periodStart = invoiceDate;
    let periodEnd;
    if (frequency === 'semi_monthly') {
      periodEnd = new Date(y, m - 1, d + 15);
    } else {
      periodEnd = new Date(y, m, d);
    }
    return { periodStart, periodEnd };
  }

  // Reverse: invoice_date = period_end
  const periodEnd = invoiceDate;
  let periodStart;
  if (frequency === 'semi_monthly') {
    if (d === 15) {
      periodStart = new Date(y, m - 1, 1);
    } else {
      periodStart = new Date(y, m - 1, 16);
    }
  } else if (frequency === 'monthly') {
    periodStart = new Date(y, m - 1, 1);
  } else {
    periodStart = new Date(y, m - 1, d - 30);
  }
  return { periodStart, periodEnd };
}

/**
 * Advance next_invoice_date.
 * Reverse/semi_monthly: 15th → last of same month; last → 15th of next month
 * Reverse/monthly: last → last of next month
 * Forward/semi_monthly: +15 days
 * Forward/monthly: +1 month
 */
function advanceNextInvoiceDate(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      return toLocalDateStr(new Date(y, m - 1, d + 15));
    }
    return toLocalDateStr(new Date(y, m, d));
  }

  if (frequency === 'semi_monthly') {
    if (d === 15) {
      const lastDay = getLastDayOfMonth(y, m);
      return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    } else {
      let nm = m + 1; let ny = y;
      if (nm > 12) { nm = 1; ny++; }
      return `${ny}-${String(nm).padStart(2, '0')}-15`;
    }
  } else {
    let nm = m + 1; let ny = y;
    if (nm > 12) { nm = 1; ny++; }
    const lastDay = getLastDayOfMonth(ny, nm);
    return `${ny}-${String(nm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
}

function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d + days));
}

function fmtDate(isoStr) {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function computeHoldAdjustment({ baseAmount, dailyRate, periodStart, periodEnd, canonical, pauseLogicType, holdEvents, totalDays }) {
  const isRecoup = canonical === "mastercare_recoup" || pauseLogicType === "recuperative_rules";
  const isLongTerm = canonical === "mastercare_alft" || canonical === "mastercare_long_term";
  // billableMsBase uses inclusive totalDays so hold deductions are from the correct baseline
  const billableMsBase = totalDays * 24 * 60 * 60 * 1000;

  if (!isRecoup && !isLongTerm) {
    return { adjustedAmount: baseAmount, adjustedDays: totalDays, totalDays, notes: null, wasAdjusted: false };
  }

  const overlapping = (holdEvents || []).filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return hs < periodEnd && he > periodStart;
  });

  if (overlapping.length === 0) {
    return { adjustedAmount: baseAmount, adjustedDays: totalDays, totalDays, notes: null, wasAdjusted: false };
  }

  // Strip time — bill by date only (round to midnight), not hours/minutes
  function toMidnight(dt) {
    const d = new Date(dt);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  const intervals = overlapping.map(h => {
    const hsDate = toMidnight(h.hold_start);
    const heDate = h.hold_end ? toMidnight(h.hold_end) : toMidnight(Date.now());
    return {
      holdStart: new Date(Math.max(hsDate.getTime(), toMidnight(periodStart).getTime())),
      holdEnd: new Date(Math.min(heDate.getTime(), toMidnight(periodEnd).getTime())),
      holdStartAbsolute: hsDate,
    };
  });

  const descriptions = overlapping.map(h =>
    `${fmtDate(h.hold_start)} to ${h.hold_end ? fmtDate(h.hold_end) : "present"}`
  );

  if (isRecoup) {
    let billableMs = billableMsBase;
    for (const { holdStart, holdEnd, holdStartAbsolute } of intervals) {
      const cutoff = new Date(holdStartAbsolute.getTime() + 24 * 60 * 60 * 1000);
      const clippedCutoff = new Date(Math.min(cutoff.getTime(), periodEnd.getTime()));
      const unbillableStart = new Date(Math.max(clippedCutoff.getTime(), holdStart.getTime()));
      if (unbillableStart < holdEnd) {
        billableMs -= (holdEnd - unbillableStart);
      }
    }
    const adjustedDays = Math.max(0, billableMs / (1000 * 60 * 60 * 24));
    const adjustedAmount = Math.max(0, Math.round(dailyRate * adjustedDays * 100) / 100);
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;
    return {
      adjustedAmount,
      adjustedDays,
      totalDays,
      wasAdjusted,
      notes: wasAdjusted
        ? `Resident was out of the home: ${descriptions.join(", ")}. Billing adjusted per MasterCare Recoup guidelines (first 24h billable, remainder $0).`
        : null,
    };
  }

  if (isLongTerm) {
    let adjustedMs = billableMsBase;
    for (const { holdStart, holdEnd, holdStartAbsolute } of intervals) {
      const tier1End = new Date(holdStartAbsolute.getTime() + 15 * 24 * 60 * 60 * 1000);
      const tier2End = new Date(holdStartAbsolute.getTime() + 31 * 24 * 60 * 60 * 1000);
      function segMs(a, b) {
        const s = Math.max(a.getTime(), holdStart.getTime());
        const e = Math.min(b.getTime(), holdEnd.getTime());
        return Math.max(0, e - s);
      }
      adjustedMs -= segMs(tier1End, tier2End) * 0.5;
      adjustedMs -= segMs(tier2End, holdEnd) * 1.0;
    }
    const adjustedDays = Math.max(0, adjustedMs / (1000 * 60 * 60 * 24));
    const adjustedAmount = Math.max(0, Math.round(dailyRate * adjustedDays * 100) / 100);
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;
    return {
      adjustedAmount,
      adjustedDays,
      totalDays,
      wasAdjusted,
      notes: wasAdjusted
        ? `Resident was out of the home: ${descriptions.join(", ")}. Billing adjusted per MasterCare Long Term guidelines.`
        : null,
    };
  }

  return { adjustedAmount: baseAmount, adjustedDays: totalDays, totalDays, notes: null, wasAdjusted: false };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const body = await req.json();
    const {
      ignore_billing_date = false,
      facility_ids = [],
      resident_ids = [],
      billing_profile_ids = [],
      dry_run = false,
    } = body;

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());

    const [billingProfiles, residents, payerAliases, customers, allHoldEvents] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: { $in: ["active", "returned"] } }),
    ]);

    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const aliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));

    const holdEventsByResident = {};
    for (const h of allHoldEvents) {
      if (!holdEventsByResident[h.resident_id]) holdEventsByResident[h.resident_id] = [];
      holdEventsByResident[h.resident_id].push(h);
    }

    const results = { generated: [], skipped: [], errors: [] };

    // Apply scope filters
    let profilesToRun = billingProfiles;
    if (billing_profile_ids.length > 0) profilesToRun = profilesToRun.filter(p => billing_profile_ids.includes(p.id));
    if (resident_ids.length > 0) profilesToRun = profilesToRun.filter(p => resident_ids.includes(p.resident_id));
    if (facility_ids.length > 0) {
      profilesToRun = profilesToRun.filter(p => {
        const r = residentMap[p.resident_id];
        return r && facility_ids.includes(r.assigned_facility_id);
      });
    }

    for (const profile of profilesToRun) {
      const logEntry = {
        profile_id: profile.id,
        billing_profile_id: profile.id,
        resident_id: profile.resident_id,
        resident_name: "",
      };

      const resident = residentMap[profile.resident_id];
      if (resident) logEntry.resident_name = `${resident.first_name} ${resident.last_name}`;

      // Gate checks
      if (!profile.recurring_enabled) {
        results.skipped.push({ ...logEntry, reason_skipped: "recurring_enabled=false", next_invoice_date: profile.next_invoice_date });
        continue;
      }
      if (profile.status !== 'active') {
        results.skipped.push({ ...logEntry, reason_skipped: `status=${profile.status}`, next_invoice_date: profile.next_invoice_date });
        continue;
      }
      if (profile.billing_active === false) {
        results.skipped.push({ ...logEntry, reason_skipped: "billing_active=false", next_invoice_date: profile.next_invoice_date });
        continue;
      }
      if (!ignore_billing_date && profile.next_invoice_date !== today) {
        results.skipped.push({ ...logEntry, reason_skipped: `next_invoice_date=${profile.next_invoice_date} (not today: ${today})`, next_invoice_date: profile.next_invoice_date });
        continue;
      }

      if (!resident) {
        results.skipped.push({ ...logEntry, reason_skipped: "resident_not_found" });
        continue;
      }

      // Resolve alias & customer
      const alias = profile.payer_alias_id
        ? aliasMap[profile.payer_alias_id]
        : (payerAliases.find(a => a.canonical?.toLowerCase() === profile.payer_name?.toLowerCase().replace(/\s+/g, "_"))
           || payerAliases.find(a => a.alias?.toLowerCase() === profile.payer_name?.toLowerCase()));
      const customer = alias
        ? customers.find(c => c.canonical_key === alias.canonical) ||
          customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase())
        : null;

      if (!alias?.id || !customer?.id) {
        results.skipped.push({ ...logEntry, reason_skipped: `No payer alias/customer for "${profile.payer_name}"` });
        continue;
      }

      // LLC is derived server-side from facility_id — do not gate on resident.llc_id
      const facilityId = resident.assigned_facility_id;
      if (!facilityId) {
        results.skipped.push({ ...logEntry, reason_skipped: "no_assigned_facility_id" });
        continue;
      }

      const canonical = (alias.canonical || "").toLowerCase();
      const { periodStart: _ps, periodEnd: _pe } = computeBillingPeriod(profile.next_invoice_date || today, profile.recurring_frequency || 'monthly', MASTERCARE_CANONICALS.includes(canonical) || alias.billing_period_direction === 'reverse');
      const _periodStartStr = toLocalDateStr(_ps);
      const _periodEndStr = toLocalDateStr(_pe);

      // ── Validate billing profile is valid for this period ────────────────
      if (profile.status !== 'active') {
        results.skipped.push({ ...logEntry, reason_skipped: `BillingProfile status=${profile.status} (must be active)` });
        continue;
      }
      if (profile.start_date && profile.start_date > _periodStartStr) {
        results.skipped.push({ ...logEntry, reason_skipped: `BillingProfile start_date (${profile.start_date}) is after period_start (${_periodStartStr})` });
        continue;
      }
      if (profile.end_date && profile.end_date < _periodEndStr) {
        results.skipped.push({ ...logEntry, reason_skipped: `BillingProfile end_date (${profile.end_date}) is before period_end (${_periodEndStr})` });
        continue;
      }
      const isReverse = MASTERCARE_CANONICALS.includes(canonical) || alias.billing_period_direction === 'reverse';
      const frequency = profile.recurring_frequency || "monthly";
      // Always use the profile's next_invoice_date for period calculation.
      // ignore_billing_date only skips the date equality check — it doesn't change what period to bill.
      const invoiceDate = profile.next_invoice_date || today;

      const { periodStart, periodEnd } = computeBillingPeriod(invoiceDate, frequency, isReverse);
      // +1 because both start and end dates are inclusive billing days
      const totalDays = (periodEnd - periodStart) / (1000 * 60 * 60 * 24) + 1;

      const dailyRate = profile.rate_type === 'daily'
        ? profile.rate_amount
        : (profile.rate_amount / 30);
      const baseAmount = profile.rate_type === 'daily'
        ? Math.round(profile.rate_amount * totalDays * 100) / 100
        : (profile.rate_amount || 0);

      // Hold adjustment
      const residentHolds = (holdEventsByResident[profile.resident_id] || []).filter(h =>
        !h.billing_profile_id || h.billing_profile_id === profile.id
      );

      const { adjustedAmount, adjustedDays, notes: holdNotes, wasAdjusted } = computeHoldAdjustment({
        baseAmount,
        dailyRate,
        periodStart,
        periodEnd,
        canonical,
        pauseLogicType: alias.pause_logic_type,
        holdEvents: residentHolds,
        totalDays,
      });

      if (dry_run) {
        results.generated.push({
          ...logEntry,
          invoice_id: null,
          status: "dry_run",
          amount: adjustedAmount,
          base_amount: baseAmount,
          total_days: Math.round(totalDays * 10) / 10,
          billable_days: Math.round(adjustedDays * 10) / 10,
          hold_adjusted: wasAdjusted,
          hold_notes: holdNotes,
          billing_period_start: toLocalDateStr(periodStart),
          billing_period_end: toLocalDateStr(periodEnd),
          invoice_date: invoiceDate,
          direction: isReverse ? "reverse (arrears)" : "forward",
          rate_type: profile.rate_type,
          rate_per_day: Math.round(dailyRate * 100) / 100,
        });
        continue;
      }

      try {
        const claimRes = await base44.asServiceRole.functions.invoke("claimInvoiceNumber", {
          facility_id: facilityId,
          customer_id: customer.id,
          date: invoiceDate,
          resident_id: profile.resident_id,
          billing_profile_id: profile.id,
          payer_alias_id: alias.id,
        });

        const draftId = claimRes.id || claimRes.data?.id;
        const invoiceNumber = claimRes.invoice_number || claimRes.data?.invoice_number;

        if (!draftId) {
          results.errors.push({ ...logEntry, error_message: `claimInvoiceNumber failed: ${JSON.stringify(claimRes)}`, status: "error" });
          continue;
        }

        // Fix B (follow-up to PR #98): alias.payment_terms_days is source of truth;
        // profile.pay_terms is fallback. alias is loaded at line 310 above.
        const dueDate = calcDueDate(invoiceDate, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

        // Resolve delivery email via unified resolver
        let deliveryEmail = null;
        let emailSource = 'none';
        if (profile.id) {
          try {
            const resolverRes = await base44.asServiceRole.functions.invoke('resolveInvoiceDeliveryEmail', {
              billing_profile_id: profile.id,
            });
            deliveryEmail = resolverRes.data?.email || null;
            emailSource = resolverRes.data?.source || 'resolver_fallback';
            if (deliveryEmail) {
              console.log(`[manualRecurringBillingRun] resident=${profile.resident_id} profile=${profile.id} → email: ${deliveryEmail} (source: ${emailSource})`);
            }
          } catch (err) {
            console.warn(`[manualRecurringBillingRun] Email resolver failed for profile ${profile.id}: ${err.message} — falling back to payer_email`);
            deliveryEmail = profile.payer_email || null;
            emailSource = 'payer_email_fallback';
          }
        }

        const invoiceNotes = holdNotes || `Auto-generated recurring invoice — ${frequency}`;

        await base44.asServiceRole.entities.AccountingInvoice.update(draftId, {
          billing_profile_id: profile.id,
          payer_alias_id: alias.id,
          date: invoiceDate,
          due_date: dueDate,
          period_start: toLocalDateStr(periodStart),
          period_end: toLocalDateStr(periodEnd),
          subtotal: adjustedAmount,
          tax: 0,
          total: adjustedAmount,
          balance: adjustedAmount,
          amount_paid: 0,
          status: "open",
          invoice_type: "standard",
          delivery_email: deliveryEmail || undefined,
          delivery_status: deliveryEmail ? "queued" : "not_sent",
          scheduled_send_at: deliveryEmail ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
          notes: invoiceNotes,
          last_edited_at: new Date().toISOString(),
        });

        const rateLabel = profile.rate_type === "daily" ? "Daily" : "Monthly";
        const daysLabel = wasAdjusted
          ? ` (${Math.round(adjustedDays * 10) / 10} of ${Math.round(totalDays)} days — hold-adjusted)`
          : ` (${Math.round(totalDays)} days)`;
        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: draftId,
          description: `${rateLabel} Care Services — ${alias.alias || profile.payer_name || ""}${daysLabel}`,
          quantity: Math.round((wasAdjusted ? adjustedDays : totalDays) * 10) / 10,
          unit_price: Math.round(dailyRate * 100) / 100,
          amount: adjustedAmount,
        });

        const nextDate = advanceNextInvoiceDate(invoiceDate, frequency, isReverse);
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
          next_invoice_date: nextDate,
        });

        results.generated.push({
          ...logEntry,
          invoice_id: draftId,
          invoice_number: invoiceNumber,
          status: "generated",
          amount: adjustedAmount,
          base_amount: baseAmount,
          total_days: Math.round(totalDays * 10) / 10,
          billable_days: Math.round(adjustedDays * 10) / 10,
          hold_adjusted: wasAdjusted,
          billing_period_start: toLocalDateStr(periodStart),
          billing_period_end: toLocalDateStr(periodEnd),
        });

      } catch (err) {
        results.errors.push({ ...logEntry, error_message: err.message, status: "error" });
      }
    }

    return Response.json({
      success: results.errors.length === 0,
      dry_run,
      run_date: today,
      ignore_billing_date,
      scope_filters: {
        billing_profile_ids: billing_profile_ids.length > 0 ? billing_profile_ids : "all",
        resident_ids: resident_ids.length > 0 ? resident_ids : "all",
        facility_ids: facility_ids.length > 0 ? facility_ids : "all",
      },
      results,
      summary: {
        profiles_evaluated: profilesToRun.length,
        generated: results.generated.length,
        skipped: results.skipped.length,
        errors: results.errors.length,
      },
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});