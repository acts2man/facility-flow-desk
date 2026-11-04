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
//
// DEFAULT RATE + HOME OVERRIDES (2026-11-04). The person's default rate lives on
// the staff row and applies at every home. A role row's pay_rate is an
// OPTIONAL "different rate at this home"; NULL means "uses the default". The
// form passes each group's overrides as `home_rates` ({ [facility_id]:
// { pay_rate, pay_rate_type } }). An override equal to the default is saved as
// NULL so a later change to the default reaches that home too. Rate lookup for
// paying is public.payout_rate_at_home(), not this file.

export const ROLE_PAY_FIELDS = [
  "pay_rate",
  "pay_rate_type",
  "pay_frequency",
  "pay_cycle_start_date",
  "pay_one_time_date",
];

const roleKey = (facility_id, staff_role) => `${facility_id}::${staff_role}`;

/**
 * The pay a home row stores: its override, or NULL ("uses the default").
 * `otherRateAtHome`: another role row at the same home carries a rate. Then a
 * rate equal to the default is KEPT, because payout_rate_at_home takes the
 * highest rate across every active row at a home: nulling this one would let
 * the other (possibly lower) rate win.
 */
export function homeOverrideFor(group, facilityId, defaultPay, otherRateAtHome = false) {
  const o = group?.home_rates?.[facilityId];
  const rate = o?.pay_rate === "" || o?.pay_rate == null ? null : Number(o.pay_rate);
  if (rate == null || Number.isNaN(rate)) return { pay_rate: null, pay_rate_type: null };
  const type = o?.pay_rate_type || defaultPay?.pay_rate_type || null;
  const defRate = defaultPay?.pay_rate === "" || defaultPay?.pay_rate == null ? null : Number(defaultPay.pay_rate);
  if (!otherRateAtHome && defRate != null && rate === defRate && (type || null) === (defaultPay?.pay_rate_type || null)) {
    return { pay_rate: null, pay_rate_type: null }; // same as the default -> uses default
  }
  return { pay_rate: rate, pay_rate_type: type };
}

/**
 * @param {object} p
 * @param {Array}  p.roleGroups        form groups ({ staff_role, facility_ids, pay_* })
 * @param {string} p.staffId
 * @param {object|null} p.primaryGroup the group chosen as primary
 * @param {string|null} p.primaryFacilityId
 * @param {Array}  p.loadedRows        role rows fetched when the form opened
 * @param {boolean} p.includePay       true only for canViewPayRates viewers
 * @param {object} [p.defaultPay]      the person's default { pay_rate, pay_rate_type }
 * @returns {{ upserts: object[], deletes: object[] }}
 */
export function planRoleAssignmentSave({
  roleGroups, staffId, primaryGroup, primaryFacilityId, loadedRows, includePay, defaultPay,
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
      if (includePay && g.home_rates) {
        const otherRateAtHome = (roleGroups || []).some((o) => o !== g
          && (o.facility_ids || []).includes(fid)
          && (o.home_rates
            ? o.home_rates[fid]?.pay_rate !== "" && o.home_rates[fid]?.pay_rate != null
            : o.pay_rate !== "" && o.pay_rate != null));
        Object.assign(row, homeOverrideFor(g, fid, defaultPay, otherRateAtHome));
        row.pay_frequency = g.pay_frequency || null;
        row.pay_cycle_start_date = g.pay_cycle_start_date || null;
        row.pay_one_time_date = g.pay_one_time_date || null;
      } else if (includePay) {
        // Legacy shape (one rate for the whole role group); kept for callers
        // that do not send home_rates.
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
