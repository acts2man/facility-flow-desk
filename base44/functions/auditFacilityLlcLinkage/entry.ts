/**
 * auditFacilityLlcLinkage
 *
 * READ-ONLY admin diagnostic. Inspects Facility and LLC records to determine
 * how facilities are (or aren't) linked to LLCs. Surfaces the actual field
 * name used on Facility for the LLC reference, whether values resolve to
 * real LLC records, and aggregate linkage counts.
 *
 * Triggered by an observation from auditTodaysOnboardings: every audited
 * profile reported "LLC not resolvable from facility.llc_id". We need to
 * know whether the field is named something other than `llc_id`, whether
 * it's populated, and whether the linkage is broken at the data layer.
 *
 * Admin-gated. 401 if unauthenticated, 403 if not admin.
 *
 * Invariants:
 *   - No .create(), .update(), or .delete() calls anywhere.
 *   - No functions.invoke() calls.
 *   - No data writes of any kind.
 *
 * Invoke from the admin Functions page with body `{}` (no parameters).
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Candidate field names that might carry the LLC linkage on a Facility.
// Reported per-facility so we can see which (if any) is populated.
const LLC_REFERENCE_FIELD_CANDIDATES = [
  'llc_id',
  'llc',
  'owner_llc',
  'owner_llc_id',
  'parent_llc',
  'parent_llc_id',
  'organization_id',
  'organization',
  'entity_id',
  'business_entity_id',
];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // Bulk-load both tables.
    const [allFacilities, allLlcs] = await Promise.all([
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.LLC.list(),
    ]);

    const facilities = allFacilities || [];
    const llcs = allLlcs || [];

    // ── 1) facility_field_inventory: keys present on first facility ────
    const firstFacility = facilities[0] || null;
    const facilityFieldInventory = firstFacility
      ? Object.keys(firstFacility).sort()
      : [];

    // ── 3) llc_records_sample: id + obviously relevant fields ───────────
    // Include id, llc_id (the LLC-NNNN code), name, and any other
    // top-level field that might be useful for linkage. Don't dump
    // entire records — keep the payload small.
    const llcRecordsSample = llcs.map((l: any) => ({
      id: l.id,
      llc_id: l.llc_id ?? null,
      name: l.name ?? null,
      // Surface a few common related fields so the operator can see at
      // a glance how LLCs are identified.
      display_name: l.display_name ?? null,
      created_date: l.created_date ?? null,
      // Include the full set of top-level keys for the first LLC so we
      // can also discover unexpected field shapes.
      _all_field_names: l === llcs[0] ? Object.keys(l).sort() : undefined,
    }));

    // Build lookup maps for resolution.
    const llcByEntityId = new Map<string, any>();
    const llcByLlcIdCode = new Map<string, any>();
    for (const l of llcs as any[]) {
      if (l.id) llcByEntityId.set(l.id, l);
      if (l.llc_id) llcByLlcIdCode.set(l.llc_id, l);
    }

    // ── 5) facility_linkage_analysis ────────────────────────────────────
    // For each facility, scan candidate field names. For each that has a
    // non-null value, try to resolve it via:
    //   (a) LLC.id match (treat field value as a Base44 entity id)
    //   (b) LLC.llc_id match (treat field value as a code like "LLC-0001")
    // Report what we found.
    let withLink = 0;
    let withoutLink = 0;
    let withBrokenLink = 0;

    const facilityLinkageAnalysis = facilities.map((f: any) => {
      const present: Array<{
        field: string;
        value: any;
        resolved_by: 'entity_id' | 'llc_id_code' | null;
        resolved_llc_id: string | null;
        resolved_llc_name: string | null;
      }> = [];

      for (const candidate of LLC_REFERENCE_FIELD_CANDIDATES) {
        if (!(candidate in f)) continue; // field doesn't exist on this record
        const value = f[candidate];
        if (value === null || value === undefined || value === '') {
          // Field exists but is empty — record it so the operator sees
          // which fields are present but unpopulated.
          present.push({
            field: candidate,
            value,
            resolved_by: null,
            resolved_llc_id: null,
            resolved_llc_name: null,
          });
          continue;
        }
        // Try resolution.
        let resolvedLlc: any = null;
        let resolvedBy: 'entity_id' | 'llc_id_code' | null = null;
        const valueStr = String(value);
        if (llcByEntityId.has(valueStr)) {
          resolvedLlc = llcByEntityId.get(valueStr);
          resolvedBy = 'entity_id';
        } else if (llcByLlcIdCode.has(valueStr)) {
          resolvedLlc = llcByLlcIdCode.get(valueStr);
          resolvedBy = 'llc_id_code';
        }
        present.push({
          field: candidate,
          value,
          resolved_by: resolvedBy,
          resolved_llc_id: resolvedLlc?.llc_id ?? null,
          resolved_llc_name: resolvedLlc?.name ?? null,
        });
      }

      // Classify this facility for the summary tally.
      // - withLink: at least one candidate field resolves to a real LLC.
      // - withBrokenLink: at least one candidate field has a non-empty
      //   value that does NOT resolve to any LLC.
      // - withoutLink: no candidate field has any value at all.
      const anyResolved = present.some(p => p.resolved_by !== null);
      const anyPopulatedButUnresolved = present.some(
        p =>
          (p.value !== null && p.value !== undefined && p.value !== '') &&
          p.resolved_by === null
      );
      const anyPopulated = present.some(
        p => p.value !== null && p.value !== undefined && p.value !== ''
      );

      let classification: 'linked' | 'broken' | 'no_link';
      if (anyResolved) {
        classification = 'linked';
        withLink++;
      } else if (anyPopulatedButUnresolved) {
        classification = 'broken';
        withBrokenLink++;
      } else if (!anyPopulated) {
        classification = 'no_link';
        withoutLink++;
      } else {
        // Shouldn't reach — fall back as no_link.
        classification = 'no_link';
        withoutLink++;
      }

      // Reason summary for the broken / no_link cases.
      let reason: string | null = null;
      if (classification === 'broken') {
        const offenders = present
          .filter(p => p.value !== null && p.value !== undefined && p.value !== '' && p.resolved_by === null)
          .map(p => `${p.field}=${JSON.stringify(p.value)} (no matching LLC.id or LLC.llc_id)`);
        reason = offenders.join('; ');
      } else if (classification === 'no_link') {
        const presentButEmpty = present
          .filter(p => p.value === null || p.value === undefined || p.value === '')
          .map(p => p.field);
        if (presentButEmpty.length > 0) {
          reason = `Candidate fields present but empty: ${presentButEmpty.join(', ')}`;
        } else {
          reason = `No candidate LLC-reference field exists on this Facility record. Candidates checked: ${LLC_REFERENCE_FIELD_CANDIDATES.join(', ')}`;
        }
      }

      return {
        facility_id: f.id,
        facility_name: f.name ?? null,
        classification,
        reason,
        candidate_fields_present: present,
      };
    });

    return Response.json({
      audit_at: new Date().toISOString(),
      facility_field_inventory: facilityFieldInventory,
      total_facilities: facilities.length,
      total_llcs: llcs.length,
      llc_records_sample: llcRecordsSample,
      facility_linkage_analysis: facilityLinkageAnalysis,
      linkage_summary: {
        facilities_with_llc_link: withLink,
        facilities_without_llc_link: withoutLink,
        facilities_with_broken_link: withBrokenLink,
      },
      candidates_checked: LLC_REFERENCE_FIELD_CANDIDATES,
      note: 'READ-ONLY audit. No records were modified or created. No functions were invoked.',
    });
  } catch (error: any) {
    console.error('[auditFacilityLlcLinkage] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
