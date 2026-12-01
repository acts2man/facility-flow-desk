// Resident contact types (resident_contact.type is free text in Postgres; this
// list is the only place the allowed values live).

export const MASTERCARE_NAVIGATOR_TYPE = "mastercare_navigator";
export const CASEWORKER_TYPE = "caseworker";

export const CONTACT_TYPE_OPTIONS = [
  { value: "family", label: "Family" },
  { value: CASEWORKER_TYPE, label: "Caseworker" },
  { value: "attorney", label: "Attorney" },
  { value: MASTERCARE_NAVIGATOR_TYPE, label: "MasterCare Navigator" },
  { value: "other", label: "Other" },
];

export function contactTypeLabel(type) {
  return CONTACT_TYPE_OPTIONS.find((o) => o.value === type)?.label || type || "";
}

// The navigator shown on the resident header: the most recently added
// MasterCare Navigator contact, or null when there is none.
export function latestNavigatorContact(contacts) {
  if (!Array.isArray(contacts)) return null;
  return contacts
    .filter((c) => c && c.type === MASTERCARE_NAVIGATOR_TYPE)
    .reduce((best, c) => (!best || String(c.created_at || "") > String(best.created_at || "") ? c : best), null);
}

// The case worker shown on the resident header: the most recently added
// caseworker contact, or null when there is none.
export function latestCaseworkerContact(contacts) {
  if (!Array.isArray(contacts)) return null;
  return contacts
    .filter((c) => c && c.type === CASEWORKER_TYPE)
    .reduce((best, c) => (!best || String(c.created_at || "") > String(best.created_at || "") ? c : best), null);
}
