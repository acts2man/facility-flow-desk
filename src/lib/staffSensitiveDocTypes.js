// The PIN-locked tabs on the staff profile's Documents card. Files live in
// the PRIVATE staff-sensitive-documents bucket and open only through the
// sensitive-doc-access edge function after a server-side PIN check.
//
// Rule (owner, 2026-11-11): the first file saved on a tab needs no PIN; once a
// file exists on that tab, opening, adding another or deleting needs the app's
// one PIN (src/lib/pinPolicy.js). File names are never shown.
//
// Keep doc types in sync with:
//   - supabase/functions/sensitive-doc-access/index.ts (STAFF_DOC_TYPES)
//   - the doc_type CHECK, newest in supabase/migrations/20261217030000_team_lead_home_director_ach_forms.sql
//
// Who may unlock is decided on the server only (_can_access_sensitive_docs()).
export const STAFF_SENSITIVE_DOC_TYPES = ["w9", "ach", "social_security_card", "passport", "photo_id"];

// Tab label shown on the profile -> stored doc_type.
export const STAFF_LOCKED_TABS = {
  "W-9": "w9",
  "ACH Info": "ach",
  "Social Security Card": "social_security_card",
  "Passport": "passport",
  "Photo ID": "photo_id",
};

export function staffLockedDocType(tabLabel) {
  return STAFF_LOCKED_TABS[tabLabel] || null;
}
