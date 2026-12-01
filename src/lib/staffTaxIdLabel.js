// The label a screen prints for a staff member's tax ID.
//
// staff_directory blanks `tax_id_type` for seats that are not on the tax-ID list (migration *_staff_directory_field_visibility.sql: executives,
// finance, resident services coordinator). For those seats the type is null, and printing "SSN" would assert something the seat was never
// told; for an EIN holder it would be wrong. So an unknown type prints the neutral "Tax ID".
//   ein                      -> "EIN"
//   ssn / itin (any known)   -> "SSN"   (unchanged from before: only "ein" was ever special-cased)
//   null / blank / unknown   -> "Tax ID"
const KNOWN_PERSON_TYPES = new Set(["ssn", "itin"]);

export function staffTaxIdLabel(taxIdType) {
  const t = typeof taxIdType === "string" ? taxIdType.trim().toLowerCase() : "";
  if (t === "ein") return "EIN";
  if (KNOWN_PERSON_TYPES.has(t)) return "SSN";
  return "Tax ID";
}
