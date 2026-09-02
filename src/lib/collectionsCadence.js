/**
 * collectionsCadence — how a `collections_cadence` row READS on screen.
 *
 * WHAT THIS MODULE IS NOT, ANY MORE
 * It used to be the scheduling brain: it scored every open case client-side and
 * decided which ones appeared on the day's worklist. That scoring is GONE. The
 * database computes the day's work in `build_collections_worklist()` and writes
 * the result to `collections_worklist_item`; the UI reads those rows and renders
 * them (see lib/collectionsWorklist.js and hooks/useCollectionsWorklist.js).
 *
 * WHY IT WENT
 * The two rules disagreed, and not by a rounding error — the client showed 111
 * items where the database sweep produced 54. The client's rule surfaced a case
 * every day once it was past its cadence date and never let it go, so the list
 * only ever grew and the progress bar could never reach 100%. The database
 * ladder fires on the milestone day (`oldest_due_date = today - n`) and on the
 * repeat interval, which is what "worked today" actually means. The database is
 * the authority; nothing here re-derives it.
 *
 * WHAT SURVIVES
 * Label and date-formatting helpers for the cadence rows themselves — the
 * worklist uses `label` for track names, and the cadence settings screen renders
 * the ladders. Pure functions over a cadence row, no scheduling decisions.
 *
 * The five live rows, as a reading aid (the database is still right if this
 * table and it disagree):
 *
 *   track          pre_due  pre_due_manual  post_due       repeat  floor  dow  age_by_due
 *   private_pay    [7,3,1]  [7,3,1]         [1,7,14,30]    14      0      —    true
 *   program_fast   —        —               [14]           14      14     —    true
 *   program_slow   —        —               [45]           14      45     —    true
 *   mastercare     —        —               [45]           14      45     5    FALSE
 *   excluded       —        —               —              —       0      —    true
 *
 * `age_by_due_date = false` (MasterCare) means aging buckets are MEANINGLESS for
 * that track and must never be rendered for it — MasterCare is a Friday batch
 * measured in days-since-last-follow-up, not in 0-30/31-60/61-90.
 *
 * DATE ARITHMETIC
 * 'YYYY-MM-DD' string math via UTC-anchored Date objects, so no value passes
 * through a local-timezone rendering. Callers pass a Pacific `today` from
 * todayLA() (CLAUDE.md rule 10); this module never calls `new Date()` for the
 * current day itself.
 */

// ── ISO date helpers ────────────────────────────────────────────────────────
// Deliberately local rather than imported from lib/timesheetsData.js: a
// collections module has no business pulling in the scheduling data layer for
// two lines of arithmetic.

/** 'YYYY-MM-DD' + n days, in UTC so no local-timezone shift can occur. */
export function addDaysISO(iso, days) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

/** Whole days from `from` to `to` ('YYYY-MM-DD'). Negative when `to` is earlier. */
export function diffDaysISO(to, from) {
  if (!to || !from) return null;
  const parse = (iso) => {
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    if (!y || !m || !d) return null;
    return Date.UTC(y, m - 1, d);
  };
  const a = parse(to);
  const b = parse(from);
  if (a === null || b === null) return null;
  return Math.round((a - b) / 86_400_000);
}

/** Day of week for an ISO date, 0=Sunday … 6=Saturday (matches weekly_report_dow). */
export function dowOfISO(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// ── Track constants ─────────────────────────────────────────────────────────

export const TRACK_PRIVATE_PAY = "private_pay";
export const TRACK_PROGRAM_FAST = "program_fast";
export const TRACK_PROGRAM_SLOW = "program_slow";
export const TRACK_MASTERCARE = "mastercare";
export const TRACK_EXCLUDED = "excluded";

/** Cadence rows -> { [track]: row }, enabled rows only. */
export function indexCadenceByTrack(rows = []) {
  const map = {};
  for (const row of rows) {
    if (!row?.track) continue;
    if (row.enabled === false) continue;
    map[row.track] = row;
  }
  return map;
}

// ── Labels ──────────────────────────────────────────────────────────────────

/**
 * The human name for a track — `collections_cadence.label`, never the raw
 * track key. "MasterCare", not "mastercare"; "Program payers - claims", not
 * "program_slow".
 *
 * Falls back to the key only when no cadence row is readable (RLS hides the
 * table from non-finance roles), because an unresolved key still beats a blank.
 */
export function trackLabel(track, cadenceByTrack = {}) {
  const key = String(track || "").trim();
  if (!key) return "No track";
  const label = String(cadenceByTrack[key]?.label || "").trim();
  return label || key;
}

/**
 * Whether a track's balances are meaningfully aged by due date. Read this —
 * never test the track name — before rendering an aging bucket.
 */
export function agesByDueDate(cadence) {
  return cadence ? cadence.age_by_due_date !== false : true;
}

/** True when today is the track's weekly batch day (MasterCare: Friday). */
export function isWeeklyReportDay(cadence, today) {
  const dow = Number(cadence?.weekly_report_dow);
  if (!Number.isFinite(dow)) return false;
  return dowOfISO(today) === dow;
}

export const DOW_LABELS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

/**
 * "Friday" for weekly_report_dow = 5; null when the track has no batch day.
 *
 * The null/'' guard is load-bearing: `Number(null)` and `Number('')` are both 0,
 * so without it a track with NO batch day would render as "Sunday".
 */
export function dowLabel(dow) {
  if (dow === null || dow === undefined || dow === "") return null;
  const n = Number(dow);
  if (!Number.isInteger(n) || n < 0 || n > 6) return null;
  return DOW_LABELS[n];
}

/**
 * A day ladder as prose: [7,3,1] -> "7, 3 and 1 days before due";
 * [1,7,14,30] -> "1, 7, 14 and 30 days past due".
 *
 * Returns null for an empty or absent ladder so a caller can omit the line
 * rather than print "no days".
 */
export function formatLadder(days, suffix = "") {
  const list = (days || []).map(Number).filter((n) => Number.isFinite(n));
  if (list.length === 0) return null;
  const nums = list.map(String);
  const joined =
    nums.length === 1
      ? nums[0]
      : `${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
  const unit = list.length === 1 && list[0] === 1 ? "day" : "days";
  return suffix ? `${joined} ${unit} ${suffix}` : `${joined} ${unit}`;
}
