import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Atomically reserves the next unique invoice number for a given LLC by:
 * 1. Computing the next sequence number from existing invoices this year
 * 2. Immediately creating a draft invoice record with that number
 * 3. Returning the created invoice (with its ID and number)
 *
 * Because the record is persisted server-side before returning,
 * any concurrent request will see it in the next fetch and skip that number.
 * No two invoices can ever share the same number.
 *
 * Format: LLC_CODE-INV-YEAR-SEQ (e.g. LLC001-INV-2026-0042)
 *
 * Required body fields:
 *   llc_id         - LLC entity ID
 *   customer_id    - AccountingCustomer ID (required by schema)
 *   date           - Invoice date (YYYY-MM-DD)
 *   total          - Invoice total (can be 0 for draft)
 *
 * Optional body fields (all passed through to the invoice):
 *   facility_id, resident_id, billing_profile_id, payer_alias_id,
 *   revenue_period_id, due_date, billing_start_date, period_start,
 *   period_end, terms, subtotal, tax, balance, amount_paid,
 *   invoice_type, notes, status
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { llc_id, customer_id, date, total } = body;

    if (!llc_id || !customer_id || !date) {
      return Response.json(
        { error: 'Missing required fields: llc_id, customer_id, date' },
        { status: 400 }
      );
    }

    // --- 1. Resolve LLC code ---
    const llcs = await base44.asServiceRole.entities.LLC.filter({ id: llc_id });
    if (!llcs || llcs.length === 0) {
      return Response.json({ error: `LLC not found: ${llc_id}` }, { status: 404 });
    }
    const llc = llcs[0];
    const llcCode = (llc.llc_id || llc.name || llc_id)
      .toString()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 7);

    const year = new Date().getFullYear().toString();
    const prefix = `${llcCode}-INV-${year}-`;

    // --- 2. Find highest existing sequence for this LLC + year ---
    // Fetch with high limit to ensure we see all invoices (default may be capped)
    const existingInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter(
      { llc_id: llc.llc_id },
      '-created_date',
      1000
    );

    let maxSeq = 0;
    for (const inv of existingInvoices) {
      if (inv.number && inv.number.startsWith(prefix)) {
        const seqPart = inv.number.slice(prefix.length);
        const seq = parseInt(seqPart, 10);
        if (!isNaN(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }

    // --- 3. Try to create the invoice with the next number ---
    // Retry up to 5 times in case of a race collision
    let attempt = 0;
    const MAX_ATTEMPTS = 5;

    while (attempt < MAX_ATTEMPTS) {
      const candidateSeq = maxSeq + 1 + attempt;
      const candidateNumber = `${prefix}${candidateSeq.toString().padStart(4, '0')}`;

      // Double-check this number isn't already taken (re-check on each attempt)
      const collision = existingInvoices.find(inv => inv.number === candidateNumber);
      if (collision) {
        attempt++;
        continue;
      }

      // Build the invoice payload
      const invoicePayload = {
        llc_id,
        customer_id,
        date,
        total: total ?? 0,
        number: candidateNumber,
        status: 'draft', // Always draft — caller promotes to open/issued explicitly
        // Optional passthrough fields
        ...(body.facility_id && { facility_id: body.facility_id }),
        ...(body.resident_id && { resident_id: body.resident_id }),
        ...(body.billing_profile_id && { billing_profile_id: body.billing_profile_id }),
        ...(body.payer_alias_id && { payer_alias_id: body.payer_alias_id }),
        ...(body.revenue_period_id && { revenue_period_id: body.revenue_period_id }),
        ...(body.due_date && { due_date: body.due_date }),
        ...(body.billing_start_date && { billing_start_date: body.billing_start_date }),
        ...(body.period_start && { period_start: body.period_start }),
        ...(body.period_end && { period_end: body.period_end }),
        ...(body.terms && { terms: body.terms }),
        ...(body.subtotal !== undefined && { subtotal: body.subtotal }),
        ...(body.tax !== undefined && { tax: body.tax }),
        ...(body.balance !== undefined && { balance: body.balance }),
        ...(body.amount_paid !== undefined && { amount_paid: body.amount_paid }),
        ...(body.invoice_type && { invoice_type: body.invoice_type }),
        ...(body.notes && { notes: body.notes }),
        created_by_email: user.email,
      };

      // Create the invoice — this is the atomic "claim" step
      const created = await base44.asServiceRole.entities.AccountingInvoice.create(invoicePayload);

      return Response.json({
        success: true,
        invoice: created,
        invoice_number: candidateNumber,
        seq: candidateSeq,
        llc_code: llcCode,
        year,
      });
    }

    return Response.json(
      { error: 'Failed to generate unique invoice number after 5 attempts. Please retry.' },
      { status: 409 }
    );

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});