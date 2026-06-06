/**
 * migrateBillingProfileEnums
 * Admin-only function to migrate old enum values to new ones in BillingProfile records.
 * 
 * Old → New mappings:
 * - payer_type: "MasterCare_Recoup" → "MasterCare_Recuperative"
 * - billing_type: "recoup" → "recuperative"
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Fetch all billing profiles
    const allProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    
    const updates = [];
    
    // Find profiles with old enum values
    for (const profile of allProfiles) {
      let needsUpdate = false;
      const updateData = {};
      
      // Check payer_type
      if (profile.payer_type === 'MasterCare_Recoup') {
        updateData.payer_type = 'MasterCare_Recuperative';
        needsUpdate = true;
      }
      
      // Check billing_type
      if (profile.billing_type === 'recoup') {
        updateData.billing_type = 'recuperative';
        needsUpdate = true;
      }
      
      if (needsUpdate) {
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, updateData);
        updates.push({
          id: profile.id,
          resident_id: profile.resident_id,
          old_payer_type: profile.payer_type,
          new_payer_type: updateData.payer_type,
          old_billing_type: profile.billing_type,
          new_billing_type: updateData.billing_type,
        });
      }
    }

    return Response.json({
      message: `Migrated ${updates.length} billing profiles`,
      updated_count: updates.length,
      updates,
    });

  } catch (error) {
    console.error('[migrateBillingProfileEnums] error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});