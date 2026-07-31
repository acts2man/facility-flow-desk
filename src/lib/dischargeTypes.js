// ── DISCHARGE TYPE — where the resident went ────────────────────────────────
// A SEPARATE vocabulary from resident.status. discharge_resident() sets the
// status itself: 'deceased' when the type is 'deceased', otherwise
// 'discharged'. The type records the destination/reason, which status alone
// cannot express.
//
// This list is the client mirror of the c_types check inside
// public.discharge_resident — the RPC RAISES on anything outside it, so adding a
// value here without adding it to the migration produces a hard failure at
// discharge time. Keep the two in sync.
export const DISCHARGE_TYPES = [
  { value: "transferred",          label: "Transferred (another facility)" },
  { value: "hospital",             label: "Hospital" },
  { value: "higher_level_of_care", label: "Higher Level of Care" },
  { value: "family",               label: "Returned to Family" },
  { value: "deceased",             label: "Deceased" },
  { value: "other",                label: "Other" },
];

export const DISCHARGE_TYPE_VALUES = DISCHARGE_TYPES.map(t => t.value);

export function isValidDischargeType(value) {
  return DISCHARGE_TYPE_VALUES.includes(value);
}

// Resident lifecycle statuses that mean "no longer actively placed". Broader
// than what discharge_resident produces ('discharged' | 'deceased') because
// historical rows carry 'voluntary_left' / 'evicted' from the pre-RPC era.
export const DISCHARGE_STATUSES = ["discharged", "deceased", "voluntary_left", "evicted"];

export function isDischargeStatus(status) {
  return DISCHARGE_STATUSES.includes(status);
}

// The status discharge_resident will land on for a given type — used to tell
// the user what will happen BEFORE they confirm.
export function statusForDischargeType(type) {
  return type === "deceased" ? "deceased" : "discharged";
}
