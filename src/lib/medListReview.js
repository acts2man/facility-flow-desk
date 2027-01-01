// Medication list upload + review: pure rules for the MAR tab card (no network, no React).
//
// A person uploads a photo or PDF of an updated medication list; the edge function read-med-list reads it and proposes ADD / CHANGE /
// STOP lines against the resident's MAR; a person approves or rejects each line. The AI never changes the MAR.
// Database twin of the role list: public.med_list_can_review() = medication_access_level() = 'edit' (migration 20261224041700).

import { compareMeds, describeDifferences } from "@/lib/medMatch";

export const MED_LIST_BUCKET = "medication-lists";
export const MED_LIST_MAX_BYTES = Math.floor(4.5 * 1024 * 1024);

/** PRIMARY functional roles that may upload, approve and reject (SQL: medication_access_level() = 'edit'; additional roles count there). */
export const MED_LIST_REVIEW_ROLES = [
  "executive_director", "app_manager", "home_director", "compliance_manager", "resident_services_coordinator", "office_manager",
];

/** The screen decides what to show; the database decides what is allowed. A platform admin with no functional role counts as App Manager. */
export function canReviewMedList(functionalRole, platformRole) {
  if (MED_LIST_REVIEW_ROLES.includes(functionalRole)) return true;
  return !functionalRole && platformRole === "admin";
}

export const ACTION_LABEL = {
  add: "Add to MAR",
  change: "Change on MAR",
  discontinue: "Stop on MAR",
  keep: "No change",
  unclear: "Needs a person",
};

export const SCOPES = [
  { value: "complete", label: "This is the whole current list", hint: "Medications on the MAR that are not on the list will be proposed to stop." },
  { value: "changes_only", label: "This only shows changes", hint: "Nothing is proposed to stop; only additions and changes." },
];

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

/** Stored path the database accepts: <resident id>/<uuid>.<ext>. Returns null for a file type that cannot be read. */
export function listPath(residentId, uuid, mime) {
  const ext = EXT[mime];
  return ext ? `${residentId}/${uuid}.${ext}` : null;
}

export function fileProblem(file) {
  if (!file) return "Choose a file first.";
  if (!EXT[file.type]) return "Upload a photo (JPG, PNG, WEBP) or a PDF.";
  if (file.type === "application/pdf" && file.size > MED_LIST_MAX_BYTES) return "This PDF is too big. Save it smaller or upload photos of the pages.";
  return null;
}

/** Plain sentence for a failed read (edge function reason) so nobody sees a code. */
export function readFailureText(reason) {
  switch (reason) {
    case "not_a_medication_list": return "That does not look like a medication list. Upload a clearer photo or the right file.";
    case "unreadable_answer": return "The list could not be read. Try a clearer photo.";
    case "list_too_long": return "That list is too long to read at once. Upload one page at a time.";
    case "rate_limited": return "Too many lists were read just now. Try again in a little while.";
    case "file_too_large": return "That file is too big. Upload a smaller one.";
    case "not_configured": return "AI reading is not set up yet. Tell the CRM team.";
    case "switched_off": return "Medication list reading is not turned on yet.";
    case "not_allowed": return "Only people who can edit the MAR can upload a medication list.";
    default: return "The list could not be read. Try again, or change the MAR by hand.";
  }
}

export function lineCounts(lines) {
  const c = { pending: 0, applied: 0, rejected: 0, no_change: 0 };
  for (const l of lines || []) if (c[l.decision] !== undefined) c[l.decision] += 1;
  return c;
}

const ORDER = { change: 0, add: 1, discontinue: 2, unclear: 3, keep: 4 };
/** Lines in the order a reviewer wants them: changes, adds, stops, needs-a-person, no change. */
export function sortLines(lines) {
  return [...(lines || [])].sort((a, b) => (ORDER[a.action] - ORDER[b.action]) || (a.line_no - b.line_no));
}

/** [{label, was, now}] for the fields a CHANGE touches (only those that differ). */
export function changedFields(line) {
  const out = [];
  const pairs = [
    ["Dose", line.current_dosage, line.proposed_dosage],
    ["How often / times", line.current_frequency, line.proposed_frequency],
    ["Route", line.current_route, line.proposed_route],
  ];
  for (const [label, was, now] of pairs) if (now) out.push({ label, was: was || "(blank)", now });
  if (line.proposed_prescriber) out.push({ label: "Prescriber", was: "(unchanged)", now: line.proposed_prescriber });
  return out;
}

/**
 * The code's own check of a line that names a MAR medication (keep, change, discontinue):
 * does the list's version differ from the MAR in drug, dose or frequency? Returns a plain
 * sentence, or "" when there is nothing to flag. The AI never decides this.
 */
export function lineCheck(line) {
  if (!line || !line.current_name || !(line.action === "keep" || line.action === "change")) return "";
  const r = compareMeds(
    { name: line.current_name, dosage: line.current_dosage, frequency: line.current_frequency, route: line.current_route },
    { name: line.proposed_name || line.current_name, dosage: line.proposed_dosage || line.current_dosage, frequency: line.proposed_frequency || line.current_frequency, route: line.proposed_route || line.current_route },
  );
  return r.differences.length ? describeDifferences({ differences: r.differences, cannotTell: [] }) : "";
}

export function canApplyLine(line) {
  return line?.decision === "pending" && (line.action === "add" || line.action === "change" || line.action === "discontinue");
}

/** Does this resident have a list waiting for a decision? (drives the badge on the card) */
export function pendingTotal(imports) {
  return (imports || []).filter((i) => i.status === "ready").reduce((n, i) => n + (i.pending ?? 0), 0);
}
