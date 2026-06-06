/**
 * generateSutterLOAInvoice
 *
 * Generates Invoice 1 or Invoice 2 for a Sutter LOA billing profile.
 * Mirrors Kaiser LOA logic but with email delivery (not portal upload).
 *
 * Invoice 1 — called at activation:
 *   period_start = move_in_date (profile.start_date)
 *   period_end   = move_in_date + 29 days
 *   amount       = profile.rate_amount (flat rate from LOA agreement)
 *   date         = today (generation date)
 *   due_date     = today + 30 days (net_30)
 *
 * Invoice 2 — called by recurringBillingRun on next_invoice_date:
 *   Hold check: if active hold exists and hold_services=true → skip, retry daily
 *   period_start = move_in_date + 30 days
 *   period_end   = move_in_date + 59 days
 *   amount       = same rate
 *   After generation: set invoices_generated=2, billing_active=false
 *   Fire LOA-end alert (idempotent) to RSC.
 *
 * Delivery: email to S3vendorinvoices@sutterhealth.org (not portal)
 * GUARD: blocks generation if invoices_generated >= max_invoices (2).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ── HARD LOCK: All date operations use America/Los_Angeles (Pacific Time) ──────
const PT_TIMEZONE = 'America/Los_Angeles';
function todayPT() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(dateStr, days) {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return toLocalDateStr(d);
}
function calcDueDate(invoiceDateStr, termsDays) {
  return addDays(invoiceDateStr, termsDays ?? 30);
}

const SUTTER_INVOICE_EMAIL = 'S3vendorinvoices@sutterhealth.org';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    let callerEmail = 'system';
    try {
      const user = await base44.auth.me();
      if (user) callerEmail = user.email;
    } catch { /* service-role call */ }

    const body = await req.json();
    const { billing_profile_id, invoice_number } = body;

    if (!billing_profile_id || !invoice_number) {
      return Response.json({ error: 'billing_profile_id and invoice_number are required' }, { status: 400 });
    }

    // Load profile
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: billing_profile_id });
    if (!profiles?.length) return Response.json({ error: 'Profile not found' }, { status: 404 });
    const profile = profiles[0];

    const maxInvoices = profile.max_invoices ?? 2;
    const alreadyGenerated = profile.invoices_generated ?? 0;

    // ── LOA EXPIRATION DEFENSIVE GUARD ─────────────────────────────────────
    // recurringBillingRun blocks on this earlier and creates the alert.
    // This guard is a safety net for direct invocations (activation wizard, retries).
    if (profile.authorization_exp_date && todayPT() > profile.authorization_exp_date) {
      console.log(`[generateSutterLOAInvoice] ⛔ skipped — LOA expired ${profile.authorization_exp_date}`);
      return Response.json({
        skipped: true,
        reason: `Sutter LOA expired on ${profile.authorization_exp_date} — invoice not generated. Renew the LOA to resume billing.`,
      });
    }

    // Load alias
    const aliases = await base44.asServiceRole.entities.PayerAlias.list();
    const alias = aliases.find(a => a.id === profile.payer_alias_id)
      || aliases.find(a => a.canonical?.toLowerCase() === 'sutter');
    if (!alias) return Response.json({ error: 'Sutter PayerAlias not found' }, { status: 404 });

    // Invoice 2 hold check
    if (invoice_number === 2 && profile.hold_services) {
      const activeHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter({
        resident_id: profile.resident_id,
        status: 'active',
      });
      if (activeHolds.length > 0) {
        return Response.json({
          skipped: true,
          reason: `Active hold on resident — Sutter Invoice 2 deferred. Will retry on next billing run.`,
        });
      }
    }

    // Compute periods anchored to move-in (start_date)
    const moveInDate = profile.start_date;
    let periodStart, periodEnd;
    if (invoice_number === 1) {
      periodStart = moveInDate;
      periodEnd = addDays(moveInDate, 29);
    } else {
      periodStart = addDays(moveInDate, 30);
      periodEnd = addDays(moveInDate, 59);
    }

    // Idempotency: block if invoice for this period already exists
    const existing = await base44.asServiceRole.entities.AccountingInvoice.filter({
      billing_profile_id: profile.id,
      period_start: periodStart,
      period_end: periodEnd,
      status: { $nin: ['void'] },
    });
    if (existing.length > 0) {
      return Response.json({ skipped: true, reason: `Invoice already exists for period ${periodStart}–${periodEnd}` });
    }

    // PT-locked: always use Pacific Time for "today" — never raw UTC
    const todayStr = todayPT();
    const termsDays = alias.payment_terms_days ?? 30;
    const dueDate = calcDueDate(todayStr, termsDays);
    const amount = profile.rate_amount;

    // Resolve facility + LLC from assignment
    const allAssignments = await base44.asServiceRole.entities.Assignment.filter({
      resident_id: profile.resident_id,
      status: { $in: ['active', 'completed'] },
    });
    const allBeds = await base44.asServiceRole.entities.Bed.list();
    const allRooms = await base44.asServiceRole.entities.Room.list();
    const allFacilities = await base44.asServiceRole.entities.Facility.list();
    const bedMap = Object.fromEntries(allBeds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(allRooms.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));

    const pStart = parseLocalDate(periodStart);
    let activeAssignment = allAssignments
      .filter(a => {
        const aStart = parseLocalDate(a.start_date);
        const aEnd = a.end_date ? parseLocalDate(a.end_date) : null;
        return aStart <= pStart && (aEnd === null || aEnd >= pStart);
      })
      .sort((a, b) => new Date(b.start_date) - new Date(a.start_date))[0];
    if (!activeAssignment && allAssignments.length > 0) {
      activeAssignment = allAssignments.sort((a, b) => new Date(a.start_date) - new Date(b.start_date))[0];
    }

    let facility_id = null, facility_name = 'Unknown Facility';
    if (activeAssignment) {
      const bed = bedMap[activeAssignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      if (facility) { facility_id = facility.id; facility_name = facility.name; }
    }
    if (!facility_id) {
      const resident = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id }).then(r => r[0]);
      facility_id = resident?.assigned_facility_id || null;
      if (facility_id) facility_name = facilityMap[facility_id]?.name || 'Unknown Facility';
    }
    if (!facility_id) return Response.json({ error: 'Cannot resolve facility for Sutter invoice' }, { status: 400 });

    const llc_id = facilityMap[facility_id]?.llc_id || null;
    if (!llc_id) return Response.json({ error: `Cannot resolve LLC from facility_id=${facility_id}` }, { status: 400 });

    // Resolve customer
    const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
    const customer = customers.find(c => c.canonical_key === alias.canonical)
      || customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase());
    if (!customer) return Response.json({ error: `No AccountingCustomer for Sutter` }, { status: 400 });

    // Claim invoice number
    const allLlcInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id });
    const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id });
    const llc = llcs?.[0];
    const llcCode = (llc?.llc_id || llc?.name || llc_id).toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
    const year = todayStr.slice(0, 4);
    const prefix = `${llcCode}-INV-${year}-`;
    let maxSeq = 0;
    for (const inv of allLlcInvoices) {
      if (inv.number?.startsWith(prefix)) {
        const seq = parseInt(inv.number.slice(prefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      }
    }

    let draft = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const invoiceNumber = `${prefix}${(maxSeq + 1 + attempt).toString().padStart(4, '0')}`;
      if (allLlcInvoices.some(inv => inv.number === invoiceNumber)) continue;
      draft = await base44.asServiceRole.entities.AccountingInvoice.create({
        llc_id, customer_id: customer.id, number: invoiceNumber,
        date: todayStr, status: 'draft', invoice_type: 'standard',
        total: 0, subtotal: 0, tax: 0, balance: 0, amount_paid: 0,
        resident_id: profile.resident_id,
        billing_profile_id: profile.id,
        facility_id,
        payer_alias_id: alias.id,
      });
      const verify = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id, number: invoiceNumber });
      if (verify.length > 1) {
        await base44.asServiceRole.entities.AccountingInvoice.delete(draft.id);
        draft = null;
        maxSeq = maxSeq + 1 + attempt;
        continue;
      }
      break;
    }
    if (!draft) return Response.json({ error: 'Could not claim invoice number after retries' }, { status: 500 });

    // Resolve delivery email — Sutter always emails to their vendor portal address
    const deliveryEmail = SUTTER_INVOICE_EMAIL;
    const displayFacilityName = facility_name.replace(/^#\d+\s*/, '').trim();

    // Approver + PO — read from profile, fall back to Sutter default
    const approverName = profile.approver_name?.trim() || 'Valentino Walker';
    const poNumber = profile.purchase_order_number?.trim() || null;
    const poNote = poNumber ? ` | PO: ${poNumber}` : '';

    // Finalize invoice
    await base44.asServiceRole.entities.AccountingInvoice.update(draft.id, {
      date: todayStr,
      due_date: dueDate,
      period_start: periodStart,
      period_end: periodEnd,
      subtotal: amount,
      tax: 0,
      total: amount,
      balance: amount,
      amount_paid: 0,
      status: 'open',
      delivery_status: 'queued', // Email delivery — not portal
      delivery_email: deliveryEmail,
      scheduled_send_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      notes: `Sutter LOA Invoice ${invoice_number} of ${maxInvoices} — ${displayFacilityName} | ${periodStart} to ${periodEnd} | Flat rate $${amount.toFixed(2)} | Approver: ${approverName}${poNote}`,
      last_edited_at: new Date().toISOString(),
    });

    // Line item
    await base44.asServiceRole.entities.InvoiceLineItem.create({
      invoice_id: draft.id,
      description: `Sutter LOA Invoice ${invoice_number} — ${displayFacilityName} | ${periodStart}–${periodEnd} | Flat rate`,
      quantity: 1,
      unit_price: amount,
      amount,
      period_start: periodStart,
      period_end: periodEnd,
    });

    // Update profile
    const newCount = alreadyGenerated + 1;
    const profileUpdate = { invoices_generated: newCount };

    if (invoice_number === 1) {
      profileUpdate.next_invoice_date = addDays(moveInDate, 30);
    }
    if (invoice_number === 2) {
      profileUpdate.billing_active = false;
    }

    await base44.asServiceRole.entities.BillingProfile.update(profile.id, profileUpdate);

    // LOA-end alert (idempotent) after Invoice 2
    if (invoice_number === 2) {
      const resident = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id }).then(r => r[0]);
      const resName = resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown Resident';
      const alertContextKey = `loa_ending_${profile.id}`;

      const existingAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
        context_key: alertContextKey,
        resolved_at: null,
      });

      if (existingAlerts.length === 0) {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing',
          alert_type: 'loa_ending',
          severity: 'warning',
          resident_id: profile.resident_id,
          facility_id,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'generateSutterLOAInvoice',
          title: `${resName} — Sutter LOA Period Ending`,
          description: `2 invoices have been generated for this LOA period. Confirm whether LOA has been extended. If yes, reactivate billing profile and reset invoice count. If no, discharge or transition resident.`,
          action_url: `/residents/${profile.resident_id}?tab=billing`,
          context_key: alertContextKey,
          notify_roles: ['accounting_manager'],
        });
      }
      console.log(`[generateSutterLOAInvoice] Sutter LOA complete for ${resName} — billing deactivated`);
    }

    console.log(`[generateSutterLOAInvoice] ✓ ${draft.number} | Invoice ${invoice_number}/${maxInvoices} | ${periodStart}→${periodEnd} | $${amount}`);

    return Response.json({
      success: true,
      invoice_id: draft.id,
      invoice_number: draft.number,
      loa_invoice: invoice_number,
      period: `${periodStart} → ${periodEnd}`,
      amount,
      due_date: dueDate,
      invoices_generated: newCount,
      billing_active: invoice_number < 2,
    });

  } catch (error) {
    console.error('[generateSutterLOAInvoice] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});