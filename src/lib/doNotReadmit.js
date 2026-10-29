// ── Do-Not-Readmit (DNR-Admit) helpers ───────────────────────────────────────
//
// A resident-level administrative/operational flag meaning "this person must
// NOT be re-admitted to any facility." This is DISTINCT from the medical DNR
// (Do Not Resuscitate), which lives on assessments as `dnr_status`. To avoid
// any confusion the user-facing wording here is deliberately "No Readmit" /
// "Do Not Readmit", never a bare "DNR".
//
// The backing columns (do_not_readmit, do_not_readmit_reason,
// do_not_readmit_set_at, do_not_readmit_set_by) are added by a manual migration
// Troy runs in the Supabase SQL editor. EVERY read below is defensive: if the
// migration has not been run yet the fields are simply `undefined`, which reads
// as "not flagged" and never throws — so pages render fine pre-migration.

import { canManageSensitiveResidentData } from "@/lib/permissions";

/** True only when the resident is explicitly flagged do-not-readmit. */
export function isDoNotReadmit(resident) {
  return !!(resident && resident.do_not_readmit === true);
}

/**
 * Permission predicate for toggling the Do-Not-Readmit flag. Intentionally the
 * same tier that may edit sensitive resident data / resident status
 * (management + admin roles — caregivers and placement agents are excluded).
 *
 * @param {string|null|undefined} functionalRole
 * @param {string|null|undefined} platformRole  "admin" | "user"
 */
export function canManageDoNotReadmit(functionalRole, platformRole) {
  return canManageSensitiveResidentData(functionalRole, platformRole);
}

/**
 * Best-effort humanization of the set-at timestamp for display. Returns null
 * when absent so callers can omit the fragment entirely.
 */
export function formatDoNotReadmitSetAt(setAt) {
  if (!setAt) return null;
  try {
    const normalized = String(setAt).endsWith("Z") || String(setAt).includes("+")
      ? setAt
      : `${setAt}Z`;
    const d = new Date(normalized);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleDateString("en-US", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return null;
  }
}

/**
 * Primary functional roles that may REMOVE a Do-Not-Readmit flag. Client twin
 * of public.can_remove_do_not_readmit() (the real gate: the database refuses a
 * removal from anyone else, and refuses a removal by direct write from
 * everyone — it only goes through clear_resident_do_not_readmit, which writes
 * an Administrative note). doNotReadmit.test.js checks the two lists match.
 */
export const DO_NOT_READMIT_REMOVE_ROLES = ["executive_director", "app_manager"];

/** @param {string|null|undefined} functionalRole  the PRIMARY functional role */
export function canRemoveDoNotReadmit(functionalRole) {
  return DO_NOT_READMIT_REMOVE_ROLES.includes(functionalRole);
}
