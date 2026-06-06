/**
 * syncPayerAliasNamesToBillingProfiles
 * 
 * Bulk-updates all BillingProfiles to sync their payer_name field
 * with the current PayerAlias display name.
 * 
 * Use case: When a PayerAlias display name changes, this ensures
 * all denormalized payer_name fields on BillingProfiles stay in sync.
 * 
 * Single source of truth: PayerAlias.alias (PayerAlias records are the source)
 */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    // Admin-only operation
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Load all PayerAliases to use as lookup
    const aliases = await base44.asServiceRole.entities.PayerAlias.list();
    if (!aliases.length) {
      return Response.json({ message: 'No payer aliases found', updated: 0 });
    }

    // Load all BillingProfiles
    const profiles = await base44.asServiceRole.entities.BillingProfile.list();
    if (!profiles.length) {
      return Response.json({ message: 'No billing profiles found', updated: 0 });
    }

    // Build alias lookup map (by ID)
    const aliasMap = Object.fromEntries(aliases.map(a => [a.id, a]));

    // Filter profiles that need updating:
    // - Have a payer_alias_id pointing to a valid PayerAlias
    // - Their payer_name doesn't match the current alias.alias value
    const profilesToUpdate = profiles.filter(p => {
      if (!p.payer_alias_id) return false;
      const alias = aliasMap[p.payer_alias_id];
      if (!alias) return false;
      return p.payer_name !== alias.alias; // Out of sync
    });

    if (profilesToUpdate.length === 0) {
      return Response.json({
        message: 'All billing profiles are already in sync',
        updated: 0,
        total: profiles.length,
      });
    }

    // Perform bulk update
    const updates = [];
    for (const profile of profilesToUpdate) {
      const alias = aliasMap[profile.payer_alias_id];
      updates.push({
        id: profile.id,
        oldName: profile.payer_name,
        newName: alias.alias,
        aliasCanonical: alias.canonical,
      });
      await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
        payer_name: alias.alias,
      });
    }

    console.log(`[syncPayerAliasNamesToBillingProfiles] Updated ${updates.length} profiles`);

    return Response.json({
      success: true,
      message: 'Billing profiles synced with payer alias names',
      updated: updates.length,
      total: profiles.length,
      changes: updates.slice(0, 10), // Return first 10 for verification
      moreCount: updates.length > 10 ? updates.length - 10 : 0,
    });

  } catch (error) {
    console.error('[syncPayerAliasNamesToBillingProfiles] Error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});