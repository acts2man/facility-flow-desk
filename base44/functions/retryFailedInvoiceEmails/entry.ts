/**
 * retryFailedInvoiceEmails
 *
 * SCHEDULE: Every 30 minutes. Register in Base44 platform scheduler UI as
 * "Retry Failed Invoice Emails" — there is no repo-level cron manifest.
 * See docs/runbooks/scheduled-functions.md.
 *
 * Re-attempts invoice email delivery for invoices stuck in delivery_status='failed'
 * with delivery_attempts < 3. Uses exponential backoff per spec:
 *   - 1st retry: at least 1h after last attempt
 *   - 2nd retry: at least 4h after last attempt
 *   - 3rd retry: at least 9h after last attempt
 *
 * After 3 failed attempts the invoice stays in 'failed' for the Manual Delivery
 * Queue / accounting follow-up — this function will not pick it up again.
 *
 * Calls processInvoiceDelivery for each candidate; that function performs the
 * actual send and updates delivery_attempts / last_delivery_error /
 * last_delivery_attempted_at / delivery_status.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[retryFailedInvoiceEmails]';

function backoffElapsedHours(attempts: number): number {
  // attempts is the number of completed attempts so far (1, 2, or 3 here).
  // Hours to wait before the NEXT attempt: attempts^2 → 1, 4, 9.
  return Math.pow(attempts, 2);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Allow scheduled (no user) or admin manual run.
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== 'admin') {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const failed = await base44.asServiceRole.entities.AccountingInvoice.filter({
      delivery_status: 'failed',
    });

    const now = Date.now();
    const candidates: any[] = [];
    const skipped: any[] = [];

    for (const inv of (failed || [])) {
      const attempts = inv.delivery_attempts || 0;
      if (attempts >= 3) {
        skipped.push({ id: inv.id, reason: 'max_attempts_reached', attempts });
        continue;
      }
      if (!inv.last_delivery_attempted_at) {
        // No timestamp recorded — retry immediately (first re-attempt).
        candidates.push(inv);
        continue;
      }
      const last = new Date(inv.last_delivery_attempted_at).getTime();
      const elapsedHours = (now - last) / 3600000;
      const required = backoffElapsedHours(attempts);
      if (elapsedHours < required) {
        skipped.push({
          id: inv.id,
          reason: 'backoff',
          attempts,
          elapsed_hours: Number(elapsedHours.toFixed(2)),
          required_hours: required,
        });
        continue;
      }
      candidates.push(inv);
    }

    const baseUrl = Deno.env.get('BASE44_FUNCTION_URL') || Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('BASE44_SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

    const retried: any[] = [];
    for (const inv of candidates) {
      try {
        // Prefer SDK function invocation if available.
        if (typeof (base44 as any).functions?.processInvoiceDelivery === 'function') {
          await (base44 as any).functions.processInvoiceDelivery({ invoice_id: inv.id });
          retried.push({ id: inv.id, attempts_before: inv.delivery_attempts || 0 });
          continue;
        }
        // Fallback: direct HTTP invocation.
        if (baseUrl) {
          const url = baseUrl.endsWith('/')
            ? `${baseUrl}functions/v1/processInvoiceDelivery`
            : `${baseUrl}/functions/v1/processInvoiceDelivery`;
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (serviceKey) headers['Authorization'] = `Bearer ${serviceKey}`;
          await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ invoice_id: inv.id }),
          });
          retried.push({ id: inv.id, attempts_before: inv.delivery_attempts || 0, via: 'http' });
        } else {
          skipped.push({ id: inv.id, reason: 'no_invocation_path' });
        }
      } catch (err: any) {
        console.error(`${LOG} retry error for invoice=${inv.id}: ${err.message}`);
        skipped.push({ id: inv.id, reason: 'invoke_error', error: err.message });
      }
    }

    console.log(`${LOG} ✓ ${retried.length} retried, ${skipped.length} skipped (of ${(failed || []).length} failed total)`);

    return Response.json({
      success: true,
      total_failed: (failed || []).length,
      retried: retried.length,
      skipped: skipped.length,
      details: { retried, skipped },
    });
  } catch (error: any) {
    console.error(`${LOG} ERROR:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
