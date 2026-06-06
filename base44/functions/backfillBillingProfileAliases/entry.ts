/**
 * backfillBillingProfileAliases
 *
 * Fixes BillingProfile records where payer_alias_id is stale/wrong
 * by re-resolving from payer_type (source of truth).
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

    const [billingProfiles, payerAliases] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
    ]);

    const canonicalMap = Object.fromEntries(payerAliases.map(a => [a.canonical?.toLowerCase(), a]));

    const results = { fixed: [], skipped: [], errors: [] };

    for (const profile of billingProfiles) {
      try {
        if (!profile.payer_type) {
          results.skipped.push({ id: profile.id, reason: 'no payer_type' });
          continue;
        }

        const correctAlias = canonicalMap[profile.payer_type.toLowerCase()];
        if (!correctAlias) {
          results.skipped.push({ id: profile.id, reason: `no alias for payer_type: ${profile.payer_type}` });
          continue;
        }

        const needsUpdate = profile.payer_alias_id !== correctAlias.id;
        if (!needsUpdate) {
          results.skipped.push({ id: profile.id, reason: 'already correct', alias: correctAlias.alias });
          continue;
        }

        if (!dryRun) {
          await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
            payer_alias_id: correctAlias.id,
            payer_name: correctAlias.alias,
          });
        }

        results.fixed.push({
          id: profile.id,
          resident_id: profile.resident_id,
          payer_type: profile.payer_type,
          was: { payer_alias_id: profile.payer_alias_id, payer_name: profile.payer_name },
          now: { payer_alias_id: correctAlias.id, payer_name: correctAlias.alias },
          dry_run: dryRun,
        });

      } catch (err) {
        results.errors.push({ id: profile.id, error: err.message });
      }
    }

    return Response.json({
      dry_run: dryRun,
      total_evaluated: billingProfiles.length,
      fixed: results.fixed.length,
      skipped: results.skipped.length,
      errors: results.errors.length,
      details: results,
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});