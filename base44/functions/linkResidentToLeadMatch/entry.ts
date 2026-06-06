import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Simple fuzzy match on first + last name + DOB
function fuzzyMatch(residentName, leadName) {
  const res = residentName.toLowerCase().trim();
  const lead = leadName.toLowerCase().trim();
  return res === lead || res.includes(lead) || lead.includes(res);
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { action, resident_first_name, resident_last_name, resident_dob } = await req.json();

    if (action === "link_redhair") {
      // Find and link Redhair Stepchild
      const residents = await base44.entities.Resident.filter({
        first_name: "Redhair",
        last_name: "Stepchild",
      });
      const leads = await base44.entities.Lead.filter({
        first_name: "Redhair",
        last_name: "Stepchild",
      });

      if (!residents.length || !leads.length) {
        return Response.json({
          success: false,
          message: "Redhair Stepchild resident or lead not found",
        });
      }

      const resident = residents[0];
      const lead = leads[0];

      await base44.entities.Lead.update(lead.id, {
        converted_resident_id: resident.id,
      });

      return Response.json({
        success: true,
        message: `Linked Redhair Stepchild lead (${lead.id}) to resident (${resident.id})`,
        resident_id: resident.id,
        lead_id: lead.id,
      });
    }

    if (action === "find_lead_match") {
      // Search for unlinked leads by name + DOB
      const allLeads = await base44.entities.Lead.list();

      const matches = allLeads.filter(lead => {
        if (lead.converted_resident_id) return false; // Skip already linked leads
        const leadName = `${lead.first_name} ${lead.last_name}`;
        const residentName = `${resident_first_name} ${resident_last_name}`;
        const nameFuzzy = fuzzyMatch(residentName, leadName);
        const dobMatch = !resident_dob || lead.date_of_birth === resident_dob;
        return nameFuzzy && dobMatch;
      });

      return Response.json({
        success: true,
        matches,
      });
    }

    if (action === "link_resident_to_lead") {
      const { lead_id, resident_id } = await req.json();
      await base44.entities.Lead.update(lead_id, {
        converted_resident_id: resident_id,
      });
      return Response.json({ success: true });
    }

    return Response.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});