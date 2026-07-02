/**
 * Intercompany-transfer REASON preset/compose helpers — PURE, no imports.
 *
 * The stored value is a single free-text `reason` column (unchanged by this
 * feature — no migration). The dialog presents a preset dropdown + an optional
 * details line and normalizes the selection into that text column:
 *
 *   - preset chosen, details empty   → reason = "<preset>"
 *   - preset chosen, details filled  → reason = "<preset> — <details>"
 *   - "Other" chosen                 → reason = "<details>" (details required)
 *
 * Parsing is the exact inverse so an existing reason string prefills the UI and
 * a no-touch open+save is LOSSLESS: composeReason(parseReason(r)) === r.
 *
 * Kept dependency-free (no base44 / no React) so the dialog and the unit tests
 * share identical logic and the tests run in the node/vitest environment.
 */

// The "Other" mode is a select value, NOT a preset that is ever written to the
// reason column. Only the two entries below have "preset text".
export const OTHER_REASON = "Other";

// Preset texts, in display order. These strings are written verbatim.
export const TRANSFER_REASON_PRESETS = [
  "Paid into wrong bank account",
  "Payer sent payment to wrong LLC",
];

// The create-mode default preset.
export const DEFAULT_TRANSFER_REASON_PRESET = "Paid into wrong bank account";

// Full option list for the dropdown (presets + the Other mode).
export const TRANSFER_REASON_OPTIONS = [...TRANSFER_REASON_PRESETS, OTHER_REASON];

// Em-dash separator between a preset and its details. Spaces are part of it.
export const REASON_SEPARATOR = " — ";

/**
 * Compose the stored reason text from a { preset, details } selection.
 * Does NOT trim — trimming is left to the caller / validation so that a
 * round-trip from parseReason() is byte-for-byte lossless.
 */
export function composeReason({ preset, details } = {}) {
  const d = details == null ? "" : String(details);
  // Other: the details text stands alone (emptiness is a validation concern).
  if (preset === OTHER_REASON) return d;
  // A non-Other preset with no details is just the preset text.
  if (d === "") return preset || "";
  return `${preset}${REASON_SEPARATOR}${d}`;
}

/**
 * Parse a stored reason string back into a { preset, details } selection.
 *   - exactly a preset            → { preset, details: "" }
 *   - "<preset> — <rest>"         → { preset, details: rest }
 *   - anything else (legacy text) → { preset: "Other", details: <full text> }
 */
export function parseReason(reason) {
  const raw = reason == null ? "" : String(reason);
  for (const preset of TRANSFER_REASON_PRESETS) {
    if (raw === preset) return { preset, details: "" };
    const withSep = preset + REASON_SEPARATOR;
    if (raw.startsWith(withSep)) {
      return { preset, details: raw.slice(withSep.length) };
    }
  }
  return { preset: OTHER_REASON, details: raw };
}

/**
 * True when the { preset, details } selection is submittable.
 * "Other" requires non-blank details; a preset is always valid on its own.
 */
export function isReasonValid({ preset, details } = {}) {
  if (preset === OTHER_REASON) {
    return (details == null ? "" : String(details)).trim() !== "";
  }
  return !!preset;
}
