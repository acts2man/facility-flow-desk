// Resident CLINICAL code status (advance directive) — single source of truth
// for the `resident.code_status` value ↔ display-label mapping.
//
// The column is CHECK-constrained to:
//   NULL | 'full_code' | 'dnr' | 'polst_on_file' | 'unknown'
// so any writer must send one of those values (or null) — never a label.
//
// NOTE: this is the medical code status. It is UNRELATED to the
// `do_not_readmit` admission flag that lives on the same table (see
// src/lib/doNotReadmit.js) — the two are deliberately kept apart.

export const CODE_STATUS_OPTIONS = [
  { value: "full_code", label: "Full Code" },
  { value: "dnr", label: "DNR" },
  { value: "polst_on_file", label: "POLST on File" },
  { value: "unknown", label: "Unknown" },
];

/** Sentinel used by shadcn/Radix selects — Radix rejects an empty-string item value. */
export const CODE_STATUS_NONE = "__none__";

/**
 * Display label for a stored code_status value.
 * Returns null when nothing is on file so callers can render their own
 * "Not on file" / "Not documented" treatment.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function codeStatusLabel(value) {
  if (!value) return null;
  const match = CODE_STATUS_OPTIONS.find((o) => o.value === value);
  // Unknown-but-present values render raw rather than disappearing — an
  // unexpected value on a safety document must stay visible.
  return match ? match.label : String(value);
}
