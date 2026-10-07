// Single source of truth for "is this document type sensitive enough to
// require a PIN to view?" — gated by the app's one PIN (pinPolicy.js)
// via verifySSNPin, logged to SSNAccessLog. To future-proof a new
// sensitive doc type, add its key here; both the Documents tab and the
// Compliance tab read from this set.
//
// Keep in sync with the document_type enum on the ResidentDocument schema
// (entities/ResidentDocument.json at repo root — live path per CLAUDE.md
// §0; base44/entities/ResidentDocument.jsonc is dead docs).
export const SENSITIVE_DOC_TYPES = new Set([
  "cheema_packet",
  "social_security_card",
]);

export function isSensitiveDocType(type) {
  return SENSITIVE_DOC_TYPES.has(type);
}
