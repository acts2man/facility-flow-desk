// Document types whose file lives in the PRIVATE resident-sensitive-documents
// bucket and opens only through the sensitive-doc-access edge function after a
// server-side PIN check. Their resident_document row never carries a file_url.
//
// This is a DIFFERENT gate from sensitiveDocTypes.js (cheema_packet,
// social_security_card), which reuses the SSN PIN on a public URL.
//
// Keep in sync with:
//   - supabase/functions/sensitive-doc-access/index.ts (PIN_LOCKED_TYPES)
//   - the guard trigger in supabase/migrations/20261007013041_pin_locked_sensitive_documents.sql
//
// Who may unlock is decided on the server only (_can_access_sensitive_docs()).
export const PIN_LOCKED_DOC_TYPES = new Set(["ach_cc_form"]);

export const PIN_LENGTH = 6;

export function isPinLockedDocType(type) {
  return PIN_LOCKED_DOC_TYPES.has(type);
}
