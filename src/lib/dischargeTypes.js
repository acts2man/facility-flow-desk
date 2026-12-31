import { laDateOf } from "@/lib/dateLA";
// ── DISCHARGE TYPE — where the resident went ────────────────────────────────
// A SEPARATE vocabulary from resident.status. discharge_resident() sets the
// status itself: 'deceased' when the type is 'deceased', otherwise
// 'discharged'. The type records the destination/reason, which status alone
// cannot express.
//
// discharge_resident() itself does not check the type. The list of reasons a
// person may pick (DISCHARGE_REASONS below) is checked by
// discharge_resident_with_rules(); keep that list and the migration in sync.
export const DISCHARGE_TYPES = [
  { value: "transferred",          label: "Transferred (another facility)" },
  { value: "hospital",             label: "Hospital" },
  { value: "higher_level_of_care", label: "Higher Level of Care" },
  { value: "family",               label: "Returned to Family" },
  { value: "deceased",             label: "Deceased" },
  { value: "other",                label: "Other" },
];

export const DISCHARGE_TYPE_VALUES = DISCHARGE_TYPES.map(t => t.value);

export function isValidDischargeType(value) {
  return DISCHARGE_TYPE_VALUES.includes(value);
}

// Resident lifecycle statuses that mean "no longer actively placed". Broader
// than what discharge_resident produces ('discharged' | 'deceased') because
// historical rows carry 'voluntary_left' / 'evicted' from the pre-RPC era.
export const DISCHARGE_STATUSES = ["discharged", "deceased", "voluntary_left", "evicted"];

export function isDischargeStatus(status) {
  return DISCHARGE_STATUSES.includes(status);
}

// The status discharge_resident will land on for a given type — used to tell
// the user what will happen BEFORE they confirm.
export function statusForDischargeType(type) {
  return type === "deceased" ? "deceased" : "discharged";
}

// ── THE DISCHARGE POP-UP: one set of rules for every seat ───────────────────
// Owner decision 2026-12-31: the office and the Administrator Overseer use ONE Discharge pop-up
// (src/components/residents/DischargeDialog.jsx) that goes through ONE database door,
// public.discharge_resident_with_rules() (migration 20270103181700). That function repeats every rule below and is
// the real gate; these are the screen's copy so Confirm can say what is missing before anything is sent.
//
// Everyone: pick a reason, write a note, a self-discharge needs this stay's signed move-out form (resident document
// type move_out_form) first, the date cannot be in the future or before the placement started. "Left without signing"
// is saved as self_discharge with a longer note and no form, and sends no notice to the office.
// Overseer only: the date may be at most 31 days back, and only for residents in her own homes.
export const DISCHARGE_REASONS = Object.freeze([
  { value: "hospital", label: "Hospital" },
  { value: "higher_level_of_care", label: "Higher level of care (SNF, memory care)" },
  { value: "transferred", label: "Moved to another facility" },
  { value: "family", label: "Moved home with family" },
  { value: "self_discharge", label: "Self-discharge (signed move-out form)" },
  { value: "left_without_signing", label: "Self-discharge, left without signing" },
  { value: "deceased", label: "Passed away" },
  { value: "other", label: "Other" },
]);
export const DISCHARGE_REASON_VALUES = DISCHARGE_REASONS.map((r) => r.value);
export const MOVE_OUT_FORM_DOC_TYPE = "move_out_form";
export const DISCHARGE_MIN_NOTE = 5;
export const LEFT_WITHOUT_SIGNING_MIN_NOTE = 20;
export const OVERSEER_DISCHARGE_MAX_DAYS_BACK = 31;

/** Move-out forms on file for THIS stay (added on or after the placement start), newest first. */
export function moveOutFormsForStay(docs, placementStart) {
  return (docs || [])
    .filter((d) => d?.document_type === MOVE_OUT_FORM_DOC_TYPE && d?.file_url)
    .filter((d) => {
      // Pacific date, the same as the database check (a UTC slice rolls to "tomorrow" after ~4 pm PT).
      const raw = d.created_at || d.uploaded_at;
      const when = raw ? laDateOf(raw) : null;
      return !placementStart || (when && when >= placementStart);
    })
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

/** Plain-date arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function shiftIsoDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The earliest date the pop-up offers: the placement start, and for an overseer also no more than 31 days back. */
export function dischargeMinDate(today, placementStart, { isOverseer = false } = {}) {
  const back = isOverseer ? shiftIsoDate(today, -OVERSEER_DISCHARGE_MAX_DAYS_BACK) : null;
  if (back && placementStart) return placementStart > back ? placementStart : back;
  return back || placementStart || undefined;
}

/** Why Confirm is disabled, or null. Same rules as discharge_resident_with_rules(). */
export function dischargeBlocker({ date, type, reason, formDocId, formFile }, today, placementStart,
  { isOverseer = false, validTypes = DISCHARGE_REASON_VALUES } = {}) {
  if (!date) return "Pick the discharge date.";
  if (date > today) return "The discharge date cannot be in the future.";
  if (isOverseer && date < shiftIsoDate(today, -OVERSEER_DISCHARGE_MAX_DAYS_BACK))
    return "More than 31 days ago. Ask the office to enter it.";
  if (placementStart && date < placementStart) return "The date is before this placement started.";
  if (!type || !validTypes.includes(type)) return "Pick a discharge reason.";
  if (type === "self_discharge" && !formDocId && !formFile) return "Upload the signed move-out form first.";
  const note = String(reason ?? "").trim();
  if (type === "left_without_signing" && note.length < LEFT_WITHOUT_SIGNING_MIN_NOTE)
    return "Write what happened when they left without signing (at least 20 characters).";
  if (note.length < DISCHARGE_MIN_NOTE) return "Write a short note.";
  return null;
}
