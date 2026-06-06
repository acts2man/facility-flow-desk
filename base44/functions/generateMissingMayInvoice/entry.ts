/**
 * generateMissingMayInvoice
 * Manual one-off function to generate Malcolm's missing May 1–31 Private Pay invoice
 * This was missed because the profile was created after the Apr 20 billing run
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function calcDueDate(invoiceDateStr, dayOffset) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d + dayOffset));
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { billing_profile_id, resident_id } = body;

    if (!billing_profile_id || !resident_id) {
      return Response.json({ error: 'Missing billing_profile_id or resident_id' }, { status: 400 });
    }

    // Load profile
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: billing_profile_id });
    if (!profiles?.length) return Response.json({ error: 'Profile not found' }, { status: 404 });
    const profile = profiles[0];

    // Load alias, resident, facility
    const allAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const alias = allAliases.find(a => a.id === profile.payer_alias_id);
    if (!alias) return Response.json({ error: 'Alias not found' }, { status: 404 });

    const residents = await base44.asServiceRole.entities.Resident.filter({ id: resident_id });
    if (!residents?.length) return Response.json({ error: 'Resident not found' }, { status: 404 });
    const resident = residents[0];

    const allFacilities = await base44.asServiceRole.entities.Facility.list();
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const facility_id = resident.assigned_facility_id || profile.billing_entity_id;
    const facility = facilityMap[facility_id];
    if (!facility) return Response.json({ error: 'Facility not found' }, { status: 404 });

    // Load LLC
    const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id: facility.llc_id });
    if (!llcs?.length) return Response.json({ error: 'LLC not found' }, { status: 404 });
    const llc = llcs[0];

    // Load customer
    const customers = await base44.asServiceRole.entities.AccountingCustomer.list();
    const customer = customers.find(c => c.canonical_key === alias.canonical);
    if (!customer) return Response.json({ error: 'Customer not found' }, { status: 404 });

    // Guard: check if this profile already has invoices (idempotency)
    const existingProfileInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      billing_profile_id: profile.id,
      status: { $nin: ['void'] },
    });
    if (existingProfileInvoices.length > 0) {
      return Response.json({ skipped: true, reason: `Profile already has ${existingProfileInvoices.length} invoice(s) — no catch-up needed` });
    }

    // Invoice details
    const invoiceDateStr = '2026-05-01'; // May 1
    const periodStartStr = '2026-05-01';
    const periodEndStr = '2026-05-31';
    const dueDate = '2026-05-10'; // May 10
    const amount = 1030.00; // Full monthly rate
    const dailyRate = 1030.00 / 31; // 31 days in May

    // Claim invoice number for May
    const llcCode = (llc?.llc_id || llc?.name || '').toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
    const allLlcInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llc?.llc_id });
    const prefix = `${llcCode}-INV-2026-`;
    let maxSeq = 0;
    for (const inv of allLlcInvoices) {
      if (inv.number?.startsWith(prefix)) {
        const seq = parseInt(inv.number.slice(prefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      }
    }

    const invoiceNumber = `${prefix}${(maxSeq + 1).toString().padStart(4, '0')}`;

    // Resolve delivery email
    const deliveryEmail = profile.billing_contact_email
      || profile.payer_email
      || alias.invoice_email
      || resident.responsible_party_email
      || null;

    // Create invoice
    const invoice = await base44.asServiceRole.entities.AccountingInvoice.create({
      llc_id: llc.id,
      facility_id,
      customer_id: customer.id,
      resident_id,
      billing_profile_id,
      payer_alias_id: alias.id,
      number: invoiceNumber,
      date: invoiceDateStr,
      due_date: dueDate,
      period_start: periodStartStr,
      period_end: periodEndStr,
      billing_start_date: periodStartStr,
      subtotal: amount,
      tax: 0,
      total: amount,
      balance: amount,
      amount_paid: 0,
      status: 'open',
      invoice_type: 'standard',
      delivery_email: deliveryEmail || null,
      delivery_status: deliveryEmail ? 'queued' : 'not_sent',
      scheduled_send_at: deliveryEmail ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
      notes: `Full month advance billing — ${alias.alias} | May 2026 | 31d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
      terms: 'net_15',
    });

    // Create line item
    await base44.asServiceRole.entities.InvoiceLineItem.create({
      invoice_id: invoice.id,
      resident_id,
      description: `${facility.name} | Full month advance: ${periodStartStr}–${periodEndStr} | 31d of 31d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
      charge_type: 'room_and_board',
      quantity: 31,
      unit_price: dailyRate,
      amount: amount,
      period_start: periodStartStr,
      period_end: periodEndStr,
    });

    console.log(`[generateMissingMayInvoice] ✓ ${invoiceNumber} | May 2026 | $${amount} | Sent to ${deliveryEmail || 'portal'}`);

    return Response.json({
      success: true,
      invoice_id: invoice.id,
      invoice_number: invoiceNumber,
      period: `${periodStartStr} – ${periodEndStr}`,
      amount,
      delivery_email: deliveryEmail,
    });

  } catch (error) {
    console.error('[generateMissingMayInvoice] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});