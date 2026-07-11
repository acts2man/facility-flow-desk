// Shared facility-name helpers — the SINGLE source of truth used by BOTH the
// invoice PDF (invoicePdfGenerator.js) and the resident statement
// (statementDisplay.js) so the two always display identical home names. Do not
// reinvent this logic in either place.

// Home DISPLAY name shown to the customer: strip the UI-only "#NN " home-number
// prefix (e.g. "#31 Abundant Peace" → "Abundant Peace"). Never the owning LLC.
export function formatFacilityDisplayName(raw) {
  return (raw || "").replace(/^#\d+\s*/, "").trim();
}

// "Make checks payable to" name: strip the "#NN " prefix AND any trailing roman
// numerals (e.g. "Golden Heritage Senior Care II" → "Golden Heritage Senior
// Care") so a check to the "II" home still clears the bank. Used only as a
// fallback when a facility has no billing_entity.display_name.
export function cleanNameForPayable(raw) {
  return (raw || "")
    .replace(/^#\d+\s*/, "")
    .replace(/\s+[IVXLCDM]+$/i, "")
    .trim();
}
