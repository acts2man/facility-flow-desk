/**
 * updatePayerAliasCanonical
 * 
 * Bulk-updates a PayerAlias canonical key and cascades the change to:
 * - BillingProfile records (payer_alias_canonical field)
 * - ResidentHoldEvent records (payer_alias_canonical field)
 * 
 * Source of truth: PayerAlias.canonical is the single authoritative field.
 * All denormalized canonical references cascade from there.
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

    const body = await req.json();
    const { oldCanonical, newCanonical } = body;

    if (!oldCanonical || !newCanonical) {
      return Response.json(
        { error: 'Missing required fields: oldCanonical, newCanonical' },
        { status: 400 }
      );
    }

    const oldNorm = oldCanonical.toLowerCase().trim();
    const newNorm = newCanonical.toLowerCase().trim();

    if (oldNorm === newNorm) {
      return Response.json({ error: 'oldCanonical and newCanonical must be different' }, { status: 400 });
    }

    // 1. Update PayerAlias record
    const aliases = await base44.asServiceRole.entities.PayerAlias.filter({
      canonical: oldNorm,
    });

    if (aliases.length === 0) {
      return Response.json(
        { error: `No PayerAlias found with canonical="${oldNorm}"` },
        { status: 404 }
      );
    }

    const aliasId = aliases[0].id;
    await base44.asServiceRole.entities.PayerAlias.update(aliasId, {
      canonical: newNorm,
    });

    // 2. Update BillingProfile records with denormalized canonical
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
      payer_alias_id: aliasId,
    });

    let profilesUpdated = 0;
    for (const profile of profiles) {
      if (profile.payer_alias_canonical === oldNorm) {
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
          payer_alias_canonical: newNorm,
        });
        profilesUpdated++;
      }
    }

    // 3. Update ResidentHoldEvent records with denormalized canonical
    const holds = await base44.asServiceRole.entities.ResidentHoldEvent.list();
    let holdsUpdated = 0;
    for (const hold of holds) {
      if (hold.payer_alias_canonical === oldNorm) {
        await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
          payer_alias_canonical: newNorm,
        });
        holdsUpdated++;
      }
    }

    console.log(`[updatePayerAliasCanonical] Updated canonical: ${oldNorm} → ${newNorm}. PayerAlias: 1, BillingProfiles: ${profilesUpdated}, ResidentHoldEvents: ${holdsUpdated}`);

    return Response.json({
      success: true,
      message: `Updated canonical key from "${oldNorm}" to "${newNorm}"`,
      aliasUpdated: 1,
      profilesUpdated,
      holdsUpdated,
      totalChanged: 1 + profilesUpdated + holdsUpdated,
    });

  } catch (error) {
    console.error('[updatePayerAliasCanonical] Error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});