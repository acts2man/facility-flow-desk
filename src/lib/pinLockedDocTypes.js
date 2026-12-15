// Document types whose file lives in the PRIVATE resident-sensitive-documents
// bucket and opens only through the sensitive-doc-access edge function after a
// server-side PIN check. Their resident_document row never carries a file_url.
//
// The PIN is the app's one PIN (src/lib/pinPolicy.js). sensitiveDocTypes.js
// (cheema_packet, social_security_card) uses the same PIN; those files stay in
// resident-documents, locked in storage (migration 20261216003000), and open
// through the same edge function (view only).
//
// Keep in sync with:
//   - supabase/functions/sensitive-doc-access/index.ts (PIN_LOCKED_TYPES)
//   - the guard trigger in supabase/migrations/20261007021930_pin_locked_sensitive_documents.sql
//
// Who may unlock is decided on the server only (_can_access_sensitive_docs()).
export const PIN_LOCKED_DOC_TYPES = new Set(["ach_cc_form"]);

export function isPinLockedDocType(type) {
  return PIN_LOCKED_DOC_TYPES.has(type);
}
