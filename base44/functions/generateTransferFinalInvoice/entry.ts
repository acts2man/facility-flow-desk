/**
 * generateTransferFinalInvoice — CLEAN ARCHITECTURE (April 2026 rewrite)
 *
 * PURPOSE
 *   When a resident transfers between facilities, generate a final invoice
 *   at the OLD facility for each active billing profile that is configured
 *   to bill in arrears (usage_based).
 *
 * PROFILE HANDLING — CRITICAL
 *   This function does NOT close, disable, or modify any BillingProfile.
 *   Profiles are resident-level and persist across transfers. Facility
 *   attribution lives on the Invoice record itself (stamped at creation).
 *
 * PREPAID vs ARREARS DECISION (driven entirely by PayerAlias config)
 *   - If PayerAlias.prepaid === true          → SKIP (invoice already issued for this period)
 *   - If PayerAlias.billing_type === 'calendar_based' AND prepaid !== true → SKIP (edge case; flag)
 *   - If PayerAlias.billing_type === 'usage_based'    → generate final invoice for days at old facility
 *
 * NO ASSERVICEROLE.FUNCTIONS.INVOKE()
 *   The email resolver used to be invoked via base44.asServiceRole.functions.invoke()
 *   which fails with 422 Authentication Required since the April 14 platform issue.
 *   Email resolution is now INLINED below.
 *
 * INVOICE STAMPING
 *   Each invoice gets facility_id = old_facility_id and llc_id = old facility's LLC
 *   (looked up from Facility record, not from Resident.llc_id). This ensures
 *   historical accuracy regardless of where the resident is now.
 *
 * PAYLOAD
 *   { resident_id, old_facility_id, transfer_date }
 *
 * RETURNS
 *   { success, invoices_generated, invoices_skipped, details }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── Date utilities ───────────────────────────────────────────────────────────
function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function daysBetweenInclusive(startStr, endStr) {
  const start = parseLocalDate(startStr);
  const end = parseLocalDate(endStr);
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}

function subtractDays(dateStr, days) {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() - days);
  return toLocalDateStr(d);
}

function addDays(dateStr, days) {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return toLocalDateStr(d);
}

function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  return addDays(invoiceDateStr, days);
}

// Derive the cycle start for the billing period that contains the transfer date.
// For monthly billing: first of the month. For semi-monthly: 1st or 16th.
function deriveCycleStart(transferDateStr, invoiceSchedule) {
  const [y, m, d] = transferDateStr.split('-').map(Number);
  const semi = invoiceSchedule === '15th_and_last' || invoiceSchedule === 'semi_monthly';
  if (semi) {
    return d <= 15
      ? `${y}-${String(m).padStart(2, '0')}-01`
      : `${y}-${String(m).padStart(2, '0')}-16`;
  }
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

// ── Hold adjustment (MasterCare rules, applied when pause_logic_type indicates) ─
function applyHoldAdjustment(periodStart, periodEnd, holdEvents, pauseLogicType, dailyRate) {
  const pStart = parseLocalDate(periodStart);
  const pEnd = parseLocalDate(periodEnd);
  const totalDays = daysBetweenInclusive(periodStart, periodEnd);
  const baseAmount = dailyRate * totalDays;

  const isRecoup = pauseLogicType === 'recuperative_rules';
  const isLongTerm = pauseLogicType === 'long_term_rules';

  if (!isRecoup && !isLongTerm) {
    return { amount: baseAmount, billableDays: totalDays, adjusted: false };
  }

  const segEnd = new Date(pEnd.getTime() + 86400000);
  const overlapping = (holdEvents || []).filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return hs < segEnd && he > pStart;
  });

  if (overlapping.length === 0) {
    return { amount: baseAmount, billableDays: totalDays, adjusted: false };
  }

  if (isRecoup) {
    // Recuperative: first 24h of each hold billed, rest unbilled
    let unbillableMs = 0;
    for (const h of overlapping) {
      const hs = new Date(h.hold_start);
      const he = h.hold_end ? new Date(h.hold_end) : new Date();
      const cutoff = new Date(hs.getTime() + 86400000);
      const unbillStart = new Date(Math.max(cutoff.getTime(), Math.max(hs.getTime(), pStart.getTime())));
      const unbillEnd = new Date(Math.min(he.getTime(), segEnd.getTime()));
      if (unbillStart < unbillEnd) unbillableMs += unbillEnd - unbillStart;
    }
    const billableMs = Math.max(0, totalDays * 86400000 - unbillableMs);
    const billableDays = Math.round((billableMs / 86400000) * 100) / 100;
    return { amount: Math.round(dailyRate * billableDays * 100) / 100, billableDays, adjusted: true };
  }

  if (isLongTerm) {
    // Long-term: 15/50 rule — days 1-15 full rate, days 16-31 half rate, 32+ unbilled
    let adjustedMs = totalDays * 86400000;
    for (const h of overlapping) {
      const hs = new Date(h.hold_start);
      const he = h.hold_end ? new Date(h.hold_end) : new Date();
      const tier1End = new Date(hs.getTime() + 15 * 86400000);
      const tier2End = new Date(hs.getTime() + 31 * 86400000);
      const clip = (a, b) => {
        const s = Math.max(a.getTime(), Math.max(hs.getTime(), pStart.getTime()));
        const e = Math.min(b.getTime(), Math.min(he.getTime(), segEnd.getTime()));
        return Math.max(0, e - s);
      };
      adjustedMs -= clip(tier1End, tier2End) * 0.5;
      adjustedMs -= clip(tier2End, new Date(8.64e15));
    }
    const billableDays = Math.round((Math.max(0, adjustedMs / 86400000)) * 100) / 100;
    return { amount: Math.round(dailyRate * billableDays * 100) / 100, billableDays, adjusted: true };
  }

  return { amount: baseAmount, billableDays: totalDays, adjusted: false };
}

// ── Invoice number claim ──────────────────────────────────────────────────────
async function claimInvoiceNumber(base44, { llc_id_code, customer_id, date, resident_id, billing_profile_id, facility_id, payer_alias_id }) {
  const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id: llc_id_code });
  if (!llcs || llcs.length === 0) throw new Error(`LLC not found for llc_id code: ${llc_id_code}`);
  const llc = llcs[0];

  const llcCode = (llc.llc_id || llc.name || llc_id_code).toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const year = date.slice(0, 4);
  const prefix = `${llcCode}-INV-${year}-`;

  const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llc_id_code });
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
      llc_id: llc_id_code,
      customer_id,
      number: invoiceNumber,
      date,
      status: 'draft',
      invoice_type: 'standard',
      total: 0, subtotal: 0, tax: 0, balance: 0, amount_paid: 0,
      ...(resident_id && { resident_id }),
      ...(billing_profile_id && { billing_profile_id }),
      ...(facility_id && { facility_id }),
      ...(payer_alias_id && { payer_alias_id }),
    });
    return { id: draft.id, invoice_number: invoiceNumber };
  }
  throw new Error('Could not claim unique invoice number after retries.');
}

// ── Inlined email resolver (replaces broken asServiceRole.functions.invoke path) ─
async function resolveDeliveryEmailInline(base44, profile, alias, customer) {
  // Priority chain matches the original resolveInvoiceDeliveryEmail logic:
  //   1. BillingContact linked to profile (if billing_contact_id set)
  //   2. profile.payer_email
  //   3. alias.invoice_email
  //   4. customer.contact_email
  try {
    if (profile.billing_contact_id) {
      try {
        const contacts = await base44.asServiceRole.entities.BillingContact.filter({ id: profile.billing_contact_id });
        if (contacts?.[0]?.email) {
          return { email: contacts[0].email, source: 'billing_contact' };
        }
      } catch (_) { /* fall through */ }
    }
    if (profile.payer_email) {
      return { email: profile.payer_email, source: 'profile_payer_email' };
    }
    if (alias?.invoice_email) {
      return { email: alias.invoice_email, source: 'alias_invoice_email' };
    }
    if (customer?.contact_email) {
      return { email: customer.contact_email, source: 'customer_contact_email' };
    }
    return { email: null, source: 'none' };
  } catch (err) {
    console.warn(`[generateTransferFinalInvoice] email resolver inline error: ${err.message}`);
    return { email: null, source: 'error' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  const LOG = '[generateTransferFinalInvoice]';
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { resident_id, old_facility_id, transfer_date } = body;

    console.log(`${LOG} ════════════════════════════════════════════════`);
    console.log(`${LOG} resident_id=${resident_id} old_facility_id=${old_facility_id} transfer_date=${transfer_date}`);

    if (!resident_id || !old_facility_id || !transfer_date) {
      return Response.json({ error: 'resident_id, old_facility_id, and transfer_date are required' }, { status: 400 });
    }

    // ── Load resident ────────────────────────────────────────────────────
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: resident_id });
    if (!residents?.length) return Response.json({ error: 'Resident not found' }, { status: 404 });
    const resident = residents[0];
    console.log(`${LOG} Resident: ${resident.first_name} ${resident.last_name}`);

    // ── Load OLD facility to get llc_id (authoritative source) ───────────
    const oldFacilities = await base44.asServiceRole.entities.Facility.filter({ id: old_facility_id });
    if (!oldFacilities?.length) return Response.json({ error: 'Old facility not found' }, { status: 404 });
    const oldFacility = oldFacilities[0];
    const oldLlcIdCode = oldFacility.llc_id;
    if (!oldLlcIdCode) {
      return Response.json({ error: `Old facility ${old_facility_id} has no llc_id configured` }, { status: 400 });
    }
    console.log(`${LOG} Old facility: ${oldFacility.name} | LLC: ${oldLlcIdCode}`);

    // ── Resolve assignment start at old facility ─────────────────────────
    const [allAssignments, allBeds, allRooms] = await Promise.all([
      base44.asServiceRole.entities.Assignment.filter({ resident_id }),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
    ]);

    const bedMap = Object.fromEntries(allBeds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(allRooms.map(r => [r.id, r]));

    const oldFacilityAssignments = allAssignments
      .filter(a => {
        const bed = bedMap[a.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        return room?.facility_id === old_facility_id;
      })
      .sort((a, b) => (a.start_date || '').localeCompare(b.start_date || ''));

    const assignmentStart = oldFacilityAssignments[0]?.start_date || null;
    console.log(`${LOG} Assignment start at old facility: ${assignmentStart}`);

    if (!assignmentStart) {
      return Response.json({
        success: true,
        message: 'No prior assignment at old facility found',
        invoices_generated: 0,
        invoices_skipped: 0,
        details: { generated: [], skipped: [] },
      });
    }

    // The old-facility period runs from assignment_start (or cycle_start) through
    // the day BEFORE transfer_date (the resident's last day at the old facility).
    const lastDayAtOldFacility = subtractDays(transfer_date, 1);

    // ── Load all active profiles for the resident ────────────────────────
    const allActiveProfiles = await base44.asServiceRole.entities.BillingProfile.filter({
      resident_id,
      status: 'active',
    });

    console.log(`${LOG} Active profiles: ${allActiveProfiles.length}`);

    if (allActiveProfiles.length === 0) {
      return Response.json({
        success: true,
        message: 'No active billing profiles — nothing to invoice',
        invoices_generated: 0,
        invoices_skipped: 0,
        details: { generated: [], skipped: [] },
      });
    }

    // ── Load support data ────────────────────────────────────────────────
    const [payerAliases, customers, holdEvents] = await Promise.all([
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ resident_id }),
    ]);

    const generated = [];
    const skipped = [];

    // ── Process each profile ─────────────────────────────────────────────
    for (const profile of allActiveProfiles) {
      console.log(`${LOG} ── Processing: ${profile.payer_name} (id=${profile.id}) ──`);

      // Resolve PayerAlias
      const alias = profile.payer_alias_id
        ? payerAliases.find(a => a.id === profile.payer_alias_id)
        : payerAliases.find(a =>
            a.canonical?.toLowerCase() === profile.payer_name?.toLowerCase().replace(/\s+/g, '_') ||
            a.alias?.toLowerCase() === profile.payer_name?.toLowerCase()
          );

      if (!alias?.id) {
        const reason = `No PayerAlias found for "${profile.payer_name}"`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ✗ Skipped: ${reason}`);
        continue;
      }

      // ── PREPAID / ARREARS DECISION ─────────────────────────────────────
      // This is the core new logic: skip prepaid, process arrears.
      const isPrepaid = alias.prepaid === true;
      const isCalendarBased = alias.billing_type === 'calendar_based';

      if (isPrepaid) {
        const reason = `Prepaid payer (${alias.alias}) — no final invoice generated (already billed in advance)`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ↷ Skipped (prepaid): ${alias.alias}`);
        continue;
      }

      if (isCalendarBased && !isPrepaid) {
        // Edge case: calendar_based but not marked prepaid. Safer to skip and flag.
        const reason = `Calendar-based payer (${alias.alias}) without prepaid=true — ambiguous; skipped for manual review`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ⚠ Skipped (ambiguous calendar_based): ${alias.alias}`);
        continue;
      }

      // Everything else (usage_based arrears) proceeds to invoice generation

      // Resolve AccountingCustomer
      const customer = customers.find(c => c.canonical_key === alias.canonical) ||
                       customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase());

      if (!customer?.id) {
        const reason = `No AccountingCustomer found for alias "${alias.alias}" (canonical: ${alias.canonical})`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ✗ Skipped: ${reason}`);
        continue;
      }

      // ── Derive billing period ──────────────────────────────────────────
      const cycleStartStr = deriveCycleStart(transfer_date, alias.invoice_schedule);

      const periodStartDate = new Date(Math.max(
        parseLocalDate(cycleStartStr).getTime(),
        parseLocalDate(assignmentStart).getTime(),
        profile.start_date ? parseLocalDate(profile.start_date).getTime() : 0,
      ));
      const periodStart = toLocalDateStr(periodStartDate);
      const periodEnd = lastDayAtOldFacility;

      console.log(`${LOG}  Period: ${periodStart} → ${periodEnd}`);

      if (periodStart > periodEnd) {
        const reason = `Invalid period (start ${periodStart} > end ${periodEnd})`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ✗ Skipped: ${reason}`);
        continue;
      }

      // ── Idempotency check ──────────────────────────────────────────────
      const existing = await base44.asServiceRole.entities.AccountingInvoice.filter({
        billing_profile_id: profile.id,
        payer_alias_id: alias.id,
        facility_id: old_facility_id,
        period_start: periodStart,
        period_end: periodEnd,
      });

      const nonVoidExisting = (existing || []).filter(inv => inv.status !== 'void');
      if (nonVoidExisting.length > 0) {
        const reason = `Duplicate: invoice ${nonVoidExisting[0].number} already exists for this period`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.log(`${LOG}  ↷ Skipped (idempotent): ${reason}`);
        continue;
      }

      // ── Calculate amount with hold adjustments ─────────────────────────
      // Daily rate derivation:
      //   - rate_type === 'daily'  → use rate_amount as-is (MasterCare Recuperative at $202.70/day)
      //   - else (monthly)         → rate_amount / days_in_billing_month
      const totalDaysInPeriod = daysBetweenInclusive(periodStart, periodEnd);
      let dailyRate;
      if (profile.rate_type === 'daily') {
        dailyRate = Number(profile.rate_amount) || 0;
      } else {
        // Monthly rate: compute days in the month containing the period
        const [py, pm] = periodStart.split('-').map(Number);
        const daysInMonth = new Date(py, pm, 0).getDate();
        dailyRate = (Number(profile.rate_amount) || 0) / daysInMonth;
      }

      const { amount, billableDays, adjusted } = applyHoldAdjustment(
        periodStart, periodEnd, holdEvents, alias.hold_adjustment_type, dailyRate
      );

      console.log(`${LOG}  Days: ${totalDaysInPeriod} total → ${billableDays} billable | Rate: $${dailyRate.toFixed(4)}/d | Amount: $${amount.toFixed(2)}${adjusted ? ' (hold-adjusted)' : ''}`);

      // ── Resolve delivery email (INLINED — no asServiceRole.functions.invoke) ─
      const { email: deliveryEmail, source: emailSource } = await resolveDeliveryEmailInline(base44, profile, alias, customer);
      console.log(`${LOG}  Delivery email: ${deliveryEmail || '(none)'} (source: ${emailSource})`);

      // ── Create invoice ─────────────────────────────────────────────────
      try {
        const invoiceDate = transfer_date;
        // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
        const dueDate = calcDueDate(invoiceDate, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

        const claimRes = await claimInvoiceNumber(base44, {
          llc_id_code: oldLlcIdCode,
          customer_id: customer.id,
          date: invoiceDate,
          resident_id,
          billing_profile_id: profile.id,
          facility_id: old_facility_id,
          payer_alias_id: alias.id,
        });

        await base44.asServiceRole.entities.AccountingInvoice.update(claimRes.id, {
          billing_profile_id: profile.id,
          payer_alias_id: alias.id,
          facility_id: old_facility_id,
          llc_id: oldLlcIdCode,
          date: invoiceDate,
          due_date: dueDate,
          period_start: periodStart,
          period_end: periodEnd,
          subtotal: amount,
          tax: 0,
          total: amount,
          balance: amount,
          amount_paid: 0,
          status: 'open',
          invoice_type: 'standard',
          delivery_email: deliveryEmail || undefined,
          delivery_status: deliveryEmail ? 'queued' : 'not_sent',
          scheduled_send_at: deliveryEmail ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
          notes: `Transfer final invoice — ${alias.alias} | ${periodStart} to ${periodEnd} | ${billableDays}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}${adjusted ? ' (hold-adjusted)' : ''}`,
          last_edited_at: new Date().toISOString(),
        });

        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: claimRes.id,
          description: `${periodStart} – ${periodEnd} | ${alias.alias} | ${billableDays}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
          quantity: billableDays,
          unit_price: dailyRate,
          amount,
          period_start: periodStart,
          period_end: periodEnd,
        });

        // NOTE: We do NOT disable or close the profile here. Profiles stay
        // active through transfers. Recurring billing at the new facility
        // will pick up from transfer_date forward using Assignment history.

        console.log(`${LOG}  ✓ Invoice ${claimRes.invoice_number} created | Profile untouched`);
        generated.push({
          invoice_id: claimRes.id,
          invoice_number: claimRes.invoice_number,
          payer_name: alias.alias,
          period_start: periodStart,
          period_end: periodEnd,
          total_days: totalDaysInPeriod,
          billable_days: billableDays,
          amount,
          hold_adjusted: adjusted,
          delivery_email: deliveryEmail,
          email_source: emailSource,
        });

      } catch (err) {
        const reason = `Invoice creation failed: ${err.message}`;
        skipped.push({ profile_id: profile.id, payer_name: profile.payer_name, reason });
        console.error(`${LOG}  ✗ Invoice creation failed: ${err.message}`);
      }
    }

    console.log(`${LOG} ════ RESULT: ${generated.length} invoices created, ${skipped.length} skipped ════`);

    return Response.json({
      success: true,
      resident_id,
      transfer_date,
      old_facility_id,
      old_llc_id: oldLlcIdCode,
      assignment_start: assignmentStart,
      invoices_generated: generated.length,
      invoices_skipped: skipped.length,
      details: { generated, skipped },
    });

  } catch (error) {
    console.error(`${LOG} FATAL: ${error.message}`);
    console.error(error.stack);
    return Response.json({ error: error.message, stack: error.stack }, { status: 500 });
  }
});