// Canonical wrap-packet configuration — single source of truth for the
// MasterCare wrap packet (Recuperative AND Long-Term).
//
// Imported by:
//   - src/components/billing/WrapPacketSection.jsx
//   - src/components/compliance/WrapPacketSection.jsx
//   - src/components/assessment/WrapPacketChecklist.jsx
//
// IMPORTANT: base44/functions/submitWrapPacket/entry.ts keeps a SYNCED copy of
// the type list (STANDARD_TYPES) because Deno cannot import from src/. If you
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
