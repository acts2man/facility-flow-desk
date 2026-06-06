import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const payload = await req.json();
    const { resident_id, move_in_date, mc_pay_terms_days, remove_hold } = payload;

    if (!resident_id || !move_in_date) {
      return Response.json({ error: 'resident_id and move_in_date are required' }, { status: 400 });
    }

    // Fetch all active billing profiles for this resident
    const profiles = await base44.entities.BillingProfile.filter({
      resident_id: resident_id,
      status: 'active',
    });

    const payerAliases = await base44.entities.PayerAlias.list();
    const updates = [];

    // Determine pay terms mapping
    const payTermsMap = { 10: 'net_10', 15: 'net_15', 30: 'net_30', 45: 'net_45', 60: 'net_60', 90: 'net_90' };

    for (const profile of profiles) {
      const updateData = { start_date: move_in_date };

      const canonical = profile.payer_type?.toLowerCase() || '';
      const isMCLong = canonical.includes('mastercare') && canonical.includes('long');

      // Update pay terms for MC Long Term
      if (isMCLong && mc_pay_terms_days) {
        updateData.pay_terms = payTermsMap[mc_pay_terms_days] || 'net_30';
      }

      // Link payer_alias_id if missing (especially for Private Pay Resident's Portion)
      if (!profile.payer_alias_id) {
        const payer_name = profile.payer_name?.toLowerCase() || '';
        if (payer_name.includes('private') && payer_name.includes('resident')) {
          const privPayAlias = payerAliases.find(a => a.canonical?.toLowerCase().includes('private') && a.alias?.toLowerCase().includes('resident'));
          if (privPayAlias) {
            updateData.payer_alias_id = privPayAlias.id;
            // Apply late fees from the alias
            updateData.late_fee_enabled = privPayAlias.late_fee_enabled || false;
            updateData.late_fee_amount = privPayAlias.late_fee_amount || null;
            updateData.grace_period_days = privPayAlias.late_fee_days || null;
          }
        }
      }

      // Set hold_services based on payer type — MC payers always require hold enabled
      const isMCPayer = canonical.includes('mastercare');
      if (isMCPayer) {
        updateData.hold_services = true;
      } else if (remove_hold) {
        updateData.hold_services = false;
      }

      await base44.entities.BillingProfile.update(profile.id, updateData);
      updates.push({ profile_id: profile.id, payer_name: profile.payer_name, updated: updateData });
    }

    return Response.json({
      success: true,
      message: `Updated ${updates.length} billing profile(s)`,
      updates: updates,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});