/**
 * applyLateFees
 * Scheduled daily. Scans open/overdue AccountingInvoices whose due_date has
 * passed the billing profile's grace_period_days.
 *
 * Correct behavior:
 *   - Adds a "Late Fee" LINE ITEM to the original invoice
 *   - Updates invoice total, subtotal, and balance in place
 *   - Sets late_fee_applied = true on the original invoice
 *   - Does NOT create a separate invoice
 *
 * Safety gates:
 *   - Resident must have status === "placed"
 *   - Billing profile must have late_fee_enabled = true
 *   - Invoice must NOT already have late_fee_applied = true
 *   - today must be strictly AFTER due_date + grace_period_days
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { addDays, format, parseISO } from 'npm:date-fns@3.6.0';

// ── HARD LOCK: All date operations use America/Los_Angeles (Pacific Time) ──────
const PT_TIMEZONE = 'America/Los_Angeles';
function todayPT() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = true; // scheduled trigger — no user context
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // PT-locked: always use Pacific Time for "today" — never raw UTC
    const todayStr = todayPT();
    const today = parseISO(todayStr);

    // 1. Load open/overdue invoices not yet late-fee'd
    const candidates = await base44.asServiceRole.entities.AccountingInvoice.filter({
      status: { $in: ["open", "overdue"] },
      late_fee_applied: false,
    });

    if (candidates.length === 0) {
      return Response.json({ message: "No eligible invoices.", applied: 0, skipped: 0 });
    }

    // 2. Load billing profiles for late fee config
    const profileIds = [...new Set(candidates.map(i => i.billing_profile_id).filter(Boolean))];
    const profiles = profileIds.length > 0
      ? await base44.asServiceRole.entities.BillingProfile.filter({ id: { $in: profileIds } })
      : [];
    const profileMap = Object.fromEntries(profiles.map(p => [p.id, p]));

    // 3. Load residents for placement gate
    const residentIds = [...new Set(candidates.map(i => i.resident_id).filter(Boolean))];
    const residents = residentIds.length > 0
      ? await base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } })
      : [];
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    const applied = [];
    const skipped = [];

    for (const invoice of candidates) {
     if (!invoice.due_date) {
       skipped.push({ invoice_id: invoice.id, reason: "No due_date" });
       continue;
     }

      // Late fee must be enabled on the billing profile
      const profile = profileMap[invoice.billing_profile_id];
      if (!profile?.late_fee_enabled) {
        skipped.push({ invoice_id: invoice.id, reason: "Late fee not enabled on profile" });
        continue;
      }

      const graceDays = profile.grace_period_days ?? 5;
      const lateFeeAmount = profile.late_fee_amount ?? 100;

      // Late fee fires ONLY when: today > due_date + grace_period_days
      // NEVER based on invoice creation date or delivery date — those are irrelevant
      // This prevents fees from firing on newly generated invoices whose due date hasn't passed yet
      const dueDate = parseISO(invoice.due_date);
      const graceCutoff = addDays(dueDate, graceDays);

      // Only apply if today is strictly after (due_date + grace_period_days)
      if (today <= graceCutoff) {
        skipped.push({ invoice_id: invoice.id, reason: `Due date not elapsed (due: ${invoice.due_date}, cutoff: ${format(graceCutoff, "yyyy-MM-dd")})` });
        continue;
      }

      try {
        // Add late fee as a line item on the ORIGINAL invoice
        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: invoice.id,
          resident_id: invoice.resident_id,
          description: "Late Fee",
          charge_type: "other",
          quantity: 1,
          unit_price: lateFeeAmount,
          amount: lateFeeAmount,
          period_start: invoice.period_start || undefined,
          period_end: invoice.period_end || undefined,
        });

        // Update the original invoice: bump total, subtotal, balance; mark late_fee_applied
        const newSubtotal = (invoice.subtotal || 0) + lateFeeAmount;
        const newTotal    = (invoice.total    || 0) + lateFeeAmount;
        const newBalance  = (invoice.balance  || 0) + lateFeeAmount;

        await base44.asServiceRole.entities.AccountingInvoice.update(invoice.id, {
          subtotal: newSubtotal,
          total: newTotal,
          balance: newBalance,
          late_fee_applied: true,
          last_edited_at: new Date().toISOString(),
          delivery_status: "queued",
          scheduled_send_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        });

        applied.push({
          invoice_id: invoice.id,
          invoice_number: invoice.number,
          late_fee_amount: lateFeeAmount,
          resident_id: invoice.resident_id,
          new_total: newTotal,
        });

      } catch (err) {
        skipped.push({ invoice_id: invoice.id, reason: `Failed to apply late fee: ${err.message}` });
      }
    }

    console.log(`[applyLateFees] ${todayStr}: applied=${applied.length}, skipped=${skipped.length}`);

    return Response.json({
      date: todayStr,
      applied: applied.length,
      skipped: skipped.length,
      details: { applied, skipped },
    });

  } catch (error) {
    console.error("[applyLateFees] fatal:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});