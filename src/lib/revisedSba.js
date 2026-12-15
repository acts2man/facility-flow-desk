// "Revised SBA needed after transfer" — the shared rules behind the alert's
// Resolve flow.
//
// WHY THIS EXISTS
// The alert (alert_type 'revised_sba_needed') is raised every morning by the
// Postgres function sync_revised_sba_alerts(). A revised SBA carries the SAME
// authorization date as the original — only the facility changes — so a DATE
// can never prove a revised SBA exists. The only proof is the signed document.
// The function therefore keys off `resident.sba_revised_for_move_in`, the
// move_in_date the on-file revised SBA covers:
//
//   RAISE   when COALESCE(sba_revised_for_move_in,'1900-01-01') < MAX(move_in_date)
//   RESOLVE when sba_revised_for_move_in >= MAX(move_in_date)
//           (or the transfer was waived: sba_transfer_waived_at::date >= it)
//
// Stamping `system_alert.resolved_at` alone does NOT clear it — the resident
// record still lacks the document link, so the same alert is re-raised the next
// morning. Every resolve surface must write the RESIDENT first.
//
// The helpers below are pure so the rules can be pinned by unit tests rather
// than clicked through the UI.

import { format, parseISO } from "date-fns";

export const REVISED_SBA_ALERT_TYPE = "revised_sba_needed";

/**
 * alert_type raised by a database trigger when a resident's placement_type
 * changes from bed_lease to anything else. Unlike 'revised_sba_needed' nothing
 * re-derives it nightly, so resolving it needs no resident-record write; the
 * resolve flow must NOT touch sba_revised_for_move_in or sba_transfer_waived_*
 * because those silence the separate transfer alert.
 */
export const SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE = "sba_required_bed_lease_exit";

/** True for both alert types whose Resolve goes through the SBA dialog. */
export function isSbaResolveAlertType(alertType) {
  return alertType === REVISED_SBA_ALERT_TYPE || alertType === SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE;
}

/** Resident-record fields the dialog may write for an uploaded SBA. */
export function sbaLinkPatch({ alertType, lastMoveIn, documentId, userEmail, now }) {
  const patch = {
    sba_revised_document_id: documentId,
    sba_revised_at: now,
    sba_revised_by: userEmail || null,
  };
  if (alertType !== SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE && lastMoveIn) {
    patch.sba_revised_for_move_in = lastMoveIn;
  }
  return patch;
}

/** `system_alert.resolved_notes` for a documented waiver of a bed-lease-exit SBA. */
export function bedLeaseExitWaiverNotes(note) {
  return `No new SBA needed after leaving bed lease — ${(note || "").trim()}`;
}

/** ResidentDocument.document_type that holds an SBA. */
export const SBA_DOCUMENT_TYPE = "sba";

/**
 * The most recent move-in date across a resident's move_history rows.
 *
 * Mirrors the `ORDER BY mh.move_in_date DESC LIMIT 1` the alert function uses.
 * `move_history.move_in_date` is a Postgres `date`, so it arrives as a plain
 * 'YYYY-MM-DD' string and sorts correctly lexicographically.
 *
 * @param {Array<{move_in_date?: string}>} moves
 * @returns {string|null} 'YYYY-MM-DD', or null when the resident has no moves
 */
export function lastMoveInDate(moves) {
  let latest = null;
  for (const m of moves || []) {
    const d = m?.move_in_date;
    if (!d) continue;
    if (!latest || d > latest) latest = d;
  }
  return latest;
}

/** 'YYYY-MM-DD' -> 'Sep 1, 2026'. Falls back to the raw string. */
export function formatSbaDate(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), "MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

/**
 * Which revised-SBA state a resident is in, mirroring sync_revised_sba_alerts().
 *
 * `sba_revised_for_move_in` and `lastMoveIn` are both Postgres `date` columns,
 * i.e. plain 'YYYY-MM-DD' strings, so a lexicographic compare is the same
 * comparison the SQL makes.
 *
 * `waivedDate` is the Pacific calendar day of `sba_transfer_waived_at` (the
 * caller reduces the timestamptz with laDateOf, matching how every other date
 * is displayed in this app). The SQL casts in UTC, so the two can disagree for
 * a waiver stamped late in the Pacific evening — a display-only difference on
 * the day of the waiver, never a difference in what is stored.
 *
 * @param {{sba_revised_for_move_in?: string|null}} resident
 * @param {string|null} lastMoveIn 'YYYY-MM-DD'
 * @param {string|null} [waivedDate] 'YYYY-MM-DD' Pacific day of the waiver
 * @returns {'not_transferred'|'on_file'|'waived'|'needed'}
 */
export function revisedSbaStatus(resident, lastMoveIn, waivedDate = null) {
  if (!lastMoveIn) return "not_transferred";
  const covers = resident?.sba_revised_for_move_in || null;
  if (covers && covers >= lastMoveIn) return "on_file";
  if (waivedDate && waivedDate >= lastMoveIn) return "waived";
  return "needed";
}

/**
 * `system_alert.resolved_notes` for an uploaded revised SBA — the typed note
 * when there is one, otherwise a self-describing default naming the document,
 * so the audit trail never reads as an unexplained dismissal.
 */
export function revisedSbaResolveNotes(documentName, notes) {
  const typed = (notes || "").trim();
  if (typed) return typed;
  return `Revised SBA uploaded: ${documentName || "document"}`;
}

/** `system_alert.resolved_notes` for the "not needed" waiver path. */
export function revisedSbaWaiverNotes(note) {
  return `No revised SBA needed — ${(note || "").trim()}`;
}

/**
 * Newest-first ordering for a resident's SBA documents.
 *
 * `uploaded_at` is the authored timestamp; `created_date` is the row's own
 * insert time and is the only thing older rows carry, so fall back to it.
 */
export function sortSbaDocuments(docs) {
  const stamp = (d) => d?.uploaded_at || d?.created_date || "";
  return [...(docs || [])].sort((a, b) => String(stamp(b)).localeCompare(String(stamp(a))));
}
