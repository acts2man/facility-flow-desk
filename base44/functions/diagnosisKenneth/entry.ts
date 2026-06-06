import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 1. Find Kenneth Ginnings lead with status="placed"
    const leads = await base44.entities.Lead.filter({
      first_name: "Kenneth",
      last_name: "Ginnings",
      status: "placed"
    });

    if (leads.length === 0) {
      return Response.json({
        status: 'not_found',
        message: 'No Kenneth Ginnings lead with status=placed found'
      });
    }

    const kennethLead = leads[0];
    console.log('Kenneth Lead:', {
      id: kennethLead.id,
      name: `${kennethLead.first_name} ${kennethLead.last_name}`,
      status: kennethLead.status,
      converted_resident_id: kennethLead.converted_resident_id || 'NULL'
    });

    // 2. If converted_resident_id is null, find Kenneth resident and link
    if (!kennethLead.converted_resident_id) {
      const residents = await base44.entities.Resident.filter({
        first_name: "Kenneth",
        last_name: "Ginnings"
      });

      if (residents.length === 0) {
        return Response.json({
          diagnosis: {
            lead_id: kennethLead.id,
            converted_resident_id: null,
            resident_found: false,
            message: 'No Kenneth Ginnings resident found to link'
          }
        });
      }

      const kennethResident = residents[0];
      console.log('Kenneth Resident found:', { id: kennethResident.id, name: `${kennethResident.first_name} ${kennethResident.last_name}` });

      // Link them
      await base44.entities.Lead.update(kennethLead.id, {
        converted_resident_id: kennethResident.id
      });

      return Response.json({
        fixed: true,
        lead_id: kennethLead.id,
        resident_id: kennethResident.id,
        message: 'Kenneth lead now linked to resident. Should no longer appear in Placed column.'
      });
    }

    return Response.json({
      already_linked: true,
      lead_id: kennethLead.id,
      converted_resident_id: kennethLead.converted_resident_id,
      message: 'Kenneth lead already has converted_resident_id set'
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});