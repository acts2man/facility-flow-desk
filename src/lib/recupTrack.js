/**
 * Anthem Recuperative Care track: the gate, labels and pure rules the lead card and the outside-homes dialog use.
 *
 * Database twin: supabase/migrations/20261229153500_anthem_recup_track.sql. src/lib/__tests__/recupTrack.test.js reads
 * that migration and fails if a list here drifts from its CHECKs. Change both sides in the same PR.
 *
 * Recuperative Care is run by Sacramento Senior Care LLC directly with Anthem. It is NOT a MasterCare program and shares
 * no table, function or card with the MasterCare tracks. PURE: no React, no data layer.
 */
import { isAnthemRecup } from "@/lib/payerCanonical";
import { leadPayerAlias, canUseMcLtTrack } from "@/lib/mcLongTermTrack";

/** JS twin of public.is_recup_lead(): the lead's PRIMARY payer canonical is anthem_recuperative. */
export function isRecupLead(lead, payerAliases) {
  return isAnthemRecup(leadPayerAlias(lead, payerAliases));
}

/** JS twin of public.can_use_recup_track(), which today returns can_use_mc_lt_track(): the same five seats. */
export function canUseRecupTrack(functionalRole) {
  return canUseMcLtTrack(functionalRole);
}

export const CAP_LIMIT_DAYS = 182;
export const MAX_AUTH_DAYS = 91;
export const RECUP_HOME_BUCKET = "recup-home-documents";

export const HOME_KINDS = Object.freeze({ our_home: "One of our homes", outside_home: "Outside subcontracted home" });
export const AUTH_KINDS = Object.freeze({ initial: "Initial", reauth: "Reauthorization" });
export const AUTH_STATUSES = Object.freeze({ pending: "Pending", approved: "Approved", denied: "Denied" });
export const DISCHARGE_KINDS = Object.freeze({ planned: "Planned", unplanned: "Unplanned" });
export const TRACK_STATUSES = Object.freeze({
  referral: "Referral", authorized: "Authorized", in_stay: "In stay", discharged: "Discharged",
});
export const HOME_DOC_KINDS = Object.freeze({ license: "License", mou: "MOU", other: "Other" });
export const DUE_KINDS = Object.freeze({
  htns_referral: "Housing Transition Navigation referral",
  progress_update: "Progress update (RTF)",
  reauthorization: "Reauthorization",
  unplanned_notice: "Unplanned exit notice",
  discharge_summary: "Discharge summary",
});
export const EVENT_LABELS = Object.freeze({
  started: "Track started",
  details: "Details changed",
  authorization: "Authorization saved",
  htns_referral: "HTNS referral sent",
  progress_update: "Progress update sent",
  discharge: "Exit recorded",
  unplanned_notice: "Unplanned exit notice sent",
  discharge_summary: "Discharge summary sent",
  note: "Note",
});
/** The p_kind values recup_record() accepts. */
export const RECORD_KINDS = Object.freeze(["htns_referral", "progress_update", "unplanned_notice", "discharge_summary", "note"]);

/** Days from one YYYY-MM-DD to another (b - a), by calendar date. */
export function daysBetween(a, b) {
  if (!a || !b) return null;
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** overdue / today / soon / later for a due item, from the Pacific "today" the server returned. */
export function dueTone(dueDate, today) {
  const d = daysBetween(today, dueDate);
  if (d == null) return "later";
  if (d < 0) return "overdue";
  if (d === 0) return "today";
  if (d <= 3) return "soon";
  return "later";
}

/** Inclusive span length of an authorization. */
export function authSpanDays(start, end) {
  const d = daysBetween(start, end);
  return d == null ? null : d + 1;
}

/** Client pre-check of the rules recup_authorization_save() enforces; returns an error sentence or null. */
export function authFormError({ start_date, end_date }) {
  if (!start_date || !end_date) return "Enter the start and end dates.";
  const span = authSpanDays(start_date, end_date);
  if (span < 1) return "The end date is before the start date.";
  if (span > MAX_AUTH_DAYS) return `Anthem authorizes at most ${MAX_AUTH_DAYS} days per span (this is ${span}).`;
  return null;
}

export function capTone(used) {
  if (used == null) return "ok";
  if (used > CAP_LIMIT_DAYS) return "over";
  if (used >= CAP_LIMIT_DAYS - 30) return "near";
  return "ok";
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Twin of public.recup_home_path_ok(): <home id>/<kind>/<uuid>.<ext>. */
export const HOME_PATH_RE = new RegExp(`^${UUID}/(license|mou|other|inspection|corrective_action)/${UUID}\\.(pdf|png|jpg|jpeg|webp)$`);
export const HOME_PATH_KINDS = Object.freeze(["license", "mou", "other", "inspection", "corrective_action"]);

export function fileExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  const e = m ? m[1].toLowerCase() : "";
  return ["pdf", "png", "jpg", "jpeg", "webp"].includes(e) ? e : null;
}

export function homeDocPath(homeId, kind, id, ext) {
  return `${homeId}/${kind}/${id}.${ext}`;
}

export function explainRecupError(e) {
  const msg = e?.message || String(e || "");
  if (/permission|42501|not allowed/i.test(msg)) return "Your role cannot use the Recuperative Care track.";
  return msg || "Something went wrong.";
}
