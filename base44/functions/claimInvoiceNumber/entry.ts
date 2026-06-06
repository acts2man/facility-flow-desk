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
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Atomically claims a unique invoice number.
 *
 * SOURCE OF TRUTH for LLC: facility_id → Facility.llc_id (derived from assignment chain)
 * NEVER use resident.llc_id — it is a denormalized convenience field and not authoritative.
 *
 * Payload:
 *   facility_id   string  — REQUIRED. Facility derived from the resident's active assignment.
 *                           LLC is resolved server-side from Facility.llc_id.
 *   customer_id   string  — REQUIRED. AccountingCustomer ID.
 *   date          string  — Invoice date (ISO). Defaults to today.
 *
 * Optional:
 *   resident_id, billing_profile_id, payer_alias_id, notes
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    let userEmail = 'system';
    try {
      const user = await base44.auth.me();
      if (user) userEmail = user.email;
    } catch {
      // service role call — no user context
    }

    const body = await req.json();
    const { facility_id, customer_id, date, resident_id, billing_profile_id, payer_alias_id, notes, period_start, period_end } = body;

    console.log(`[claimInvoiceNumber] RECEIVED payload: facility_id=${facility_id} customer_id=${customer_id} resident_id=${resident_id} billing_profile_id=${billing_profile_id} date=${date}`);

    if (!facility_id) {
      // If facility_id missing but resident_id provided, try to resolve from active assignment
      if (resident_id) {
        console.log(`[claimInvoiceNumber] facility_id missing — attempting to resolve from active assignment for resident=${resident_id}`);
        const assignments = await base44.asServiceRole.entities.Assignment.filter({ resident_id, status: 'active' });
        console.log(`[claimInvoiceNumber] Found ${assignments.length} active assignment(s) for resident=${resident_id}`);
        if (assignments.length > 0) {
          const assignment = assignments[0];
          console.log(`[claimInvoiceNumber] Active assignment: id=${assignment.id} bed_id=${assignment.bed_id} start_date=${assignment.start_date}`);
          // Resolve facility from bed → room → facility chain
          const beds = await base44.asServiceRole.entities.Bed.filter({ id: assignment.bed_id });
          if (beds.length > 0) {
            const rooms = await base44.asServiceRole.entities.Room.filter({ id: beds[0].room_id });
            if (rooms.length > 0) {
              const resolvedFacilityId = rooms[0].facility_id;
              console.log(`[claimInvoiceNumber] Resolved facility_id=${resolvedFacilityId} via assignment chain`);
              return Response.json({ error: `Cannot create invoice: facility_id was not provided. Resolved facility_id=${resolvedFacilityId} from assignment chain — the resident's assigned_facility_id field may be stale. Please refresh the resident page and try again.` }, { status: 400 });
            }
          }
        }
        return Response.json({ error: `Cannot create invoice: no facility assignment found for this resident. Please ensure the resident has an active bed assignment before creating an invoice.` }, { status: 400 });
      }
      return Response.json({ error: 'Missing required field: facility_id — cannot derive llc_id without a facility. Ensure the resident has an active assignment.' }, { status: 400 });
    }
    if (!customer_id) return Response.json({ error: 'Missing required field: customer_id' }, { status: 400 });

    // ── Validate billing_profile_id if provided ──────────────────────────────
    if (billing_profile_id) {
      const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ id: billing_profile_id });
      const profile = profiles?.[0];
      if (!profile) {
        return Response.json({ error: `BillingProfile not found: ${billing_profile_id}` }, { status: 400 });
      }
      console.log(`[claimInvoiceNumber] Validating profile id=${billing_profile_id} status=${profile.status} start_date=${profile.start_date} end_date=${profile.end_date} | period_start=${period_start} period_end=${period_end} date=${date}`);
      if (profile.status !== 'active') {
        return Response.json({ error: `Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile status is "${profile.status}", must be "active".)` }, { status: 400 });
      }
      // Date range validation — only validate against explicitly provided period dates, NOT invoice date fallback.
      // Using invoice date as fallback caused false rejections when period_start < profile.start_date
      // (e.g. backdated invoices where the invoice date is after the profile start but period_start is before it).
      if (period_start && profile.start_date && profile.start_date > period_start) {
        return Response.json({ error: `Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile start_date ${profile.start_date} is after invoice period_start ${period_start}.)` }, { status: 400 });
      }
      if (period_end && profile.end_date && profile.end_date < period_end) {
        return Response.json({ error: `Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile end_date ${profile.end_date} is before invoice period_end ${period_end}.)` }, { status: 400 });
      }
    }

    // ── Resolve LLC from facility (assignment → facility → llc_id) ──────────
    let facilities;
    try {
      facilities = await base44.asServiceRole.entities.Facility.filter({ id: facility_id });
    } catch (err) {
      console.error(`[claimInvoiceNumber] Facility lookup threw: ${err.message}`);
      facilities = [];
    }
    console.log(`[claimInvoiceNumber] Facility lookup for id=${facility_id}: found ${facilities?.length ?? 0} result(s)`);
    if (!facilities || facilities.length === 0) {
      return Response.json({ error: `Facility not found: ${facility_id}. The resident's assigned_facility_id may be stale or point to a deleted facility. Please reassign the resident to a bed.` }, { status: 404 });
    }
    const facility = facilities[0];
    const llcCode = facility.llc_id; // e.g. "LLC-0001"
    console.log(`[claimInvoiceNumber] Facility found: name="${facility.name}" llc_id="${llcCode}"`);
    if (!llcCode) {
      return Response.json({ error: `Facility "${facility.name}" (id=${facility_id}) has no llc_id assigned. Please set an LLC on this facility before creating invoices.` }, { status: 400 });
    }

    // ── Resolve the LLC entity for the formatted code ────────────────────────
    const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id: llcCode });
    if (!llcs || llcs.length === 0) {
      return Response.json({ error: `LLC record not found for code: ${llcCode}` }, { status: 404 });
    }
    const llc = llcs[0];
    const formattedCode = (llc.llc_id || llcCode)
      .toString()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 7);

    const invoiceDate = date || new Date().toISOString().slice(0, 10);
    const year = invoiceDate.slice(0, 4);
    const prefix = `${formattedCode}-INV-${year}-`;

    // ── Find current max sequence for this LLC ───────────────────────────────
    // Filter by llc_id code stored on invoices
    const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llcCode });

    let maxSeq = 0;
    for (const inv of allInvoices) {
      if (inv.number && inv.number.startsWith(prefix)) {
        const seq = parseInt(inv.number.slice(prefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      }
    }

    // ── Claim the next available number (with collision retry) ───────────────
    const MAX_RETRIES = 10;
    let attempt = 0;
    let candidateSeq = maxSeq + 1;

    while (attempt < MAX_RETRIES) {
      const invoiceNumber = `${prefix}${candidateSeq.toString().padStart(4, '0')}`;

      const alreadyExists = allInvoices.some(inv => inv.number === invoiceNumber);
      if (alreadyExists) {
        candidateSeq++;
        attempt++;
        continue;
      }

      const draft = await base44.asServiceRole.entities.AccountingInvoice.create({
        llc_id: llcCode,
        facility_id,
        customer_id,
        number: invoiceNumber,
        date: invoiceDate,
        status: 'draft',
        invoice_type: 'standard',
        total: 0,
        subtotal: 0,
        tax: 0,
        balance: 0,
        amount_paid: 0,
        created_by_email: userEmail,
        ...(resident_id ? { resident_id } : {}),
        ...(billing_profile_id ? { billing_profile_id } : {}),
        ...(payer_alias_id ? { payer_alias_id } : {}),
        ...(notes ? { notes } : {}),
      });

      // Verify no race collision
      const verify = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id: llcCode, number: invoiceNumber });
      if (verify.length > 1) {
        await base44.asServiceRole.entities.AccountingInvoice.delete(draft.id);
        candidateSeq++;
        attempt++;
        continue;
      }

      return Response.json({
        id: draft.id,
        invoice_number: invoiceNumber,
        seq: candidateSeq,
        llc_code: formattedCode,
        llc_id: llcCode,
        facility_id,
        year,
        status: 'draft',
      });
    }

    return Response.json({ error: 'Could not claim a unique invoice number after retries. Please try again.' }, { status: 409 });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});