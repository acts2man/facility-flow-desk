// Single source of truth for the Staff HR job-title vocabulary.
//
// IMPORTANT: this is the HR / job-title dimension only. It does NOT drive
// login permissions. Permission/functional roles live on FunctionalAssignment
// (keyed by user_email) and are resolved in AuthContext. Editing a staff job
// title here must never change what a login can access — see
// STAFF_ROLE_TO_FUNCTIONAL / HR_ONLY_ROLES below for the explicit, opt-in
// bridge used by the Care Home tab.

// The 9 canonical staff_role values, in display order, with labels.
export const STAFF_ROLE_OPTIONS = [
  { value: "placement_agent", label: "Placement Agent" },
  { value: "caregiver", label: "Caregiver" },
  { value: "stationed_administrator", label: "Stationed Administrator" },
  { value: "administrator_overseer", label: "Administrator Overseer (Roaming Admin)" },
  { value: "team_lead", label: "Team Lead" },
  { value: "care_home_director", label: "Care Home Director" },
  { value: "licensee", label: "Licensee" },
  { value: "office_manager", label: "Office Manager" },
  { value: "accountant", label: "Accountant" },
  { value: "resident_services_coordinator", label: "Resident Services Coordinator" },
];

export const STAFF_ROLE_VALUES = STAFF_ROLE_OPTIONS.map(o => o.value);

export const STAFF_ROLE_LABELS = Object.fromEntries(
  STAFF_ROLE_OPTIONS.map(o => [o.value, o.label]),
);

// Badge colors per role (Tailwind classes). Falls back to gray for unknowns.
export const STAFF_ROLE_COLORS = {
  placement_agent: "bg-cyan-100 text-cyan-700",
  caregiver: "bg-blue-100 text-blue-700",
  stationed_administrator: "bg-indigo-100 text-indigo-700",
  administrator_overseer: "bg-violet-100 text-violet-700",
  team_lead: "bg-amber-100 text-amber-700",
  care_home_director: "bg-green-100 text-green-700",
  licensee: "bg-rose-100 text-rose-700",
  office_manager: "bg-purple-100 text-purple-700",
  accountant: "bg-emerald-100 text-emerald-700",
  resident_services_coordinator: "bg-teal-100 text-teal-700",
};

// HR-only titles with NO permission analog. These must never be written into
// FunctionalAssignment.assigned_role (doing so would break login access).
export const HR_ONLY_ROLES = new Set([
  "stationed_administrator",
  "administrator_overseer",
  "team_lead",
  "licensee",
]);

// Suggestion map from HR job title -> functional/permission role key. Used only
// where an HR selection should ALSO (explicitly) set a login permission, e.g.
// the Care Home tab. null = no automatic grant (HR-only title).
export const STAFF_ROLE_TO_FUNCTIONAL = {
  placement_agent: "placement_agent",
  caregiver: "caregiver",
  care_home_director: "home_director",
  office_manager: "office_manager",
  accountant: "accounting_manager",
  resident_services_coordinator: "resident_services_coordinator",
  stationed_administrator: null,
  administrator_overseer: null,
  team_lead: null,
  licensee: null,
};

// Maps every legacy Staff.role value (across all three historical
// vocabularies: live form enum, dead-doc schema, and the CSV importer map) to
// the new 9-value staff_role vocabulary. Used for defensive display of
// pre-backfill records and to seed the form for staff with no assignment rows.
// Confirmed real data is only caregiver + care_home_director (exact mappings).
export const LEGACY_ROLE_MAP = {
  // exact / unchanged
  caregiver: "caregiver",
  placement_agent: "placement_agent",
  stationed_administrator: "stationed_administrator",
  care_home_director: "care_home_director",
  office_manager: "office_manager",
  licensee: "licensee",
  // historical synonyms
  primary_caregiver: "caregiver",
  care_home_staff: "caregiver",
  reliever_volunteer: "caregiver",
  roaming_administrator: "administrator_overseer",
  // legacy generic buckets — best-effort display only (not present in real data)
  admin: "office_manager",
  manager: "team_lead",
  care_home_admin: "team_lead",
};

// Normalize any stored role string to a canonical staff_role for display.
// Unknown / unmapped values (e.g. "other") return null so callers can fall
// back to showing the raw value.
export function normalizeStaffRole(role) {
  if (!role) return null;
  if (STAFF_ROLE_LABELS[role]) return role;
  return LEGACY_ROLE_MAP[role] || null;
}

// Label for any stored role string, mapping legacy values where possible and
// otherwise prettifying the raw value.
export function staffRoleLabel(role) {
  const canonical = normalizeStaffRole(role);
  if (canonical) return STAFF_ROLE_LABELS[canonical];
  return (role || "—").replace(/_/g, " ");
}
