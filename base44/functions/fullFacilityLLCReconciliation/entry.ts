/**
 * fullFacilityLLCReconciliation
 * 
 * Complete audit of Facility-to-LLC mappings:
 * - Lists all LLCs
 * - Lists all Facilities  
 * - Identifies mismatches (wrong names, orphaned assignments)
 * - Flags what would break if we resync
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    console.log('[fullFacilityLLCReconciliation] Starting comprehensive audit...');

    // Load all data
    const [allLLCs, allFacilities, allAssignments, allBillingProfiles, allResidents] = await Promise.all([
      base44.asServiceRole.entities.LLC.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.Assignment.filter({ status: 'active' }),
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' }),
      base44.asServiceRole.entities.Resident.list(),
    ]);

    const llcMap = Object.fromEntries(allLLCs.map(l => [l.llc_id, l]));
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));

    // Count residents per facility
    const residentsPerFacility = {};
    for (const assignment of allAssignments) {
      const resident = allResidents.find(r => r.id === assignment.resident_id);
      if (resident?.assigned_facility_id) {
        residentsPerFacility[resident.assigned_facility_id] = (residentsPerFacility[resident.assigned_facility_id] || 0) + 1;
      }
    }

    // Count billing profiles per facility
    const billingPerFacility = {};
    for (const profile of allBillingProfiles) {
      const resident = allResidents.find(r => r.id === profile.resident_id);
      if (resident?.assigned_facility_id) {
        billingPerFacility[resident.assigned_facility_id] = (billingPerFacility[resident.assigned_facility_id] || 0) + 1;
      }
    }

    // Analyze each facility
    const analysis = [];
    const orphanedFacilities = [];
    const facilityNameMismatches = [];

    for (const facility of allFacilities) {
      const parentLLC = facility.llc_id ? llcMap[facility.llc_id] : null;
      const residentCount = residentsPerFacility[facility.id] || 0;
      const billingCount = billingPerFacility[facility.id] || 0;

      const record = {
        facility_id: facility.id,
        facility_name: facility.name,
        llc_id: facility.llc_id || null,
        llc_name: parentLLC?.name || null,
        residents_in_facility: residentCount,
        active_billing_profiles: billingCount,
        billing_entity_id: facility.billing_entity_id || null,
      };

      if (!parentLLC) {
        orphanedFacilities.push(record);
      } else {
        // Check if facility name matches LLC name pattern
        // (e.g., facility "Blessed Hands" shouldn't exist under LLC "Diana Garcia")
        const facilityNameClean = facility.name?.toLowerCase().replace(/[#0-9]/g, '').trim() || '';
        const llcNameClean = parentLLC.name?.toLowerCase().trim() || '';
        
        if (facilityNameClean && llcNameClean && !facilityNameClean.includes(llcNameClean.split(' ')[0]) && !llcNameClean.includes(facilityNameClean.split(' ')[0])) {
          facilityNameMismatches.push({
            ...record,
            issue: `Facility name "${facility.name}" doesn't match LLC "${parentLLC.name}"`,
          });
        }
      }

      analysis.push(record);
    }

    // Check for data dependencies
    const dataRisks = [];
    
    if (facilityNameMismatches.length > 0) {
      dataRisks.push({
        type: 'FACILITY_NAME_MISMATCH',
        count: facilityNameMismatches.length,
        description: `${facilityNameMismatches.length} facilities have names that don't match their parent LLC`,
        breaking: false,
        why: 'Facility names are cosmetic/display only. Renaming won\'t break anything since lookups use facility.id and facility.llc_id, not names.',
      });
    }

    if (orphanedFacilities.length > 0) {
      dataRisks.push({
        type: 'ORPHANED_LLC',
        count: orphanedFacilities.length,
        description: `${orphanedFacilities.length} facilities have no parent LLC assigned`,
        breaking: true,
        why: 'These facilities cannot bill residents because LLC is required for invoice generation and financial tracking.',
      });
    }

    // Check for facilities with active residents but no LLC
    const facilityRisks = facilityNameMismatches.concat(orphanedFacilities).filter(f => f.residents_in_facility > 0);
    if (facilityRisks.length > 0) {
      dataRisks.push({
        type: 'RESIDENTS_IN_MISCONFIGURED_FACILITY',
        count: facilityRisks.length,
        description: `${facilityRisks.length} misconfigured facilities have ${facilityRisks.reduce((sum, f) => sum + f.residents_in_facility, 0)} active residents`,
        breaking: true,
        why: 'Activation wizard will fail because it can\'t find valid BillingEntity for these facilities.',
      });
    }

    console.log(`[fullFacilityLLCReconciliation] Analysis: ${analysis.length} total facilities, ${facilityNameMismatches.length} name mismatches, ${orphanedFacilities.length} orphaned LLCs`);

    return Response.json({
      audit_status: 'complete',
      timestamp: new Date().toISOString(),
      summary: {
        total_facilities: allFacilities.length,
        total_llcs: allLLCs.length,
        total_active_residents: allResidents.filter(r => r.status === 'active').length,
        facilities_with_name_mismatches: facilityNameMismatches.length,
        facilities_with_orphaned_llc: orphanedFacilities.length,
      },
      data_risks: dataRisks,
      facility_analysis: analysis.sort((a, b) => (a.llc_name || '').localeCompare(b.llc_name || '')),
      mismatched_facilities: facilityNameMismatches.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
      orphaned_facilities: orphanedFacilities.sort((a, b) => a.facility_name.localeCompare(b.facility_name)),
    });

  } catch (error) {
    console.error('[fullFacilityLLCReconciliation] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});