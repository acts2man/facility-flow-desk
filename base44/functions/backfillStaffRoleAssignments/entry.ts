import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

/**
 * backfillStaffRoleAssignments — one-time migration.
 *
 * Creates ONE primary StaffRoleAssignment per existing Staff, derived from the
 * legacy single Staff.role + Staff.assigned_facility_id. This is the HR
 * dimension only — it does NOT touch FunctionalAssignment or any permission.
 *
 * Idempotent and safe to re-run (e.g. after a CSV import):
 *   - Skips any Staff that already has >=1 StaffRoleAssignment row.
 *   - Skips + reports any Staff with no assigned_facility_id (needs a facility
 *     before a role row can be created).
 *   - Skips + reports any Staff whose legacy role can't be mapped (returns it
 *     under needs_manual rather than guessing).
 *
 * DRY-RUN by default. Returns exactly what WOULD be created without writing.
 * Run with { "dry_run": false } to perform the live backfill.
 *
 * Request body (all optional):
 *   { "dry_run": true }   // default true; false = perform writes
 *
 * Confirmed real data: every Staff is caregiver except one care_home_director —
 * both exact mappings, zero needs_manual expected.
 */

// Legacy Staff.role (all three historical vocabularies) -> new staff_role.
// Mirrors src/lib/staffRoles.js LEGACY_ROLE_MAP (kept inline because Deno
// functions can't import the frontend bundle).
const LEGACY_ROLE_MAP: Record<string, string> = {
  caregiver: "caregiver",
  placement_agent: "placement_agent",
  stationed_administrator: "stationed_administrator",
  care_home_director: "care_home_director",
  office_manager: "office_manager",
  primary_caregiver: "caregiver",
  care_home_staff: "caregiver",
  reliever_volunteer: "caregiver",
  licensee: "stationed_administrator",
  roaming_administrator: "administrator_overseer",
  admin: "office_manager",
  manager: "team_lead",
  care_home_admin: "team_lead",
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== "admin") {
      return Response.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* body optional */ }
    // DRY-RUN by default — only an explicit dry_run:false performs writes.
    const dryRun: boolean = body?.dry_run !== false;

    const [allStaff, allRows] = await Promise.all([
      base44.asServiceRole.entities.Staff.list("-created_date", 10000),
      base44.asServiceRole.entities.StaffRoleAssignment.list("-created_date", 10000),
    ]);

    const staffWithRows = new Set(allRows.map((r: any) => r.staff_id));

    const planned: any[] = [];
    const skippedExisting: any[] = [];
    const missingFacility: any[] = [];
    const needsManual: any[] = [];

    for (const s of allStaff) {
      const name = s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.id;
      if (staffWithRows.has(s.id)) {
        skippedExisting.push({ staff_id: s.id, name });
        continue;
      }
      if (!s.assigned_facility_id) {
        missingFacility.push({ staff_id: s.id, name, legacy_role: s.role || null });
        continue;
      }
      const mapped = LEGACY_ROLE_MAP[s.role];
      if (!mapped) {
        needsManual.push({ staff_id: s.id, name, legacy_role: s.role || null });
        continue;
      }
      planned.push({
        staff_id: s.id,
        name,
        facility_id: s.assigned_facility_id,
        legacy_role: s.role,
        staff_role: mapped,
      });
    }

    let created = 0;
    const createErrors: any[] = [];
    if (!dryRun) {
      for (const p of planned) {
        try {
          await base44.asServiceRole.entities.StaffRoleAssignment.create({
            staff_id: p.staff_id,
            facility_id: p.facility_id,
            staff_role: p.staff_role,
            is_primary: true,
            status: "active",
          });
          created++;
        } catch (err) {
          createErrors.push({ staff_id: p.staff_id, name: p.name, error: (err as Error).message });
        }
      }
    }

    return Response.json({
      dry_run: dryRun,
      total_staff: allStaff.length,
      planned_count: planned.length,
      created_count: dryRun ? 0 : created,
      skipped_existing_count: skippedExisting.length,
      missing_facility_count: missingFacility.length,
      needs_manual_count: needsManual.length,
      create_error_count: createErrors.length,
      planned,
      skipped_existing: skippedExisting,
      missing_facility: missingFacility,
      needs_manual: needsManual,
      create_errors: createErrors,
    });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
});
