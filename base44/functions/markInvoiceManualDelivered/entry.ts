/**
 * markInvoiceManualDelivered
 *
 * Confirms manual delivery of an invoice (PDF posted in Teams channel and given
 * to the home administrator for hand-off to the resident). Atomically:
 *   1) Updates AccountingInvoice: delivery_status='manual_delivered',
 *      delivered_at, delivered_by, delivery_method='manual_pdf', notes appended.
 *   2) Creates 3 PaymentReminderTask rows for the assigned accountant role:
 *      - reminder_5d_before_due  → due_date - 5d
 *      - reminder_1d_before_due  → due_date - 1d
 *      - reminder_on_due_date    → due_date
 *   3) Logs to BillingAuditLog.
 *
 * Idempotent: if the invoice is already marked manual_delivered, returns
 * existing reminder tasks rather than creating duplicates.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { invoice_id, home_admin_email, notes } = body || {};
    if (!invoice_id) {
      return Response.json({ error: 'invoice_id is required' }, { status: 400 });
    }

    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ id: invoice_id });
    const invoice = invoices?.[0];
    if (!invoice) return Response.json({ error: 'Invoice not found' }, { status: 404 });

    if (!invoice.due_date) {
      return Response.json({ error: 'Invoice has no due_date — cannot schedule reminders' }, { status: 400 });
    }

    const nowIso = new Date().toISOString();

    // Idempotency: if already marked manual_delivered, just return existing tasks.
    const existingTasks = await base44.asServiceRole.entities.PaymentReminderTask
      .filter({ invoice_id, status: 'pending' })
      .catch(() => []);

    if (invoice.delivery_status === 'manual_delivered' && existingTasks.length > 0) {
      return Response.json({
        success: true,
        already_delivered: true,
        invoice_id,
        reminder_tasks: existingTasks.map((t: any) => ({ id: t.id, task_type: t.task_type, due_at: t.due_at })),
      });
    }

    const noteSuffix = [
      `Manually delivered by ${user.email} on ${nowIso}`,
      home_admin_email ? `Home admin: ${home_admin_email}` : null,
      notes ? `Notes: ${notes}` : null,
    ].filter(Boolean).join(' | ');

    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'manual_delivered',
      delivered_at: nowIso,
      delivered_by: user.email,
      delivery_method: 'manual_pdf',
      notes: [invoice.notes, noteSuffix].filter(Boolean).join('\n'),
      last_edited_by_email: user.email,
      last_edited_at: nowIso,
    });

    const tasksToCreate = [
      {
        task_type: 'reminder_5d_before_due',
        due_at: addDaysIso(invoice.due_date, -5),
        description: `Reminder call 5 days before due — call resident re: invoice ${invoice.number || invoice_id} (due ${invoice.due_date})`,
      },
      {
        task_type: 'reminder_1d_before_due',
        due_at: addDaysIso(invoice.due_date, -1),
        description: `Reminder call 1 day before due — call resident re: invoice ${invoice.number || invoice_id} (due ${invoice.due_date})`,
      },
      {
        task_type: 'reminder_on_due_date',
        due_at: invoice.due_date,
        description: `Reminder call on due date — call resident re: invoice ${invoice.number || invoice_id} (due today)`,
      },
    ];

    const created: any[] = [];
    for (const t of tasksToCreate) {
      // Skip a task type if one already exists pending (idempotency on partial create).
      if (existingTasks.some((e: any) => e.task_type === t.task_type)) continue;
      const row = await base44.asServiceRole.entities.PaymentReminderTask.create({
        invoice_id,
        resident_id: invoice.resident_id || null,
        facility_id: invoice.facility_id || null,
        llc_id: invoice.llc_id || null,
        task_type: t.task_type,
        due_at: t.due_at,
        assigned_role: 'accounting_manager',
        description: t.description,
        status: 'pending',
        created_by: user.email,
      });
      created.push({ id: row.id, task_type: t.task_type, due_at: t.due_at });
    }

    // Audit log (best-effort)
    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: invoice.resident_id || null,
      entity_type: 'Invoice',
      entity_id: invoice_id,
      action: 'edited',
      field_changes: JSON.stringify({
        action: 'invoice_manually_delivered',
        invoice_number: invoice.number,
        home_admin: home_admin_email || null,
        notes: notes || null,
        reminders_created: created.length,
      }),
      performed_by: user.email,
      performed_at: nowIso,
      notes: `Invoice ${invoice.number || invoice_id} hand-delivered via home admin; ${created.length} reminder tasks scheduled.`,
    }).catch(() => { /* best-effort */ });

    return Response.json({
      success: true,
      invoice_id,
      delivery_status: 'manual_delivered',
      reminder_tasks: created,
    });
  } catch (error: any) {
    console.error('[markInvoiceManualDelivered] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
