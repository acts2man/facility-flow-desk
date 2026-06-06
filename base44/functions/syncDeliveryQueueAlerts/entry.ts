/**
 * syncDeliveryQueueAlerts
 *
 * Replaces the per-invoice manual_delivery_overdue / portal_upload_overdue
 * alerts that used to come out of syncSystemHealthAlerts (blocks (b) and (c),
 * removed in the same PR as this function) with TWO singleton queue-summary
 * alerts:
 *
 *   - manual_delivery_queue_summary
 *   - portal_upload_queue_summary
 *
 * Both alerts are upserted in place on every run — the title and severity
 * track the live count and oldest age, so the operator sees one persistent
 * row per queue rather than 5-10 per-invoice rows.
 *
 * Severity ladder (no info tier — alert only fires when actionable):
 *   - oldest_age_days  <  3 OR count === 0  → no alert (resolve if open)
 *   - oldest_age_days 3-6                    → warning
 *   - oldest_age_days  >= 7                  → critical
 *
 * Migration: on every run, resolves any straggler open per-invoice rows of
 * alert_type 'manual_delivery_overdue' / 'portal_upload_overdue' with
 * resolved_by 'superseded_by_queue_summary'. After the first run post-deploy
 * this loop is a no-op (because the creator was removed in this PR).
 *
 * Schedule: every 30 min via Base44 platform UI (see runbook). Aligns with
 * the polling cadence of syncSystemHealthAlerts.
 *
 * Out of scope: portal_submission_overdue, alta_portal_upload,
 * invoice_no_email, email_delivery_degraded — different signals, different
 * domains, not consolidated here.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[syncDeliveryQueueAlerts]';
const ACTION = 'delivery_queue_summary_sweep';

const LEGACY_PER_INVOICE_ALERT_TYPES = ['manual_delivery_overdue', 'portal_upload_overdue'];

const QUEUE_CONFIG = {
  manual: {
    delivery_status: 'manual_delivery_required',
    alert_type: 'manual_delivery_queue_summary',
    context_key: 'manual_delivery_queue_summary',
    action_url: '/manual-delivery-queue',
    title_prefix: 'Manual Delivery Queue',
    description_kind: 'hand delivery',
  },
  portal: {
    delivery_status: 'portal_required',
    alert_type: 'portal_upload_queue_summary',
    context_key: 'portal_upload_queue_summary',
    action_url: '/billing-portal-queue',
    title_prefix: 'Portal Upload Queue',
    description_kind: 'portal upload',
  },
};

function ageDaysSince(isoOrDate) {
  if (!isoOrDate) return null;
  const ms = new Date(isoOrDate).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor((Date.now() - ms) / 86400000);
}

function severityFor(ageDays) {
  if (ageDays >= 7) return 'critical';
  if (ageDays >= 3) return 'warning';
  return null; // below threshold — no alert
}

function pluralize(n, label) {
  return `${n} ${label}${n === 1 ? '' : 's'}`;
}

Deno.serve(async (req) => {
  const startMs = Date.now();
  try {
    const base44 = createClientFromRequest(req);
    const now = new Date().toISOString();

    // ── 0. Migration: resolve open legacy per-invoice alerts ─────────────
    // Runs every invocation; idempotent because the creator was removed in
    // the same PR. After the first run post-deploy this is always a no-op.
    let migratedCount = 0;
    try {
      const legacyOpenRows = [];
      for (const t of LEGACY_PER_INVOICE_ALERT_TYPES) {
        const rows = await base44.asServiceRole.entities.SystemAlert.filter({
          alert_type: t,
          resolved_at: null,
        }).catch((err) => {
          console.warn(`${LOG} legacy filter(${t}) failed: ${err.message}`);
          return [];
        });
        legacyOpenRows.push(...(rows || []));
      }
      for (const a of legacyOpenRows) {
        try {
          await base44.asServiceRole.entities.SystemAlert.update(a.id, {
            resolved_at: now,
            resolved_by: 'superseded_by_queue_summary',
            resolved_notes: 'Migrated to queue summary alert system',
          });
          migratedCount++;
        } catch (err) {
          console.warn(`${LOG} legacy resolve failed id=${a.id}: ${err.message}`);
        }
      }
      if (migratedCount > 0) {
        console.log(`${LOG} migration: resolved ${migratedCount} legacy per-invoice alert(s)`);
      }
    } catch (migErr) {
      console.warn(`${LOG} migration block failed (non-fatal): ${migErr.message}`);
    }

    // ── 1. Process each queue (manual + portal) ───────────────────────────
    const results = {};

    for (const [kind, cfg] of Object.entries(QUEUE_CONFIG)) {
      let invoices = [];
      try {
        invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
          delivery_status: cfg.delivery_status,
        });
      } catch (err) {
        console.error(`${LOG} ${kind}: invoice filter failed: ${err.message}`);
        results[kind] = { count: 0, oldest_age_days: null, severity: null, alert_action: 'error', error: err.message };
        continue;
      }

      const count = invoices.length;
      let oldestIso = null;
      let oldestAge = null;
      if (count > 0) {
        // Use delivery_status_set_at if present; fall back to created_date
        // or invoice date. Filter out invoices with no usable timestamp.
        let oldestMs = Infinity;
        for (const inv of invoices) {
          const ref = inv.delivery_status_set_at || inv.created_date || inv.date;
          if (!ref) continue;
          const t = new Date(ref).getTime();
          if (Number.isFinite(t) && t > 0 && t < oldestMs) {
            oldestMs = t;
            oldestIso = ref;
          }
        }
        if (oldestMs !== Infinity) {
          oldestAge = Math.floor((Date.now() - oldestMs) / 86400000);
        }
      }
      const targetSeverity = oldestAge === null ? null : severityFor(oldestAge);

      // Look up existing open summary alert by context_key.
      let existing = null;
      try {
        const existingRows = await base44.asServiceRole.entities.SystemAlert.filter({
          context_key: cfg.context_key,
          resolved_at: null,
        });
        existing = (existingRows || []).find(Boolean) || null;
      } catch (err) {
        console.warn(`${LOG} ${kind}: existing alert lookup failed: ${err.message}`);
      }

      let alertAction = 'noop';

      // Decision: should an open alert exist?
      const shouldAlertBeOpen = count > 0 && targetSeverity !== null;

      if (!shouldAlertBeOpen) {
        // Queue empty or all items under 3 days → resolve if open.
        if (existing) {
          try {
            await base44.asServiceRole.entities.SystemAlert.update(existing.id, {
              resolved_at: now,
              resolved_by: 'queue_empty_or_recent',
              resolved_notes: 'Queue empty or all items under 3 days',
            });
            alertAction = 'resolved';
            console.log(`${LOG} ${kind}: resolved existing summary (count=${count}, oldest_age=${oldestAge})`);
          } catch (err) {
            console.error(`${LOG} ${kind}: resolve failed id=${existing.id}: ${err.message}`);
            alertAction = 'error';
          }
        }
      } else {
        // count > 0 AND oldest_age >= 3 — alert should exist
        const oldestDateLabel = oldestIso ? new Date(oldestIso).toISOString().slice(0, 10) : 'unknown';
        const title = `${cfg.title_prefix}: ${pluralize(count, 'invoice')}`;
        const description = `${count} invoice(s) awaiting ${cfg.description_kind}. Oldest: ${oldestDateLabel} (${oldestAge}d). Click to open the queue.`;

        if (!existing) {
          try {
            await base44.asServiceRole.entities.SystemAlert.create({
              alert_domain: 'billing',
              alert_type: cfg.alert_type,
              severity: targetSeverity,
              assigned_role: 'accounting_manager',
              notify_roles: ['accounting_manager'],
              context_key: cfg.context_key,
              triggered_by_action: ACTION,
              triggered_at: now,
              action_url: cfg.action_url,
              escalation_status: targetSeverity === 'critical' ? 'banner' : 'none',
              title,
              description,
            });
            alertAction = 'created';
            console.log(`${LOG} ${kind}: created summary (count=${count}, oldest_age=${oldestAge}, severity=${targetSeverity})`);
          } catch (err) {
            console.error(`${LOG} ${kind}: create failed: ${err.message}`);
            alertAction = 'error';
          }
        } else {
          // Update in place. If severity escalated warning → critical, also
          // touch last_escalated_at + escalation_status.
          const update = { title, description, severity: targetSeverity };
          if (existing.severity === 'warning' && targetSeverity === 'critical') {
            update.last_escalated_at = now;
            update.escalation_status = 'banner';
          }
          try {
            await base44.asServiceRole.entities.SystemAlert.update(existing.id, update);
            alertAction = 'updated';
            console.log(`${LOG} ${kind}: updated summary (count=${count}, oldest_age=${oldestAge}, severity=${targetSeverity})`);
          } catch (err) {
            console.error(`${LOG} ${kind}: update failed id=${existing.id}: ${err.message}`);
            alertAction = 'error';
          }
        }
      }

      results[kind] = {
        count,
        oldest_age_days: oldestAge,
        severity: targetSeverity,
        alert_action: alertAction,
      };
    }

    const elapsedMs = Date.now() - startMs;
    console.log(`${LOG} done in ${elapsedMs}ms. manual=${JSON.stringify(results.manual)} portal=${JSON.stringify(results.portal)} migrated=${migratedCount}`);

    return Response.json({
      success: true,
      manual: results.manual,
      portal: results.portal,
      migrated: migratedCount,
      elapsed_ms: elapsedMs,
    });
  } catch (error) {
    console.error(`${LOG} FATAL: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
