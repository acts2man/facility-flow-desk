// Pure display helpers for the scorecard screens. Nothing here scores or blocks: the server decides.
// Every threshold, band and label comes from the rules object (overseer_rules_public); nothing is hard-coded.
import { STATUS_LABELS } from "@/lib/overseerWalkthroughLogic";

export const KINDS = [
  { id: "resident", label: "Resident" },
  { id: "facility", label: "Facility" },
  { id: "staff", label: "Staff" },
];
export const RATINGS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const RATED_STATUSES = ["met", "needs_attention", "not_met", "na"];
// Column sizes in the schema, not rules.
export const NOTES_MAX = 2000;
export const REASON_MAX = 300;
export const NOT_AVAILABLE = "Not available yet.";
export const NO_WALKTHROUGH_NOTICE =
  "There is no submitted walkthrough for this week yet, so there is nothing to compare your ratings with. You can still fill this in and submit it.";

/** The Monday one week before a Monday ('YYYY-MM-DD' in, 'YYYY-MM-DD' out). Used for the "Last week (late)" choice on the scorecard screen. */
export function previousMonday(mondayStr) {
  const [y, m, d] = String(mondayStr).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - 7);
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

/** 'Dec 7' for a 'YYYY-MM-DD' (no time zone shift: the date is read as written). */
export function shortDate(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export const statusText = (s) => STATUS_LABELS[s] || "No answer";

const BLOCKER_TEXT = {
  answer_missing: "This item needs an answer.",
  rating_out_of_range: "The rating is not allowed for this item.",
  rating_status_disagree: "The rating and the status do not agree. Explain why in the reason box.",
  reason_too_short: "The reason is too short.",
  status_not_allowed: "A status is not allowed on this item.",
  unknown_item: "This item is not part of the scorecard.",
  invalid_value: "A value is not valid.",
};
export const blockerMessage = (code) => BLOCKER_TEXT[code] || "This item needs a fix before it can be submitted.";

/** Monday of the Pacific week that contains the given 'YYYY-MM-DD' date. */
export function mondayOf(dateStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

export const isRatingOnly = (item) => item?.kind === "rating_only";

/** [lo, hi] for a status, from the rules, or null. */
export function bandFor(rules, status) {
  const b = rules?.item_bands?.[status];
  return Array.isArray(b) && b.length === 2 ? b : null;
}

/** Warning text when the rating sits outside the band for the chosen status (a hint only; never blocks). */
export function disagreementHint(rules, item, answer) {
  if (!item || isRatingOnly(item) || !answer) return null;
  const { rating, status } = answer;
  if (rating == null || !status || status === "na") return null;
  const band = bandFor(rules, status);
  if (!band) return null;
  if (rating >= band[0] && rating <= band[1]) return null;
  const min = rules?.min_reason_chars;
  const tail = min ? ` Add a reason of at least ${min} characters.` : " Add a reason.";
  return `A rating of ${rating} is outside the usual range for ${statusText(status)} (${band[0]} to ${band[1]}).${tail}`;
}

export const needsReason = (rules, item, answer) => !!disagreementHint(rules, item, answer);

/** Difference between the computed points and the rating when it reaches the chip threshold, else null. */
export function gapChip(rules, computedPoints, rating) {
  const t = rules?.item_gap_chip_threshold;
  if (t == null || computedPoints == null || rating == null) return null;
  const n = Math.abs(Number(computedPoints) - Number(rating));
  return n >= t ? { n, text: `differs by ${n}` } : null;
}

/**
 * The label beside the computed numbers: only when the server said the basis is Monday's answers AND the card has a
 * computed score. The database defaults basis to 'monday' even when no walkthrough existed, so basis alone is not enough.
 */
export const basisLabel = (rules, basis, computed) => (basis === "monday" && computed != null ? rules?.basis_label_monday || null : null);
export const NO_WALKTHROUGH_SUBMITTED_NOTICE =
  "There was no submitted walkthrough for this week, so there was nothing to compare your ratings with.";

/** "Computed from: <source_labels> <computed_status> (<points>)" */
export function computedLine(row) {
  const labels = (row?.source_labels || []).join("; ");
  if (!labels) return "Computed from: no walkthrough question";
  if (!row || row.computed_status == null) return `Computed from: ${labels} (no answer to compare)`;
  return `Computed from: ${labels} ${statusText(row.computed_status)} (${row.computed_points})`;
}

/** Starting answers: an item that starts as N/A opens as N/A. */
export function initialAnswers(items) {
  const out = {};
  for (const it of items || []) if (it.starts_na && !isRatingOnly(it)) out[it.code] = { status: "na" };
  return out;
}

/** Answers the server already holds (scorecard_get.answers), as the local answer map. Only fields that have a value. */
export function answersFromServer(list) {
  const out = {};
  for (const a of list || []) {
    const v = {};
    if (a.rating != null) v.rating = a.rating;
    if (a.status != null) v.status = a.status;
    if (a.reason != null) v.reason = a.reason;
    if (Object.keys(v).length) out[a.item_code] = v;
  }
  return out;
}

/** Prefill rows rebuilt from scorecard_get, for a card that already exists (start answered already_exists). */
export function prefillFromServer(list, basis) {
  return (list || []).map((a) => ({
    item_code: a.item_code, computed_status: a.computed_status ?? null, computed_points: a.computed_points ?? null,
    source_codes: a.source_codes || [], source_labels: a.source_labels || [], basis: a.computed_status != null ? basis ?? null : null,
  }));
}

export function mergeAnswer(map, code, patch) {
  return { ...map, [code]: { ...(map[code] || {}), ...patch } };
}

/** The wire shape for scorecard_save. Rating-only rows never carry a status. */
export function answersToArray(items, map, codes = null) {
  const byCode = Object.fromEntries((items || []).map((i) => [i.code, i]));
  const list = codes || Object.keys(map);
  return list.filter((c) => byCode[c] && map[c]).map((c) => {
    const a = map[c];
    const only = isRatingOnly(byCode[c]);
    const na = !only && a.status === "na";
    return {
      item_code: c,
      rating: na ? null : (a.rating ?? null),
      status: only ? null : (a.status ?? null),
      reason: a.reason ? String(a.reason) : null,
    };
  });
}

export const GENERAL = "_general"; // warnings that belong to no item (the notes box)
export const NOTES_LABEL = "Notes and potential fires";

/**
 * What to put in p_notes for a save: the box text, on every save (contract note N1). Blank text clears the saved notes.
 * The one exception: when the server's notes were never read (the read failed) and she has not typed, the box
 * cannot be trusted to match, so nothing is sent rather than risk clearing notes the server holds.
 */
export function notesArg({ known, text }) {
  return known ? String(text ?? "") : undefined;
}

/** Warnings from a save, keyed by item code. Replaces the earlier warnings for the codes just sent. */
export function mergeWarnings(prev, sentCodes, warnings) {
  const next = { ...prev };
  for (const c of sentCodes || []) delete next[c];
  for (const w of warnings || []) {
    const k = w.item_code == null ? GENERAL : w.item_code;
    (next[k] = next[k] || []).push(w);
  }
  return next;
}

export function blockersByItem(blockers) {
  const out = {};
  for (const b of blockers || []) (out[b.item_code] = out[b.item_code] || []).push(b.code);
  return out;
}

/** Display model for the server's scores, shown exactly as returned. */
export function scoreLines(scores) {
  if (!scores) return [];
  const f = (v) => (v == null ? "None" : String(v));
  // The server rounds scores to two places (5.40 arrives as the number 5.4); show them with the two places it sent.
  const d = (v) => (v == null ? "None" : Number(v).toFixed(2));
  return [
    ["Computed score", d(scores.computed)],
    ["Your score", d(scores.overseer)],
    ["Gap", d(scores.gap)],
    ["Items counted", f(scores.counted_items)],
  ];
}

// ---- this phone only: the client key (so a reload resumes the same card) and the unsent draft ----
const keyOf = (scope, kind, week) => `overseer-scorecard:${scope}:${kind}:${week}`;
export function getClientKey(storage, scope, kind, week, make) {
  try {
    const k = keyOf(scope, kind, week) + ":key";
    const have = storage?.getItem(k);
    if (have) return have;
    const fresh = make();
    storage?.setItem(k, fresh);
    return fresh;
  } catch { return make(); }
}
/** The notes the box should open with: unsent text on this phone wins, otherwise what the server holds. */
export const openingNotes = (draft, serverNotes) => (draft?.notesDirty ? String(draft.notes ?? "") : String(serverNotes ?? draft?.notes ?? ""));

export function saveDraft(storage, scope, kind, week, draft) {
  try { storage?.setItem(keyOf(scope, kind, week) + ":draft", JSON.stringify(draft)); } catch { /* no storage */ }
}
export function loadDraft(storage, scope, kind, week) {
  try { const s = storage?.getItem(keyOf(scope, kind, week) + ":draft"); return s ? JSON.parse(s) : null; } catch { return null; }
}
export function clearDraft(storage, scope, kind, week) {
  try { storage?.removeItem(keyOf(scope, kind, week) + ":draft"); } catch { /* no storage */ }
}
