// Weekly Anthem Insurance Check — pure helpers for /weekly-insurance-check.
//
// No React and no network here, so every rule below is unit-tested
// (src/lib/__tests__/weeklyInsuranceCheck.test.js). The database already
// enforces roles, scope, screenshots and one check per resident per week
// (migration 20261021040047_weekly_insurance_check.sql); these helpers only
// shape what the page shows and say the database's refusals in plain words.
import { canRecordWeeklyInsuranceCheck } from "@/lib/permissions";

export const PROOF_BUCKET = "insurance-check-proofs";
// The bucket refuses anything over 5 MB; stay a little under it.
export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const TARGET_PROOF_BYTES = Math.floor(4.5 * 1024 * 1024);
export const PROOF_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
// Signed links to a screenshot expire after this many seconds.
export const SIGNED_URL_SECONDS = 120;

// ── Launch visibility (UI only) ──────────────────────────────────────────────
// app_config 'weekly_insurance_check_visible_to' = comma-separated login
// emails, or "all". When the key is missing the default list below applies, so
// the page launches hidden without writing anything to the database.
// Flip it on for every allowed role with:
//   insert into app_config (key, value) values ('weekly_insurance_check_visible_to', 'all')
//   on conflict (key) do update set value = excluded.value, updated_at = now();
export const VISIBILITY_CONFIG_KEY = "weekly_insurance_check_visible_to";
export const DEFAULT_VISIBLE_TO = "troy@reputationguardians.net,ninaj1984@gmail.com";

/**
 * Whether the page and its sidebar entry show for this login. The role check
 * always applies (the database refuses every other role anyway); the config
 * value then narrows it to the listed emails unless it is "all".
 */
export function isWeeklyInsuranceCheckVisible({ configValue, email, functionalRole }) {
  if (!canRecordWeeklyInsuranceCheck(functionalRole)) return false;
  const raw = configValue == null ? DEFAULT_VISIBLE_TO : String(configValue);
  if (raw.trim().toLowerCase() === "all") return true;
  const me = String(email || "").trim().toLowerCase();
  if (!me) return false;
  return raw.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean).includes(me);
}

// ── Worklist ─────────────────────────────────────────────────────────────────
export const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "not_checked", label: "Not checked" },
  { value: "unable_to_verify", label: "Unable to verify" },
  { value: "reopened", label: "Reopened" },
  { value: "done", label: "Done" },
];

export const STATUS_LABELS = {
  not_checked: "Not checked",
  unable_to_verify: "Unable to verify",
  reopened: "Reopened (spot check found a problem)",
  done: "Done",
};

export const OUTCOME_LABELS = {
  active: "Active",
  lapsed: "Lapsed",
  unable_to_verify: "Unable to verify",
};

export const RECUPERATIVE_ONLY_SOURCE = "mastercare_recuperative_profile";

/** Counts for the header: done / total, and how many are still open. */
export function worklistCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const done = list.filter((r) => r.week_status === "done").length;
  return {
    total: list.length,
    done,
    open: list.length - done,
    unable: list.filter((r) => r.week_status === "unable_to_verify").length,
    reopened: list.filter((r) => r.week_status === "reopened").length,
  };
}

/** Rows matching the status filter and the search text (resident or home). */
export function filterWorklist(rows, { status = "all", search = "" } = {}) {
  const q = String(search || "").trim().toLowerCase();
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    if (status !== "all" && r.week_status !== status) return false;
    if (!q) return true;
    return `${r.resident_name || ""} ${r.home_name || ""}`.toLowerCase().includes(q);
  });
}

/** The week the server says we are in (all rows share it). */
export function worklistWeek(rows) {
  const first = (Array.isArray(rows) ? rows : []).find((r) => r.week_start);
  return first ? { weekStart: first.week_start, dueDate: first.due_date, overdue: !!first.is_overdue } : null;
}

// ── Screenshot path ──────────────────────────────────────────────────────────
/** File extension for an allowed image type, else null. */
export function proofExtension(mimeType) {
  return PROOF_TYPES[String(mimeType || "").toLowerCase()] || null;
}

/**
 * {week_start}/{resident_id}/{uuid}.{ext} — the only shape the bucket policy
 * and record_weekly_insurance_check() accept. week_start must be the server's
 * week (from the worklist), never a date worked out in the browser.
 */
export function buildProofPath({ weekStart, residentId, uuid, mimeType }) {
  const ext = proofExtension(mimeType);
  if (!weekStart || !residentId || !uuid || !ext) return null;
  return `${weekStart}/${residentId}/${uuid}.${ext}`;
}

// ── What the Save button needs ───────────────────────────────────────────────
/**
 * Why the row can't be saved yet, or null when it can. Lapsed is not saved from
 * this page for now (see LAPSED_MESSAGE).
 */
export function saveBlocker({ outcome, hasScreenshot, note }) {
  if (outcome === "lapsed") return "lapsed";
  if (!hasScreenshot) return "Attach a screenshot first.";
  if (outcome === "unable_to_verify" && !String(note || "").trim()) {
    return "Write a note saying why you couldn't verify.";
  }
  if (outcome !== "active" && outcome !== "unable_to_verify") return "Choose an outcome.";
  return null;
}

export const LAPSED_MESSAGE =
  "To record a lapse for now, open this resident's Insurance tab and use Mark Coverage Lapsed. " +
  "This page will be connected soon.";

// ── Plain-language errors ────────────────────────────────────────────────────
const ERROR_RULES = [
  [/already been checked this week/i, "Someone already checked this resident this week. Refresh the list."],
  [/screenshot is already attached/i, "That screenshot was already used for another check. Attach a new one."],
  [/not on the Weekly Insurance Check list/i, "This resident is no longer on this week's list. Refresh the page."],
  [/Screenshot not found/i, "The screenshot didn't finish uploading. Attach it again and save."],
  [/Screenshot path must be/i, "The week changed since you opened this page. Refresh and try again."],
  [/needs a note/i, "Write a note saying why you couldn't verify."],
  [/A screenshot is required/i, "Attach a screenshot first."],
  [/cannot review a check you recorded/i, "You can't review a check you recorded yourself."],
  [/already been reviewed/i, "Someone already reviewed this check."],
  [/Say what is wrong/i, "Write a note saying what is wrong."],
  [/Only completed checks/i, "Only Active or Lapsed checks can be spot checked."],
  [/listed spot checkers/i, "Only the listed spot checkers can review checks."],
  [/may (record|open)|permission denied|row-level security|not authorized|unauthorized/i,
    "You don't have permission to do this."],
  [/maximum allowed size|too large|payload too large|exceeded/i, "That image is too big (5 MB limit). Try a smaller screenshot."],
  [/mime type|invalid_mime_type|not supported/i, "Only PNG, JPEG or WebP images can be attached."],
];

/** Turn a Supabase/Postgres/storage error into one sentence for staff. */
export function explainCheckError(err) {
  const msg = String(err?.message || err?.error || err || "").trim();
  const code = String(err?.code || err?.statusCode || "");
  for (const [re, text] of ERROR_RULES) if (re.test(msg)) return text;
  if (code === "42501" || code === "403") return "You don't have permission to do this.";
  if (code === "413") return "That image is too big (5 MB limit). Try a smaller screenshot.";
  return msg ? `Something went wrong: ${msg}` : "Something went wrong. Try again.";
}
