/**
 * checkUnpositedFundsMatch
 *
 * SCHEDULE: Daily at 7:30 AM Pacific (15:30 UTC). Register in Base44 platform
 * scheduler UI as "Daily Undeposited Funds Check" — there is no repo-level
 * cron manifest. See docs/runbooks/scheduled-functions.md.
 *
 * For each open cash_undeposited GLT, check if a matching consulting fee
 * (GL 560/671) transaction exists.
 *   • Match found → mark GLT reconciled AND resolve any open SystemAlert.
 *   • 5+ business days with no match → create SystemAlert (deduped by
 *     context_key = `undeposited_${glt.id}` so re-runs are idempotent).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function calcBusinessDaysPassed(fromDate) {
  let count = 0;
  let current = new Date(fromDate);
  const now = new Date();
  while (current < now) {
    current = new Date(current.getTime() + 86400000);
    if (current.getDay() !== 0 && current.getDay() !== 6) count++;
  }
  return count;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Authenticate
    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = true;
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const today = new Date().toISOString().split('T')[0];

    // Find all undeposited GLTs created more than 5 business days ago
    const unpositedGLTs = await base44.asServiceRole.entities.GeneralLedgerTransaction.filter({
      type: 'cash_undeposited',
      reconciled: false,
    });

    if (!unpositedGLTs || unpositedGLTs.length === 0) {
      return Response.json({ message: 'No pending undeposited funds to check.' });
    }

    // Pre-fetch open undeposited-funds alerts so we can dedupe + auto-resolve.
    const openUndepositedAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_type: 'undeposited_funds_no_match',
      resolved_at: null,
    });
    const openAlertByContextKey = {};
    for (const a of (openUndepositedAlerts || [])) {
      if (a.context_key) openAlertByContextKey[a.context_key] = a;
    }

    const processed = [];
    const alerted = [];
    const resolved = [];

    for (const glt of unpositedGLTs) {
      const gltDate = new Date(glt.transaction_date);
      const daysPassed = calcBusinessDaysPassed(gltDate);

      // Only check if 5+ business days have passed
      if (daysPassed < 5) {
        processed.push({ glt_id: glt.id, status: 'pending', days_passed: daysPassed });
        continue;
      }

      // Check for matching consulting fee transaction (560 or 671)
      const matchingTxns = await base44.asServiceRole.entities.GeneralLedgerTransaction.filter({
        llc_id: glt.llc_id,
        type: 'consulting_fee',
        gl_code: { $in: ['560', '671'] },
        amount: glt.amount,
        transaction_date: { $gte: glt.transaction_date },
      });

      const contextKey = `undeposited_${glt.id}`;

      if (matchingTxns && matchingTxns.length > 0) {
        // Match found — mark original as reconciled
        await base44.asServiceRole.entities.GeneralLedgerTransaction.update(glt.id, {
          reconciled: true,
          reconciled_date: today,
          notes: `Matched to consulting fee transaction ${matchingTxns[0].id}`,
        });
        // If a previously-created alert exists for this GLT, resolve it.
        const existingAlert = openAlertByContextKey[contextKey];
        if (existingAlert) {
          await base44.asServiceRole.entities.SystemAlert.update(existingAlert.id, {
            resolved_at: new Date().toISOString(),
            resolved_by: 'system',
          });
          resolved.push({ glt_id: glt.id, alert_id: existingAlert.id });
        }
        processed.push({
          glt_id: glt.id,
          status: 'matched',
          matched_to: matchingTxns[0].id,
          days_passed: daysPassed,
        });
        console.log(`[checkUnpositedFundsMatch] ✓ Matched undeposited funds ${glt.id} to consulting fee`);
      } else {
        // Idempotency: skip if an unresolved alert already exists for this GLT.
        if (openAlertByContextKey[contextKey]) {
          processed.push({ glt_id: glt.id, status: 'already_alerted', days_passed: daysPassed });
          continue;
        }

        // No match found — create SystemAlert
        const alert = await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'billing',
          alert_type: 'undeposited_funds_no_match',
          severity: 'critical',
          resident_id: glt.resident_id || null,
          facility_id: glt.facility_id || null,
          llc_id: glt.llc_id,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'checkUnpositedFundsMatch',
          grace_period_minutes: 0,
          notify_roles: ['accounting_manager'],
          title: `Undeposited payment — $${glt.amount} — ${daysPassed} business days old`,
          description: `Undeposited ${glt.payment_method || 'cash/check'} payment of $${glt.amount} recorded ${glt.transaction_date} has not been matched to a consulting fee (GL 560/671) transaction after ${daysPassed} business days. Payment reference: ${glt.reference_number || glt.id}.`,
          action_url: glt.resident_id ? `/residents/${glt.resident_id}` : glt.facility_id ? `/facilities/${glt.facility_id}` : null,
          context_key: contextKey,
        });

        alerted.push({
          glt_id: glt.id,
          alert_id: alert.id,
          amount: glt.amount,
          days_passed: daysPassed,
          resident_id: glt.resident_id,
          facility_id: glt.facility_id,
        });

        console.log(`[checkUnpositedFundsMatch] ⚠ Alert created for undeposited funds ${glt.id} | $${glt.amount} | LLC ${glt.llc_id}`);
      }
    }

    console.log(`[checkUnpositedFundsMatch] Processed ${processed.length}, Created ${alerted.length} alerts, Resolved ${resolved.length} alerts`);

    return Response.json({
      processed: processed.length,
      alerted: alerted.length,
      resolved: resolved.length,
      details: { processed, alerted, resolved },
    });

  } catch (error) {
    console.error('[checkUnpositedFundsMatch] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});