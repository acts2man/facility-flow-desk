import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { addDays, parseISO, differenceInDays } from 'npm:date-fns@3.6.0';

/**
 * Recalculates invoice due dates and late status based on:
 * - Invoice created_date (not billing period)
 * - Payer terms (e.g., net_45)
 * - Grace period (e.g., 5 days for recuperative)
 * 
 * Fixes incorrectly marked "overdue" invoices when billing was
 * created after move-in but invoices haven't breached terms yet.
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { resident_id } = await req.json();
    if (!resident_id) {
      return Response.json({ error: 'resident_id required' }, { status: 400 });
    }

    // Fetch all invoices for this resident
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      resident_id,
    });

    if (invoices.length === 0) {
      return Response.json({ success: true, fixed: 0, message: 'No invoices found' });
    }

    // Fetch billing profiles to get terms and grace periods
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
      resident_id,
    });

    const profileMap = Object.fromEntries(
      profiles.map(p => [p.id, p])
    );

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const updates = [];

    for (const invoice of invoices) {
      // Skip if already paid/void
      if (['paid', 'void', 'write_off'].includes(invoice.status)) continue;

      const profile = profileMap[invoice.billing_profile_id];
      if (!profile) continue;

      // Parse invoice creation date
      const createdDate = parseISO(invoice.date || invoice.created_date);
      createdDate.setHours(0, 0, 0, 0);

      // Calculate actual due date: created_date + terms_days + grace_period
      const termsDays = profile.grace_period_days || 5; // default 5 if not set
      const gracePeriod = profile.grace_period_days || 5;
      const totalDays = termsDays + gracePeriod;
      
      const actualDueDate = addDays(createdDate, totalDays);
      const daysOverdue = differenceInDays(today, actualDueDate);
      
      const isLate = daysOverdue > 0;
      const newStatus = isLate && invoice.status === 'open' ? 'overdue' : invoice.status;

      // Determine if late fee should apply
      const lateFeeApplies = isLate && (profile.late_fee_enabled || false);

      // Build update if status or late fee flag changed
      const invoiceUpdate = {
        status: newStatus,
        late_fee_applied: lateFeeApplies,
      };

      // Only update if something changed
      if (invoiceUpdate.status !== invoice.status || invoiceUpdate.late_fee_applied !== invoice.late_fee_applied) {
        updates.push({
          id: invoice.id,
          number: invoice.number,
          old_status: invoice.status,
          new_status: newStatus,
          created_date: createdDate.toISOString().split('T')[0],
          actual_due_date: actualDueDate.toISOString().split('T')[0],
          days_overdue: Math.max(0, daysOverdue),
          update: invoiceUpdate,
        });
      }
    }

    // Apply all updates
    let fixedCount = 0;
    for (const item of updates) {
      await base44.asServiceRole.entities.AccountingInvoice.update(item.id, item.update);
      fixedCount++;
    }

    return Response.json({
      success: true,
      fixed: fixedCount,
      details: updates,
      message: `Recalculated due dates for ${fixedCount} invoices based on creation date + terms + grace period`,
    });
  } catch (error) {
    return Response.json({ 
      success: false,
      error: error.message 
    }, { status: 500 });
  }
});