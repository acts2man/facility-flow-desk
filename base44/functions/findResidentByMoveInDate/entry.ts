import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    
    // Find resident with move-in date Apr 8, 2026 and MC Long Term billing profile
    const residents = await base44.entities.Resident.filter({ move_in_date: "2026-04-08" });
    
    const results = [];
    for (const resident of residents) {
      const profiles = await base44.entities.BillingProfile.filter({ resident_id: resident.id });
      const hasMCLong = profiles.some(p => p.payer_type?.toLowerCase().includes('mastercare') && p.payer_type?.toLowerCase().includes('long'));
      
      if (hasMCLong) {
        results.push({
          resident_id: resident.id,
          full_name: `${resident.first_name} ${resident.last_name}`,
          move_in_date: resident.move_in_date,
          billing_profiles: profiles.map(p => ({
            id: p.id,
            payer_name: p.payer_name,
            payer_type: p.payer_type,
            start_date: p.start_date,
            pay_terms: p.pay_terms,
            hold_services: p.hold_services,
            payer_alias_id: p.payer_alias_id,
            late_fee_enabled: p.late_fee_enabled,
            late_fee_amount: p.late_fee_amount,
          }))
        });
      }
    }
    
    return Response.json({ success: true, residents: results });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});