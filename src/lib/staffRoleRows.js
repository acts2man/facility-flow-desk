// Staff edit form (StaffFormDialog) → staff_role_assignment writes.
//
// Each role group (one role + many homes) becomes one row per home, upserted
// on (staff_id, facility_id, staff_role), plus a delete for every loaded row
// whose (home, role) pair is no longer selected. Rows that stay are updated in
// place, never deleted and recreated.
//
// PAY: a viewer without canViewPayRates never receives the pay columns (they
// are stripped at fetch time, see payRateVisibility.js), so their form holds
// blanks where the pay is. Writing those blanks set every role's pay to NULL.
// So pay is written ONLY when includePay is true. Without it the rows name no
// pay column at all: the upsert's UPDATE leaves the existing pay as it is, and
// a newly added home gets the column defaults (no pay, same as today for a
// new row), to be set by a payroll user.

export const ROLE_PAY_FIELDS = [
  "pay_rate",
  "pay_rate_type",
  "pay_frequency",
  "pay_cycle_start_date",
  "pay_one_time_date",
];

const roleKey = (facility_id, staff_role) => `${facility_id}::${staff_role}`;

/**
 * @param {object} p
 * @param {Array}  p.roleGroups        form groups ({ staff_role, facility_ids, pay_* })
 * @param {string} p.staffId
 * @param {object|null} p.primaryGroup the group chosen as primary
 * @param {string|null} p.primaryFacilityId
 * @param {Array}  p.loadedRows        role rows fetched when the form opened
 * @param {boolean} p.includePay       true only for canViewPayRates viewers
 * @returns {{ upserts: object[], deletes: object[] }}
 */
export function planRoleAssignmentSave({
  roleGroups, staffId, primaryGroup, primaryFacilityId, loadedRows, includePay,
}) {
  const upserts = [];
  for (const g of roleGroups || []) {
    for (const fid of g.facility_ids || []) {
      const row = {
        staff_id: staffId,
        facility_id: fid,
        staff_role: g.staff_role,
        is_primary: g === primaryGroup && fid === primaryFacilityId,
        status: "active",
      };
      if (includePay) {
        row.pay_rate = g.pay_rate === "" || g.pay_rate == null ? null : Number(g.pay_rate);
        row.pay_rate_type = g.pay_rate_type || null;
        row.pay_frequency = g.pay_frequency || null;
        row.pay_cycle_start_date = g.pay_cycle_start_date || null;
        row.pay_one_time_date = g.pay_one_time_date || null;
      }
      upserts.push(row);
    }
  }
  const keep = new Set(upserts.map(d => roleKey(d.facility_id, d.staff_role)));
  const deletes = (loadedRows || []).filter(r => !keep.has(roleKey(r.facility_id, r.staff_role)));
  return { upserts, deletes };
}
