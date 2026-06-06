import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Marks legacy/misclassified PayerAliases as read-only (inactive for new selection).
 * These were incorrectly used as billing logic when they are actually billing contacts:
 * - LIFE/BMC
 * - CEPS
 * - Fiduciary
 * - Other
 * 
 * EXECUTION:
 * - Mark as inactive (or add legacy flag)
 * - Keep historical data intact
 * - Prevent selection in UI dropdowns
 * - Do NOT delete — preserve historical invoices
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const legacyCanonicals = ['life_bmc', 'ceps', 'fiduciary', 'other'];

    // Fetch all PayerAliases
    const aliases = await base44.asServiceRole.entities.PayerAlias.list();
    if (!aliases || aliases.length === 0) {
      return Response.json({ message: 'No PayerAliases found' });
    }

    const toDeactivate = aliases.filter(a => 
      legacyCanonicals.includes(a.canonical?.toLowerCase())
    );

    console.log(`[EnforceLegacy] Found ${toDeactivate.length} legacy aliases to mark inactive`);

    const results = [];
    for (const alias of toDeactivate) {
      // Mark as inactive so it doesn't appear in dropdowns
      // Keep in DB for historical invoice integrity
      await base44.asServiceRole.entities.PayerAlias.update(alias.id, {
        active: false,
      });
      results.push({
        id: alias.id,
        alias: alias.alias,
        canonical: alias.canonical,
        status: 'marked_inactive',
      });
      console.log(`[EnforceLegacy] Marked ${alias.alias} (${alias.canonical}) as inactive`);
    }

    return Response.json({
      success: true,
      message: `Marked ${toDeactivate.length} legacy PayerAliases as inactive for new selection`,
      deactivated: results,
    });

  } catch (error) {
    console.error(`[EnforceLegacy] Error: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});