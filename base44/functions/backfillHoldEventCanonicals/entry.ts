/**
 * backfillHoldEventCanonicals
 *
 * Fixes all ResidentHoldEvent records that have wrong or missing payer_alias_canonical
 * by re-resolving from the linked BillingProfile.payer_type (source of truth).
 *
 * payer_type "MasterCare_Recoup".toLowerCase() === "mastercare_recoup" (canonical)
 *
 * Admin only. Safe to run multiple times (idempotent).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const dryRun = body.dry_run !== false; // default: dry run

    // Load all hold events, billing profiles, and payer aliases
    const [holdEvents, billingProfiles, payerAliases] = await Promise.all([
      base44.asServiceRole.entities.ResidentHoldEvent.list(),
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    const profileMap = Object.fromEntries(billingProfiles.map(p => [p.id, p]));
    // Build canonical → alias map for fast lookup
    const canonicalMap = Object.fromEntries(payerAliases.map(a => [a.canonical?.toLowerCase(), a]));
    const idMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));

    const results = { fixed: [], skipped: [], errors: [] };

    for (const hold of holdEvents) {
      try {
        // Resolve the correct alias from billing profile payer_type (source of truth)
        let correctAlias = null;

        if (hold.billing_profile_id) {
          const profile = profileMap[hold.billing_profile_id];
          if (profile?.payer_type) {
            correctAlias = canonicalMap[profile.payer_type.toLowerCase()] || null;
          }
          if (!correctAlias && profile?.payer_alias_id) {
            correctAlias = idMap[profile.payer_alias_id] || null;
          }
        }

        // If still no alias, try existing hold payer_alias_id
        if (!correctAlias && hold.payer_alias_id) {
          correctAlias = idMap[hold.payer_alias_id] || null;
        }

        if (!correctAlias) {
          results.skipped.push({ id: hold.id, reason: 'no alias resolved' });
          continue;
        }

        const correctCanonical = correctAlias.canonical?.toLowerCase() || '';
        const correctAliasId = correctAlias.id;
        const correctPayerName = correctAlias.alias;

        // Check if update is needed
        const needsUpdate =
          hold.payer_alias_canonical !== correctCanonical ||
          hold.payer_alias_id !== correctAliasId ||
          hold.payer_name !== correctPayerName;

        if (!needsUpdate) {
          results.skipped.push({ id: hold.id, reason: 'already correct', canonical: correctCanonical });
          continue;
        }

        if (!dryRun) {
          await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
            payer_alias_id: correctAliasId,
            payer_alias_canonical: correctCanonical,
            payer_name: correctPayerName,
          });
        }

        results.fixed.push({
          id: hold.id,
          was: { canonical: hold.payer_alias_canonical, payer_name: hold.payer_name },
          now: { canonical: correctCanonical, payer_name: correctPayerName },
          dry_run: dryRun,
        });

      } catch (err) {
        results.errors.push({ id: hold.id, error: err.message });
      }
    }

    return Response.json({
      dry_run: dryRun,
      total_evaluated: holdEvents.length,
      fixed: results.fixed.length,
      skipped: results.skipped.length,
      errors: results.errors.length,
      details: results,
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});