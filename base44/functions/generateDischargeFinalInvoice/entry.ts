/**
 * generateDischargeFinalInvoice
 *
 * One-shot utility: generates a final pro-rated invoice for a specific
 * billing profile over a given period. Used to backfill final invoices
 * for residents who were discharged before the discharge billing function
 * included invoice generation.
 *
 * Required payload:
 *   profile_id    — BillingProfile ID
 *   period_start  — YYYY-MM-DD (first day to bill)
 *   period_end    — YYYY-MM-DD (last day to bill = discharge date)
 *   discharge_status — e.g. "discharged"
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function daysBetween(startStr, endStr) {
  const s = new Date(startStr);
  const e = new Date(endStr);
  return Math.max(0, Math.round((e - s) / 86400000) + 1); // inclusive
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { profile_id, period_start, period_end, discharge_status } = await req.json();
    if (!profile_id || !period_start || !period_end) {
      return Response.json({ error: 'profile_id, period_start, period_end required' }, { status: 400 });
    }

    // Load profile
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: profile_id });
    const profile = profiles?.[0];
    if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 });

    // Load resident
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
    const resident = residents?.[0];
    if (!resident) return Response.json({ error: 'Resident not found' }, { status: 404 });

    // Load payer alias
    const alias = profile.payer_alias_id
      ? (await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id }))?.[0]
      : null;

    if (alias?.manual_only) {
      return Response.json({ skipped: true, reason: 'manual_only payer' });
    }

    // Check if already invoiced for this period
    const existing = await base44.asServiceRole.entities.AccountingInvoice.filter({ billing_profile_id: profile_id });
    const alreadyCovered = existing.some(inv =>
      inv.status !== 'void' &&
      inv.period_start <= period_end &&
      inv.period_end >= period_start
    );
    if (alreadyCovered) {
      return Response.json({ skipped: true, reason: 'period already invoiced', existing_invoices: existing.map(i => i.number) });
    }

    // Calculate amount
    const periodEndDt = new Date(period_end);
    const periodYear = periodEndDt.getFullYear();
    const month = periodEndDt.getMonth() + 1;
    const totalDaysInMonth = daysInMonth(periodYear, month);
    const days = daysBetween(period_start, period_end);

    let amount;
    if (profile.rate_type === 'daily') {
      amount = profile.rate_amount * days;
    } else {
      const dailyRate = profile.rate_amount / totalDaysInMonth;
      amount = Math.round(dailyRate * days * 100) / 100;
    }

    // Resolve facility + LLC
    const facilityId = resident.assigned_facility_id || null;
    let llcId = resident.llc_id || null;
    if (!llcId && facilityId) {
      const facs = await base44.asServiceRole.entities.Facility.filter({ id: facilityId });
      llcId = facs?.[0]?.llc_id || null;
    }

    // Resolve customer
    const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
    const canonical = alias?.canonical || profile.payer_name?.toLowerCase().replace(/\s+/g, '_');
    const customer = customers.find(c => c.canonical_key === canonical) || customers.find(c => c.is_active);
    if (!customer) return Response.json({ error: `No customer found for payer: ${profile.payer_name}` }, { status: 400 });

    // Claim invoice number inline (can't use claimInvoiceNumber — it rejects inactive profiles)
    const llcCode = llcId || 'LLC000';
    const formattedCode = llcCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
    const prefix = `${formattedCode}-INV-${periodYear}-`;
    const allLLCInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llcCode });
    let maxSeq = 0;
    for (const inv of allLLCInvoices) {
      if (inv.number?.startsWith(prefix)) {
        const seq = parseInt(inv.number.slice(prefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      }
    }
    const invoiceNumber = `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;

    // Compute due date.
    // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
    const termsMap = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
    const termDays = (typeof alias?.payment_terms_days === 'number')
      ? alias.payment_terms_days
      : (termsMap[profile.pay_terms] ?? 30);
    const dueDt = new Date(period_end);
    dueDt.setDate(dueDt.getDate() + termDays);
    const dueDate = dueDt.toISOString().split('T')[0];

    // Create invoice
    const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
      llc_id: llcId,
      facility_id: facilityId,
      customer_id: customer.id,
      resident_id: profile.resident_id,
      billing_profile_id: profile.id,
      payer_alias_id: profile.payer_alias_id || null,
      number: invoiceNumber,
      date: period_end,
      due_date: dueDate,
      period_start,
      period_end,
      billing_start_date: period_start,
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
      notes: `Final pro-rated invoice at discharge (${discharge_status || 'discharged'}). ${days} day(s): ${period_start} – ${period_end}.`,
      created_by_email: user.email,
      last_edited_by_email: user.email,
      last_edited_at: new Date().toISOString(),
    });

    // Create line item
    const unitPrice = profile.rate_type === 'daily'
      ? profile.rate_amount
      : Math.round((profile.rate_amount / totalDaysInMonth) * 100) / 100;

    await base44.asServiceRole.entities.InvoiceLineItem.create({
      invoice_id: invoice.id,
      description: `${profile.payer_name} — Final pro-rated charge (${period_start} to ${period_end}, ${days} days)`,
      quantity: days,
      unit_price: unitPrice,
      amount,
    });

    console.log(`[generateDischargeFinalInvoice] ✓ Invoice ${invoiceNumber} for ${profile.payer_name}: $${amount} (${days} days)`);

    return Response.json({
      success: true,
      invoice_id: invoice.id,
      invoice_number: invoiceNumber,
      payer_name: profile.payer_name,
      amount,
      days,
      period_start,
      period_end,
    });

  } catch (error) {
    console.error('[generateDischargeFinalInvoice] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});