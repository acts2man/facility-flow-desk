/**
 * dischargeResidentBilling
 *
 * Called atomically when a resident transitions to a discharge state:
 * discharged | deceased | voluntary_left | evicted
 *
 * Steps:
 *   1. Void any open invoices where period_start > discharge_date (future-period invoices)
 *   2. For each active billing profile, generate a pro-rated final invoice
 *      covering period_start → discharge_date (skips payers marked manual_only)
 *   3. Deactivate all BillingProfiles: billing_active=false, recurring_enabled=false, status=inactive, end_date=discharge_date
 *   4. Fire a SystemAlert confirming billing was stopped
 *   5. Return summary
 *
 * Invoice proration logic:
 *   - period_start = profile.start_date (or first day of current month if billing already ran)
 *   - period_end   = discharge_date
 *   - daily_rate   = rate_amount / days_in_month  (for monthly rate_type)
 *                  = rate_amount                  (for daily rate_type)
 *   - amount       = daily_rate * days_in_period
 *
 * Skips invoice if:
 *   - payer alias has manual_only = true
 *   - an invoice already exists that covers the discharge_date (no double-billing)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const DISCHARGE_STATUSES = new Set(['discharged', 'deceased', 'voluntary_left', 'evicted']);

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function daysBetween(startStr, endStr) {
  const s = new Date(startStr);
  const e = new Date(endStr);
  return Math.max(0, Math.round((e - s) / 86400000) + 1); // inclusive
}

function firstDayOfMonth(dateStr) {
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { resident_id, new_status, discharge_date } = body;

    if (!resident_id) return Response.json({ error: 'resident_id required' }, { status: 400 });
    if (!new_status || !DISCHARGE_STATUSES.has(new_status)) {
      return Response.json({ error: `new_status must be one of: ${[...DISCHARGE_STATUSES].join(', ')}` }, { status: 400 });
    }

    const dischargeDate = discharge_date || new Date().toISOString().split('T')[0];

    // Load resident
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: resident_id });
    const resident = residents?.[0];
    if (!resident) return Response.json({ error: 'Resident not found' }, { status: 404 });

    const residentName = `${resident.first_name} ${resident.last_name}`;

    // Load all billing profiles for this resident
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ resident_id });
    const activeProfiles = profiles.filter(p => p.status === 'active' || p.recurring_enabled);

    // Load existing invoices for this resident (for duplicate check)
    const existingInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ resident_id });

    // Load payer aliases in bulk
    const aliasIds = [...new Set(activeProfiles.map(p => p.payer_alias_id).filter(Boolean))];
    const allAliases = aliasIds.length > 0
      ? await base44.asServiceRole.entities.PayerAlias.filter({ id: { $in: aliasIds } })
      : [];
    const aliasMap = Object.fromEntries(allAliases.map(a => [a.id, a]));

    // Load accounting customers for each profile
    const customerResults = await base44.asServiceRole.entities.AccountingCustomer.list();
    // Map by canonical_key for fallback lookup
    const customerByKey = Object.fromEntries(customerResults.map(c => [c.canonical_key, c]));

    // ── STEP 1: Void future-period open invoices ─────────────────────────
    const invoicesVoided = [];
    const futureInvoices = existingInvoices.filter(inv =>
      inv.status === 'open' &&
      inv.period_start &&
      inv.period_start > dischargeDate
    );

    for (const inv of futureInvoices) {
      try {
        await base44.asServiceRole.entities.AccountingInvoice.update(inv.id, {
          status: 'void',
          balance: 0,
          voided_at: new Date().toISOString(),
          voided_by_email: user.email,
          void_reason: `Invoice period (${inv.period_start}–${inv.period_end}) starts after discharge date ${dischargeDate}. Auto-voided at discharge.`,
        });
        invoicesVoided.push({ id: inv.id, number: inv.number, period_start: inv.period_start, period_end: inv.period_end, amount: inv.total });
        console.log(`[dischargeResidentBilling] Voided future-period invoice ${inv.number} (${inv.period_start}–${inv.period_end})`);
      } catch (err) {
        console.error(`[dischargeResidentBilling] Failed to void invoice ${inv.number}:`, err.message);
      }
    }

    // ── STEP 2: Generate final pro-rated invoices ─────────────────────────
    const invoicesGenerated = [];
    const invoicesSkipped = [];
    const invoiceErrors = [];

    for (const profile of activeProfiles) {
      const alias = aliasMap[profile.payer_alias_id];

      // Skip manual-only payers
      if (alias?.manual_only) {
        invoicesSkipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason: 'manual_only payer' });
        console.log(`[dischargeResidentBilling] Skipping final invoice for ${profile.payer_name} — manual_only`);
        continue;
      }

      try {
        // Determine period_start: first day of current billing month or profile start date
        const dischargeDt = new Date(dischargeDate);
        const billingMonthStart = `${dischargeDt.getFullYear()}-${String(dischargeDt.getMonth() + 1).padStart(2, '0')}-01`;
        const periodStart = profile.start_date > billingMonthStart ? profile.start_date : billingMonthStart;
        const periodEnd = dischargeDate;

        // Skip if discharge date is before period start (no days to bill)
        if (periodEnd < periodStart) {
          invoicesSkipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason: 'discharge date before period start' });
          continue;
        }

        // Skip if an existing invoice already covers this period for this profile
        const alreadyCovered = existingInvoices.some(inv =>
          inv.billing_profile_id === profile.id &&
          inv.status !== 'void' &&
          inv.period_start <= periodEnd &&
          inv.period_end >= periodStart
        );
        if (alreadyCovered) {
          invoicesSkipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason: 'period already invoiced' });
          console.log(`[dischargeResidentBilling] Skipping ${profile.payer_name} — period already invoiced`);
          continue;
        }

        // Calculate pro-rated amount
        const days = daysBetween(periodStart, periodEnd);
        const year = dischargeDt.getFullYear();
        const month = dischargeDt.getMonth() + 1;
        const totalDaysInMonth = daysInMonth(year, month);

        let amount;
        if (profile.rate_type === 'daily') {
          amount = profile.rate_amount * days;
        } else {
          // monthly — prorate by days
          const dailyRate = profile.rate_amount / totalDaysInMonth;
          amount = Math.round(dailyRate * days * 100) / 100;
        }

        // Resolve facility/llc from resident
        const facilityId = resident.assigned_facility_id || profile.facility_id || null;
        let llcId = resident.llc_id || null;
        if (!llcId && facilityId) {
          const facs = await base44.asServiceRole.entities.Facility.filter({ id: facilityId });
          llcId = facs?.[0]?.llc_id || null;
        }

        // Resolve customer — try payer_alias canonical, fallback to any active customer
        const canonical = alias?.canonical || profile.payer_name?.toLowerCase().replace(/\s+/g, '_');
        const customer = customerByKey[canonical] || customerResults.find(c => c.is_active);
        if (!customer) throw new Error(`No accounting customer found for payer ${profile.payer_name}`);

        // Claim invoice number via backend function
        const numRes = await base44.asServiceRole.functions.invoke('claimInvoiceNumber', { llc_id: llcId });
        const invoiceNumber = numRes?.data?.invoice_number || numRes?.invoice_number || `FINAL-${Date.now()}`;

        // Compute due date.
        // Fix B (follow-up to PR #98): alias.payment_terms_days is source of truth;
        // profile.pay_terms is fallback. alias is loaded at line 117 above.
        const termsMap = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
        const termDays = (typeof alias?.payment_terms_days === 'number')
          ? alias.payment_terms_days
          : (termsMap[profile.pay_terms] ?? 30);
        const dueDt = new Date(dischargeDate);
        dueDt.setDate(dueDt.getDate() + termDays);
        const dueDate = dueDt.toISOString().split('T')[0];

        // Create invoice
        const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
          llc_id: llcId,
          facility_id: facilityId,
          customer_id: customer.id,
          resident_id,
          billing_profile_id: profile.id,
          payer_alias_id: profile.payer_alias_id || null,
          number: invoiceNumber,
          date: dischargeDate,
          due_date: dueDate,
          period_start: periodStart,
          period_end: periodEnd,
          billing_start_date: periodStart,
          terms,
          subtotal: amount,
          tax: 0,
          total: amount,
          balance: amount,
          amount_paid: 0,
          status: 'open',
          invoice_type: 'standard',
          delivery_status: 'not_sent',
          delivery_email: profile.billing_contact_email || profile.payer_email || null,
          notes: `Final pro-rated invoice at discharge (${new_status}). ${days} day(s) billed: ${periodStart} – ${periodEnd}.`,
          created_by_email: user.email,
          last_edited_by_email: user.email,
          last_edited_at: new Date().toISOString(),
        });

        // Create line item
        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: invoice.id,
          description: `${profile.payer_name} — Final pro-rated charge (${periodStart} to ${periodEnd}, ${days} days)`,
          quantity: days,
          unit_price: profile.rate_type === 'daily' ? profile.rate_amount : Math.round((profile.rate_amount / totalDaysInMonth) * 100) / 100,
          amount,
        });

        invoicesGenerated.push({ profile_id: profile.id, payer_name: profile.payer_name, invoice_id: invoice.id, amount, days, period_start: periodStart, period_end: periodEnd });
        console.log(`[dischargeResidentBilling] Final invoice created for ${profile.payer_name}: $${amount} (${days} days ${periodStart}–${periodEnd})`);

      } catch (err) {
        console.error(`[dischargeResidentBilling] Invoice error for ${profile.payer_name}:`, err.message);
        invoiceErrors.push({ profile_id: profile.id, payer_name: profile.payer_name, error: err.message });
      }
    }

    // ── STEP 3: Deactivate billing profiles ──────────────────────────────
    const deactivated = [];
    const deactivateErrors = [];

    for (const profile of activeProfiles) {
      try {
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
          billing_active: false,
          recurring_enabled: false,
          status: 'inactive',
          end_date: dischargeDate,
        });
        deactivated.push({ id: profile.id, payer_name: profile.payer_name });
        console.log(`[dischargeResidentBilling] Deactivated profile ${profile.id} (${profile.payer_name})`);
      } catch (err) {
        console.error(`[dischargeResidentBilling] Failed to deactivate profile ${profile.id}:`, err.message);
        deactivateErrors.push({ id: profile.id, payer_name: profile.payer_name, error: err.message });
      }
    }

    if (deactivateErrors.length > 0) {
      return Response.json({
        success: false,
        error: `Failed to deactivate ${deactivateErrors.length} profile(s): ${deactivateErrors.map(e => e.payer_name).join(', ')}`,
        deactivated,
        deactivate_errors: deactivateErrors,
        invoices_generated: invoicesGenerated,
        invoice_errors: invoiceErrors,
      }, { status: 500 });
    }

    // ── STEP 4: SystemAlert ───────────────────────────────────────────────
    try {
      const payerNames = deactivated.map(d => d.payer_name).join(', ') || 'none';
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'billing_setup',
        alert_type: 'discharge_billing_deactivated',
        severity: 'info',
        resident_id,
        title: `Billing stopped — ${residentName} discharged`,
        description: `Status → "${new_status}". ${deactivated.length} profile(s) deactivated: ${payerNames}. ${invoicesGenerated.length} final invoice(s) generated. ${invoicesVoided.length} future-period invoice(s) voided.`,
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'dischargeResidentBilling',
        resolved_at: new Date().toISOString(),
        resolved_by: user.email,
        context_key: `discharge_billing_${resident_id}_${new_status}`,
      });
    } catch (alertErr) {
      console.warn('[dischargeResidentBilling] Alert creation failed (non-blocking):', alertErr.message);
    }

    console.log(`[dischargeResidentBilling] ✓ ${residentName} (${resident_id}) → ${new_status} | ${deactivated.length} profiles deactivated | ${invoicesGenerated.length} final invoices | ${invoicesVoided.length} future invoices voided`);

    return Response.json({
      success: true,
      resident_id,
      new_status,
      discharge_date: dischargeDate,
      deactivated_count: deactivated.length,
      deactivated,
      invoices_voided: invoicesVoided,
      invoices_generated: invoicesGenerated,
      invoices_skipped: invoicesSkipped,
      invoice_errors: invoiceErrors,
    });

  } catch (error) {
    console.error('[dischargeResidentBilling] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});