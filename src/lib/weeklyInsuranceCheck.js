// Weekly Anthem Insurance Check — pure helpers for /weekly-insurance-check.
//
// No React and no network here, so every rule below is unit-tested
// (src/lib/__tests__/weeklyInsuranceCheck.test.js). The database already
// enforces roles, scope, screenshots and one check per resident per week
// (migration 20261021040047_weekly_insurance_check.sql); these helpers only
// shape what the page shows and say the database's refusals in plain words.
import { canRecordWeeklyInsuranceCheck } from "@/lib/permissions";
import { PCP_STATUS_MEDICARE } from "@/lib/pcpStatus";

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

/** Rows matching the status filter and the search text (resident, home or Medi-Cal number). */
export function filterWorklist(rows, { status = "all", search = "" } = {}) {
  const q = String(search || "").trim().toLowerCase();
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    if (status !== "all" && r.week_status !== status) return false;
    if (!q) return true;
    return `${r.resident_name || ""} ${r.home_name || ""} ${r.medi_cal_cin || ""}`.toLowerCase().includes(q);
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

// ── Required checklist (PR 3b) ───────────────────────────────────────────────
// Every box must be ticked, and one PCP answer chosen, before "Verified active
// as of today" can be saved. The keys are the record_weekly_insurance_check()
// argument names without the "p_" (and the table columns); the database refuses
// an incomplete "active" save on its own, this list only drives the screen.
export const REQUIRED_BOXES = [
  { key: "box_active_coverage", label: "Availity shows \"Active Coverage\" in green" },
  { key: "box_payer_anthem", label: "Payer says Anthem Blue Cross" },
  { key: "box_name_dob_match", label: "Name and date of birth on the screenshot match this resident" },
  { key: "box_transaction_line", label: "The screenshot shows the Transaction ID / Transaction Time line" },
  { key: "box_coverage_dates_match", label: "Coverage dates match the CRM (a CRM end date of 12/31/9999 means no end date)" },
];

export const PCP_ANSWERS = [
  { value: "matches", label: "Matches the CRM", needsNote: false },
  { value: "does_not_match", label: "Does not match", needsNote: true, hint: "Creates a task for Resident Services to correct the CRM." },
  { value: "not_verified", label: "No PCP in CRM / could not verify", needsNote: true, hint: "The check still counts. Creates a 14-day follow-up for Resident Services to get the PCP from the home." },
];

export const PCP_ANSWER_LABELS = Object.fromEntries(PCP_ANSWERS.map((a) => [a.value, a.label]));

// resident.pcp_status values that never get a PCP follow-up, home gap or chase
// (owner decisions 2026-10-27): Medicare - No PCP required and Bypass (expired or
// not). "Does not match" still creates the CRM-correction task for them. Mirrors
// public.pcp_followup_not_needed() (migration 20261028235638);
// weeklyInsuranceCheck.test.js fails if the two lists drift.
export const PCP_FOLLOWUP_NOT_NEEDED_STATUSES = ["medicare_no_pcp", "override"];

/** True when a "No PCP in CRM / could not verify" answer creates no follow-up for this row. */
export function pcpFollowupNotNeeded(row) {
  return PCP_FOLLOWUP_NOT_NEEDED_STATUSES.includes(row?.crm_pcp_status);
}

/** The line shown under the PCP heading when this row never gets a follow-up, else null. */
export function pcpFollowupNotNeededText(row) {
  if (!pcpFollowupNotNeeded(row)) return null;
  const why = row.crm_pcp_status === "override" ? "Bypass on file" : "Medicare - No PCP required";
  return `No PCP follow-up for this resident (${why}).`;
}

/** The hint under the chosen PCP answer, for this row. */
export function pcpAnswerHint(answer, row) {
  if (answer?.value === "not_verified" && pcpFollowupNotNeeded(row)) {
    return "The check still counts. No follow-up task is created for this resident.";
  }
  return answer?.hint || null;
}

/** Labels of the boxes not ticked yet, in screen order. */
export function missingBoxes(boxes) {
  return REQUIRED_BOXES.filter((b) => boxes?.[b.key] !== true).map((b) => b.label);
}

// ── Opening the resident in a new tab ────────────────────────────────────────
// ResidentDetail reads ?tab= on load (useSearchParams), so a plain link opens
// the right tab. "transportation" is the "PCP & Transportation" tab's value.
export const RESIDENT_TABS = { insurance: "insurance", pcp: "transportation" };

export function residentTabHref(residentId, tab) {
  if (!residentId || !RESIDENT_TABS[tab]) return null;
  return `/residents/${encodeURIComponent(residentId)}?tab=${RESIDENT_TABS[tab]}`;
}

// ── What the CRM says (shown next to boxes 5 and 6) ─────────────────────────
// 9999-12-31 is how the CRM stores "no end date".
export const NO_END_DATE = "9999-12-31";

function usDate(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return y && m && d ? `${m}/${d}/${y}` : String(iso);
}

export function formatDob(iso) {
  return iso ? usDate(iso) : "Not on file";
}

export function crmCoverageText(row) {
  if (!row?.anthem_start_date && !row?.anthem_end_date) return "No Anthem dates in the CRM";
  const start = row.anthem_start_date ? usDate(row.anthem_start_date) : "no start date";
  const end = !row.anthem_end_date || String(row.anthem_end_date).slice(0, 10) === NO_END_DATE
    ? "no end date"
    : usDate(row.anthem_end_date);
  return `${start} – ${end}`;
}

export function crmPcpText(row) {
  if (row?.crm_pcp_name) return row.crm_pcp_name;
  if (row?.crm_pcp_status === "override") return "No PCP (bypass on file)";
  if (row?.crm_pcp_status === PCP_STATUS_MEDICARE) return "No PCP needed (Medicare)";
  return "No PCP in the CRM";
}

// ── What the Save button needs ───────────────────────────────────────────────
/**
 * Why the row can't be saved yet, or null when it can. Lapsed needs a
 * screenshot and a lapse start date (YYYY-MM-DD). "Verified active" also needs every
 * REQUIRED_BOXES box ticked and one PCP answer (with a note unless "matches").
 */
export function saveBlocker({ outcome, hasScreenshot, note, boxes, pcpAnswer, pcpNote, lapseStartDate }) {
  if (!hasScreenshot) return "Attach a screenshot first.";
  if (outcome === "lapsed") {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(lapseStartDate || "")) ? null : "Enter the date coverage lapsed.";
  }
  if (outcome === "unable_to_verify" && !String(note || "").trim()) {
    return "Write a note saying why you couldn't verify.";
  }
  if (outcome === "active") {
    const missing = missingBoxes(boxes);
    if (missing.length) return `Tick every box first (${missing.length} left).`;
    const answer = PCP_ANSWERS.find((a) => a.value === pcpAnswer);
    if (!answer) return "Choose a PCP answer.";
    if (answer.needsNote && !String(pcpNote || "").trim()) return "Write a short note for the PCP answer.";
    return null;
  }
  if (outcome !== "unable_to_verify") return "Choose an outcome.";
  return null;
}

export const LAPSED_NOTE =
  "Saving Lapsed records the lapse on the resident's Insurance tab and gives Resident Services a follow-up task every day. " +
  "It does not pause billing: 30 days after the notice date, accounting gets a task to pause MasterCare billing. " +
  "Add the notice date here or later on the Insurance tab.";

// ── Plain-language errors ────────────────────────────────────────────────────
const ERROR_RULES = [
  [/already been checked this week/i, "Someone already checked this resident this week. Refresh the list."],
  [/screenshot is already attached/i, "That screenshot was already used for another check. Attach a new one."],
  [/not on the Weekly Insurance Check list/i, "This resident is no longer on this week's list. Refresh the page."],
  [/Screenshot not found/i, "The screenshot didn't finish uploading. Attach it again and save."],
  [/Screenshot path must be/i, "The week changed since you opened this page. Refresh and try again."],
  [/needs every required box ticked/i, "Tick every required box before saving Verified active."],
  [/needs one PCP answer/i, "Choose a PCP answer before saving Verified active."],
  [/PCP answer needs a short note/i, "Write a short note for the PCP answer."],
  [/recorded only with Verified active/i, "The checklist is saved only with Verified active. Untick the boxes or choose Verified active."],
  [/follow-up closes when a PCP is entered/i, "Enter the PCP on the resident's PCP & Transportation tab first, or (once due) close it as \"Home did not provide PCP\" on the Weekly Insurance Check page."],
  [/Home did not provide PCP needs a note/i, "Write a note saying what the home told you."],
  [/Not due yet/i, "This follow-up isn't due yet. \"Home did not provide PCP\" opens on its due date."],
  [/PCP is now on file/i, "A PCP is now on file for this resident. Mark the task done in Tasks instead."],
  [/follow-up is already closed/i, "This follow-up was already closed. Refresh the page."],
  [/follow-up task not found/i, "That follow-up no longer exists. Refresh the page."],
  [/assignee or Resident Services may close/i, "Only the assignee or Resident Services can close this follow-up."],
  [/may list PCP gaps/i, "You don't have permission to do this."],
  [/Sign in first/i, "Your session ended. Sign in again."],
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
