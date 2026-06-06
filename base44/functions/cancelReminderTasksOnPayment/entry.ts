/**
 * cancelReminderTasksOnPayment
 *
 * SCHEDULE: Daily (or hourly if desired). Sweeps PaymentReminderTask rows where
 * the linked AccountingInvoice has status='paid' or balance <= 0 and marks any
 * still-pending reminders as auto_completed. Tasks for invoices that go past
 * due remain open (per spec) so collections workflow picks them up.
 *
 * Also runnable on-demand by admin to clean up after manual payment posting.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[cancelReminderTasksOnPayment]';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== 'admin') {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const pending = await base44.asServiceRole.entities.PaymentReminderTask
      .filter({ status: 'pending' });

    if (!pending || pending.length === 0) {
      return Response.json({ success: true, cancelled: 0, message: 'No pending reminders.' });
    }

    const invoiceIds = [...new Set(pending.map((t: any) => t.invoice_id).filter(Boolean))];
    const invoiceById: Record<string, any> = {};
    for (const id of invoiceIds) {
      const inv = await base44.asServiceRole.entities.AccountingInvoice.filter({ id }).catch(() => []);
      if (inv?.[0]) invoiceById[id] = inv[0];
    }

    const nowIso = new Date().toISOString();
    let cancelled = 0;

    for (const t of pending) {
      const inv = invoiceById[t.invoice_id];
      if (!inv) continue;
      const isPaid = inv.status === 'paid' || (inv.balance != null && inv.balance <= 0 && inv.status !== 'void');
      if (!isPaid) continue;
      await base44.asServiceRole.entities.PaymentReminderTask.update(t.id, {
        status: 'auto_completed',
        completed_at: nowIso,
        completed_by: 'system',
        completion_note: `Invoice paid before reminder fired (status=${inv.status}, balance=${inv.balance})`,
      });
      cancelled++;
    }

    console.log(`${LOG} ✓ Auto-cancelled ${cancelled} reminder tasks (of ${pending.length} pending)`);

    return Response.json({ success: true, cancelled, total_pending: pending.length });
  } catch (error: any) {
    console.error(`${LOG} ERROR:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
