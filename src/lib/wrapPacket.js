// Canonical wrap-packet configuration — single source of truth for the
// MasterCare wrap packet (Recuperative AND Long-Term).
//
// Imported by:
//   - src/components/billing/WrapPacketSection.jsx
//   - src/components/compliance/WrapPacketSection.jsx
//   - src/components/assessment/WrapPacketChecklist.jsx
//
// IMPORTANT: supabase/functions/submit-wrap-packet/index.ts keeps a SYNCED copy
// of the type list (STANDARD_TYPES) because Deno cannot import from src/. If you
// add or remove a doc here, update that file too.

import { isMCRecup, isMCLongTerm } from "@/lib/payerCanonical";

export const WRAP_PACKET_DOCS = Object.freeze([
  { type: "lic_602",             label: "LIC 602A Physician's Report" },
  { type: "rate_justification",  label: "Rate Justification Letter" },
  { type: "poi_charity_letter",  label: "POI or Charity Letter" },
  { type: "mc_scorecard",        label: "MC Scorecard" },
  { type: "discharge_paperwork", label: "Discharge Paperwork" },
]);

export const WRAP_PACKET_TYPES = WRAP_PACKET_DOCS.map(d => d.type);

// True for MasterCare residents (Recuperative OR Long-Term). Wrap-packet UI
// surfaces should be hidden for everyone else.
export function isMCWrapPacketResident(primaryAlias) {
  return isMCRecup(primaryAlias) || isMCLongTerm(primaryAlias);
}

// Activation-wizard draft keys that feed each required wrap-packet type. The
// wizard stores uploads as draft.<key>_url / _filename / _uploaded_at. A type may
// be satisfied by more than one key (first present wins) — mirrors the
// docMappings in ActivationWizard.handleActivate so the wizard's "Send Wrap
// Packet" button and the activation save agree on what a wrap doc is.
export const WRAP_PACKET_DRAFT_KEYS = Object.freeze({
  lic_602: ["lic602"],
  rate_justification: ["rate_justification"],
  poi_charity_letter: ["proof_income", "updated_poi"],
  mc_scorecard: ["mc_scorecard"],
  discharge_paperwork: ["discharge_paperwork"],
});

const WRAP_PACKET_LABELS = Object.fromEntries(WRAP_PACKET_DOCS.map(d => [d.type, d.label]));

// First draft key for a type that has an uploaded file, or null.
function draftKeyWithFile(draft, type) {
  return (WRAP_PACKET_DRAFT_KEYS[type] || []).find(k => !!draft?.[`${k}_url`]) || null;
}

// True when all 5 required wrap-packet docs are present in the wizard draft.
// This is the wizard-side equivalent of WrapPacketSection's `allUploaded` gate.
export function allWrapDocsPresentInDraft(draft) {
  return WRAP_PACKET_TYPES.every(type => !!draftKeyWithFile(draft, type));
}

// Build the wrap-packet document rows from a wizard draft: the 5 required types
// (most-relevant key per type) plus every additional ("wrap_packet_other")
// supplement. Shape matches persistResidentDocsIdempotent's expectation.
export function wrapDocsFromDraft(draft) {
  const docs = [];
  for (const type of WRAP_PACKET_TYPES) {
    const key = draftKeyWithFile(draft, type);
    if (!key) continue;
    docs.push({
      document_type: type,
      document_name: draft?.[`${key}_filename`] || WRAP_PACKET_LABELS[type] || type,
      file_url: draft[`${key}_url`],
      uploaded_at: draft?.[`${key}_uploaded_at`],
    });
  }
  const extras = Array.isArray(draft?.additional_documents) ? draft.additional_documents : [];
  for (const d of extras) {
    if (!d?.file_url || !d?.document_name?.trim()) continue;
    docs.push({
      document_type: "wrap_packet_other",
      document_name: d.document_name.trim(),
      file_url: d.file_url,
      uploaded_at: d.uploaded_at,
    });
  }
  return docs;
}

// Resolve the default wrap-packet recipient: the MasterCare Long-Term payer
// alias's wrap_packet_submission_email. Accepts the base44 client (call sites
// already have it in scope). Returns "" when none is configured. Shared by the
// resident-detail Submit dialog and the wizard's Send Wrap Packet button.
export async function resolveWrapPacketRecipient(base44) {
  const aliases = await base44.entities.PayerAlias.list();
  const mcLongTermAlias = (aliases || []).find(a =>
    a.canonical?.toLowerCase().includes("long_term") ||
    a.canonical?.toLowerCase().includes("long term") ||
    (a.alias?.toLowerCase().includes("mastercare") && a.alias?.toLowerCase().includes("long"))
  );
  return mcLongTermAlias?.wrap_packet_submission_email || "";
}
