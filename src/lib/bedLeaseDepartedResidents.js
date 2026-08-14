// Bed-lease payouts — residents who have LEFT a home but are still owed for.
//
// A resident who moved out (discharged, deceased, transferred elsewhere) can
// still carry unpaid `bed_lease_payout_obligation` rows for the months they
// actually occupied the bed. The home's Residents list and the Record Payout
// dropdown are both keyed off *current* placement, so without this module those
// obligations — real money we owe the home — vanish from the UI while the
// obligation rows quietly sit there unpaid.
//
// Pure derivation: no queries, no writes.

// Resident statuses that mean "no longer a current resident at this home".
// Mirrors the exclusion list the home detail page applies to its Residents list.
export const DEPARTED_RESIDENT_STATUSES = [
  "discharged",
  "deceased",
  "voluntary_left",
  "evicted",
  "archived",
];

const DEPARTED_LABELS = {
  discharged: "Discharged",
  deceased: "Deceased",
  voluntary_left: "Moved Out",
  evicted: "Evicted",
  archived: "Archived",
};

export function isDepartedStatus(status) {
  return DEPARTED_RESIDENT_STATUSES.includes(status);
}

/**
 * Short tag for a resident who is no longer on the home's active list.
 * A departed status names itself; anyone else is simply not placed here any
 * more (e.g. still `active`, but transferred to another home).
 */
export function departedLabel(status) {
  return DEPARTED_LABELS[status] || "Not placed here";
}

/**
 * Group unpaid obligations by resident.
 *
 * @param {Array} obligations bed_lease_payout_obligation rows (already facility-scoped)
 * @param {(o:Object)=>(number|null)} monthIndexOf collapses service_month to a sortable index
 * @returns {Map<string, Array>} resident_id → unpaid obligations, oldest month first
 */
export function unpaidObligationsByResident(obligations, monthIndexOf) {
  const byResident = new Map();
  for (const o of obligations || []) {
    if (!o?.resident_id || o.status === "paid") continue;
    const list = byResident.get(o.resident_id);
    if (list) list.push(o);
    else byResident.set(o.resident_id, [o]);
  }
  for (const list of byResident.values()) {
    list.sort((a, b) => (monthIndexOf(a) ?? Infinity) - (monthIndexOf(b) ?? Infinity));
  }
  return byResident;
}

/**
 * Residents with unpaid obligations at this home who are NOT on its active
 * resident list — the rows that would otherwise be filtered into oblivion.
 *
 * @param {Object} args
 * @param {Array}  args.obligations       facility-scoped obligation rows
 * @param {Array}  args.currentResidentIds ids already shown in the active list
 * @param {Map|Object} args.residentsById  id → resident row (may be partial/missing)
 * @param {(o:Object)=>(number|null)} args.monthIndexOf
 * @param {(id:string)=>string} args.nameFor fallback name resolver
 * @returns {Array} one row per departed resident, sorted by name
 */
export function departedResidentsStillOwed({
  obligations,
  currentResidentIds = [],
  residentsById,
  monthIndexOf,
  nameFor,
}) {
  const current = new Set(currentResidentIds);
  const lookup = residentsById instanceof Map
    ? (id) => residentsById.get(id)
    : (id) => (residentsById || {})[id];

  const rows = [];
  for (const [residentId, obs] of unpaidObligationsByResident(obligations, monthIndexOf)) {
    if (current.has(residentId)) continue;

    const resident = lookup(residentId) || null;
    const fullName = resident
      ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim()
      : "";

    const months = obs.map(o => ({
      id: o.id,
      monthIdx: monthIndexOf(o),
      amount: Number(o.amount_owed) || 0,
      status: o.status,
    }));

    rows.push({
      id: residentId,
      name: fullName || (nameFor ? nameFor(residentId) : `Resident ${String(residentId).slice(0, 8)}`),
      status: resident?.status || null,
      label: departedLabel(resident?.status),
      months,
      total: months.reduce((s, m) => s + m.amount, 0),
    });
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
