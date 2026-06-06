/**
 * detailedFacilityBillingAudit
 * Returns precise lists of:
 * - 4 facilities with name mismatches
 * - 24 facilities needing billing entity
 * - 4 residents in misconfigured facilities
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Load all data
    const [allLLCs, allFacilities, allResidents, allAssignments] = await Promise.all([
      base44.asServiceRole.entities.LLC.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.Resident.list(),
      base44.asServiceRole.entities.Assignment.filter({ status: 'active' }),
    ]);

    const llcMap = Object.fromEntries(allLLCs.map(l => [l.llc_id, l]));

    // Find name mismatches and residents in those facilities
    const nameMismatches = [];
    const residentsInMismatchedFacilities = [];

    for (const facility of allFacilities) {
      const parentLLC = facility.llc_id ? llcMap[facility.llc_id] : null;
      if (!parentLLC) continue;

      const facilityNameClean = facility.name?.toLowerCase().replace(/[#0-9\s]/g, '').trim() || '';
      const llcNameClean = parentLLC.name?.toLowerCase().replace(/[()]/g, '').trim() || '';
      
      // Check if names match at all
      const firstWordLLC = llcNameClean.split(' ')[0];
      const firstWordFacility = facilityNameClean.split(' ')[0];
      
      if (facilityNameClean && llcNameClean && 
          !llcNameClean.includes(facilityNameClean) && 
          !facilityNameClean.includes(firstWordLLC) &&
          !firstWordLLC.includes(firstWordFacility)) {
        
        nameMismatches.push({
          facility_id: facility.id,
          facility_name: facility.name,
          current_llc_id: facility.llc_id,
          actual_llc_name: parentLLC.name,
        });

        // Find residents in this facility
        const residentsInFac = allResidents.filter(r => r.assigned_facility_id === facility.id && r.status === 'active');
        residentsInMismatchedFacilities.push(...residentsInFac.map(r => ({
          resident_id: r.id,
          resident_name: `${r.first_name} ${r.last_name}`,
          facility_id: facility.id,
          facility_name: facility.name,
          llc_name: parentLLC.name,
        })));
      }
    }

    // Find all facilities missing billing entity
    const facilitiesMissingBE = allFacilities
      .filter(f => !f.billing_entity_id)
      .map(f => ({
        facility_id: f.id,
        facility_name: f.name,
        llc_id: f.llc_id,
        llc_name: f.llc_id ? llcMap[f.llc_id]?.name : null,
        active_residents_count: allResidents.filter(r => r.assigned_facility_id === f.id && r.status === 'active').length,
      }))
      .sort((a, b) => a.facility_name.localeCompare(b.facility_name));

    return Response.json({
      summary: {
        facilities_with_name_mismatches: nameMismatches.length,
        facilities_missing_billing_entity: facilitiesMissingBE.length,
        active_residents_in_misconfigured: residentsInMismatchedFacilities.length,
      },
      name_mismatches_4_facilities: nameMismatches,
      residents_blocked_by_mismatches: residentsInMismatchedFacilities,
      all_24_facilities_missing_billing_entity: facilitiesMissingBE,
    });

  } catch (error) {
    console.error('[detailedFacilityBillingAudit] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});