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
 * "7, 3 and 1" from [7,3,1]; "45" from [45]. The Oxford-comma-free join used by
 * every ladder rendering, factored out so the ladder prose and the plain-English
 * preview sentence cannot drift apart.
 */
export function joinWithAnd(parts) {
  const list = (parts || []).map(String).filter((s) => s !== "");
  if (list.length === 0) return "";
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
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
  const joined = joinWithAnd(list);
  const unit = list.length === 1 && list[0] === 1 ? "day" : "days";
  return suffix ? `${joined} ${unit} ${suffix}` : `${joined} ${unit}`;
}

// ── Dates as an owner reads them ────────────────────────────────────────────

/**
 * 'YYYY-MM-DD' -> "Sep 27, 2026". UTC-anchored (the parts are fed to Date.UTC
 * and formatted in UTC) so a stored calendar date never slips a day through the
 * browser's local zone — the same reason addDaysISO() above works in UTC.
 *
 * Returns null for a null/blank/unparseable date so a caller can drop the
 * clause rather than print "Invalid Date".
 */
export function formatDateLong(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

// ── The plain-English preview ───────────────────────────────────────────────

/** True when two ladders hold the same days in the same order. */
function sameLadder(a, b) {
  const x = (a || []).map(Number);
  const y = (b || []).map(Number);
  return x.length === y.length && x.every((n, i) => n === y[i]);
}

const nonEmpty = (arr) => Array.isArray(arr) && arr.length > 0;

/** "worked" -> "Worked". Leaves an already-capital or non-alpha lead alone. */
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * What a cadence row DOES, in a sentence an owner can read without knowing what
 * an int[] is. This is the point of the settings screen: the columns above it
 * are the knobs, this is what they mean.
 *
 * Clauses are written lowercase-initial and assembled in a fixed order —
 * weekly batch, emailed pre-due, hand-delivered pre-due, post-due ladder,
 * contact floor, aging. The first rides straight off "Label: "; the rest are
 * capitalized into their own sentences.
 *
 * ONE DELIBERATE SUPPRESSION: when a contact floor sits at or above every
 * post-due milestone (MasterCare: floor 45, ladder [45]), the two say the same
 * thing and only the floor clause is rendered — "No collections contact until
 * 45 days past due" already IS the first milestone. The repeat interval goes
 * with it, and stays visible in its own editable column directly above the
 * sentence, so nothing is hidden from the screen.
 *
 * @param {object} cadence a `collections_cadence` row
 * @returns {string} e.g. "MasterCare: worked as a Friday batch. No collections
 *   contact until 45 days past due. Aging buckets are not shown."
 */
export function cadenceSentence(cadence) {
  if (!cadence) return "";
  const label = String(cadence.label || cadence.track || "This track").trim();

  if (cadence.enabled === false) {
    return `${label}: turned off — nothing on this track surfaces in the collections queue.`;
  }

  const preDue = (cadence.pre_due_days || []).map(Number).filter(Number.isFinite);
  const preDueManual = (cadence.pre_due_days_manual || []).map(Number).filter(Number.isFinite);
  const postDue = (cadence.post_due_days || []).map(Number).filter(Number.isFinite);
  const floor = Number(cadence.contact_floor_days) || 0;
  const repeat = Number(cadence.repeat_interval_days);

  const clauses = [];

  // Weekly batch day.
  const batchDay = dowLabel(cadence.weekly_report_dow);
  if (batchDay) clauses.push(`worked as a ${batchDay} batch`);

  // Emailed pre-due ladder, plus whether it goes out without a human.
  if (nonEmpty(preDue)) {
    const ladder = formatLadder(preDue, "before the due date");
    let sending;
    if (cadence.pre_due_auto_send) {
      const from = formatDateLong(cadence.pre_due_auto_send_from);
      sending = from
        ? `, automatically starting ${from}`
        : ", automatically — but with no start date set, auto-send never activates";
    } else {
      sending = ", queued for someone to send";
    }
    clauses.push(`emailed payers get a reminder ${ladder}${sending}`);
  }

  // Hand-delivered pre-due ladder.
  if (nonEmpty(preDueManual)) {
    clauses.push(
      nonEmpty(preDue) && sameLadder(preDue, preDueManual)
        ? "hand-delivered invoices become tasks on the same schedule"
        : `hand-delivered invoices become tasks ${formatLadder(preDueManual, "before the due date")}`
    );
  }

  // Post-due ladder — suppressed when the contact floor already covers it.
  const floorCoversLadder = floor > 0 && nonEmpty(postDue) && postDue.every((d) => d <= floor);
  if (nonEmpty(postDue) && !floorCoversLadder) {
    const unit = cadence.repeat_in_work_days === true ? "business days" : "days";
    const repeatTail = Number.isFinite(repeat) && repeat > 0 ? `, then every ${repeat} ${unit}` : "";
    clauses.push(
      `after the due date, cases surface on day ${joinWithAnd(postDue)}${repeatTail}`
    );
  }

  // Contact floor.
  if (floor > 0) clauses.push(`no collections contact until ${floor} days past due`);

  // Aging buckets.
  if (cadence.age_by_due_date === false) clauses.push("aging buckets are not shown");

  if (clauses.length === 0) {
    return `${label}: never surfaces in the collections queue.`;
  }

  const [first, ...rest] = clauses;
  return [`${label}: ${first}`, ...rest.map(capitalize)].join(". ") + ".";
}

// ── Form <-> row conversion ─────────────────────────────────────────────────

/**
 * "7, 3, 1" -> { days: [7,3,1], invalid: [] }. Commas, spaces and newlines all
 * separate; an empty string is a NULL ladder, not an empty array (the column is
 * nullable and null is what "no ladder" means in the database).
 *
 * Anything that is not a plain integer comes back in `invalid` rather than being
 * silently dropped — a typo'd "7, e, 1" must fail validation, not save as [7,1].
 */
export function parseDayList(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { days: null, invalid: [] };
  const tokens = raw.split(/[\s,]+/).filter(Boolean);
  const days = [];
  const invalid = [];
  for (const token of tokens) {
    if (/^-?\d+$/.test(token)) days.push(Number(token));
    else invalid.push(token);
  }
  return { days, invalid };
}

/** [7,3,1] -> "7, 3, 1"; null/[] -> "". The inverse of parseDayList. */
export function formatDayList(days) {
  if (!Array.isArray(days) || days.length === 0) return "";
  return days.join(", ");
}

/** A `collections_cadence` row -> the editable form state (all strings/bools). */
export function cadenceDraftFromRow(row) {
  return {
    label: row?.label ?? "",
    pre_due_days: formatDayList(row?.pre_due_days),
    pre_due_days_manual: formatDayList(row?.pre_due_days_manual),
    pre_due_auto_send: row?.pre_due_auto_send === true,
    pre_due_auto_send_from: row?.pre_due_auto_send_from ?? "",
    post_due_days: formatDayList(row?.post_due_days),
    repeat_interval_days:
      row?.repeat_interval_days === null || row?.repeat_interval_days === undefined
        ? ""
        : String(row.repeat_interval_days),
    repeat_in_work_days: row?.repeat_in_work_days === true,
    contact_floor_days:
      row?.contact_floor_days === null || row?.contact_floor_days === undefined
        ? "0"
        : String(row.contact_floor_days),
    weekly_report_dow:
      row?.weekly_report_dow === null || row?.weekly_report_dow === undefined
        ? ""
        : String(row.weekly_report_dow),
    age_by_due_date: row?.age_by_due_date !== false,
    enabled: row?.enabled !== false,
  };
}

/**
 * Form state -> the UPDATE payload.
 *
 * `track` is NOT here and never will be: it is the key the worklist sweep and
 * every payer alias join on, so it is read-only in the UI (INSERT and DELETE are
 * revoked in the database besides).
 *
 * Blank numeric/date/ladder fields become NULL, not 0 and not "" — the columns
 * are nullable and null is the "not configured" value the sweep tests for.
 * `contact_floor_days` is the exception: it is NOT NULL with default 0, so a
 * blank there means 0.
 */
export function cadencePayloadFromDraft(draft) {
  const num = (v) => {
    const s = String(v ?? "").trim();
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };
  return {
    label: String(draft.label ?? "").trim(),
    pre_due_days: parseDayList(draft.pre_due_days).days,
    pre_due_days_manual: parseDayList(draft.pre_due_days_manual).days,
    pre_due_auto_send: draft.pre_due_auto_send === true,
    pre_due_auto_send_from: String(draft.pre_due_auto_send_from ?? "").trim() || null,
    post_due_days: parseDayList(draft.post_due_days).days,
    repeat_interval_days: num(draft.repeat_interval_days),
    repeat_in_work_days: draft.repeat_in_work_days === true,
    contact_floor_days: num(draft.contact_floor_days) ?? 0,
    weekly_report_dow: num(draft.weekly_report_dow),
    age_by_due_date: draft.age_by_due_date !== false,
    enabled: draft.enabled !== false,
  };
}

/**
 * A cadence row shaped for cadenceSentence() straight off the form, so the
 * preview under a row reflects what is TYPED, not what was last saved.
 */
export function draftPreviewRow(draft, row) {
  return { ...cadencePayloadFromDraft(draft), track: row?.track };
}

// ── Validation ──────────────────────────────────────────────────────────────

/** Strictly decreasing? [7,3,1] yes; [7,7,1] no; [1,3,7] no. */
function isStrictlyDescending(days) {
  return days.every((d, i) => i === 0 || days[i - 1] > d);
}

/** Strictly increasing? [1,7,14,30] yes; [14,14] no. */
function isStrictlyAscending(days) {
  return days.every((d, i) => i === 0 || days[i - 1] < d);
}

/** Max entries in either pre-due ladder. Five reminders before a due date is
 *  already more than anyone reads; beyond that it is a typo. */
export const MAX_PRE_DUE_ENTRIES = 5;

function validateLadder(text, { descending, max, label }) {
  const { days, invalid } = parseDayList(text);
  if (invalid.length > 0) {
    return `${label}: "${invalid.join('", "')}" is not a whole number of days.`;
  }
  if (days === null) return null;
  if (days.length === 0) return null;
  if (days.some((d) => d <= 0)) return `${label}: every entry must be a positive number of days.`;
  if (max && days.length > max) return `${label}: at most ${max} entries.`;
  if (descending && !isStrictlyDescending(days)) {
    return `${label}: list the days largest first, with no repeats (e.g. 7, 3, 1).`;
  }
  if (!descending && !isStrictlyAscending(days)) {
    return `${label}: list the days smallest first, with no repeats (e.g. 1, 7, 14, 30).`;
  }
  return null;
}

/**
 * Everything that stops a save (`errors`) and everything worth saying out loud
 * but not blocking on (`warnings`), keyed by field name.
 *
 * The one warning is the auto-send trap: `pre_due_auto_send` on with no
 * `pre_due_auto_send_from` is a switch that looks armed and never fires. It is
 * a legitimate state to save (you can flip the switch today and pick the date
 * tomorrow), so it warns rather than blocks.
 *
 * @returns {{errors: Object<string,string>, warnings: Object<string,string>}}
 */
export function validateCadenceDraft(draft) {
  const errors = {};
  const warnings = {};

  if (!String(draft.label ?? "").trim()) {
    errors.label = "A label is required — it is the track name every collections screen shows.";
  }

  const preDue = validateLadder(draft.pre_due_days, {
    descending: true,
    max: MAX_PRE_DUE_ENTRIES,
    label: "Emailed pre-due ladder",
  });
  if (preDue) errors.pre_due_days = preDue;

  const preDueManual = validateLadder(draft.pre_due_days_manual, {
    descending: true,
    max: MAX_PRE_DUE_ENTRIES,
    label: "Hand-delivered pre-due ladder",
  });
  if (preDueManual) errors.pre_due_days_manual = preDueManual;

  const postDue = validateLadder(draft.post_due_days, {
    descending: false,
    label: "Post-due ladder",
  });
  if (postDue) errors.post_due_days = postDue;

  const floorRaw = String(draft.contact_floor_days ?? "").trim();
  if (floorRaw !== "") {
    const floor = Number(floorRaw);
    if (!Number.isInteger(floor)) {
      errors.contact_floor_days = "Contact floor must be a whole number of days.";
    } else if (floor < 0) {
      errors.contact_floor_days = "Contact floor cannot be negative.";
    }
  }

  const repeatRaw = String(draft.repeat_interval_days ?? "").trim();
  if (repeatRaw !== "") {
    const repeat = Number(repeatRaw);
    if (!Number.isInteger(repeat) || repeat <= 0) {
      errors.repeat_interval_days =
        "Repeat interval must be a positive whole number of days, or blank for no repeat.";
    }
  }

  // pre_due_auto_send_from may be null (never auto-send) or ANY date — past
  // dates included, which is how a track that has been auto-sending for months
  // reads. Only a malformed value is an error.
  const fromRaw = String(draft.pre_due_auto_send_from ?? "").trim();
  if (fromRaw !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(fromRaw)) {
    errors.pre_due_auto_send_from = "Enter the start date as YYYY-MM-DD, or leave it blank.";
  }

  if (draft.pre_due_auto_send === true && fromRaw === "") {
    warnings.pre_due_auto_send_from = "Auto-send will never activate.";
  }

  return { errors, warnings };
}

/** True when nothing blocks a save. */
export function isCadenceDraftValid(draft) {
  return Object.keys(validateCadenceDraft(draft).errors).length === 0;
}

// ── Change history ──────────────────────────────────────────────────────────

/**
 * Every column the audit trigger snapshots, in the order the history rows
 * should read. `id` / `created_at` are here so an unexpected change to one is
 * still SHOWN rather than silently swallowed; `updated_at` is not, because the
 * trigger already strips it before comparing.
 */
export const CADENCE_FIELD_ORDER = [
  "label",
  "enabled",
  "pre_due_days",
  "pre_due_days_manual",
  "pre_due_auto_send",
  "pre_due_auto_send_from",
  "post_due_days",
  "repeat_interval_days",
  "repeat_in_work_days",
  "contact_floor_days",
  "weekly_report_dow",
  "age_by_due_date",
  "sort_order",
  "notes",
  "track",
  "id",
  "created_at",
];

export const CADENCE_FIELD_LABELS = {
  label: "Label",
  enabled: "Enabled",
  pre_due_days: "Pre-due ladder (emailed)",
  pre_due_days_manual: "Pre-due ladder (hand-delivered)",
  pre_due_auto_send: "Auto-send emailed reminders",
  pre_due_auto_send_from: "Auto-send start date",
  post_due_days: "Post-due ladder",
  repeat_interval_days: "Repeat interval",
  repeat_in_work_days: "Repeat counts business days",
  contact_floor_days: "Contact floor",
  weekly_report_dow: "Weekly batch day",
  age_by_due_date: "Age by due date",
  sort_order: "Sort order",
  notes: "Notes",
  track: "Track",
  id: "Row id",
  created_at: "Created",
};

/** The human name for a cadence column; falls back to the raw key. */
export function cadenceFieldLabel(field) {
  return CADENCE_FIELD_LABELS[field] || field;
}

/**
 * One cadence value as it should READ in the history table: "7, 3, 1" for a
 * ladder, "Friday" for a day-of-week, "Sep 27, 2026" for the auto-send date,
 * "Yes"/"No" for a flag, and an em dash for null.
 */
export function formatCadenceValue(field, value) {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field === "weekly_report_dow") return dowLabel(value) || String(value);
  if (field === "pre_due_auto_send_from") return formatDateLong(value) || String(value);
  return String(value);
}

/**
 * What actually changed between two `collections_cadence_history` snapshots.
 *
 * The audit trigger stores WHOLE ROWS (`to_jsonb(old) - 'updated_at'`), not a
 * per-field delta, so the "what changed / old value / new value" the screen
 * promises has to be diffed here. Fields the snapshot does not carry are
 * skipped; anything changed but unknown to CADENCE_FIELD_ORDER is still
 * returned, appended after the known fields, so a column added to the table
 * later shows up rather than vanishing.
 *
 * @returns {Array<{field: string, label: string, before: *, after: *}>}
 */
export function diffCadenceSnapshot(before, after) {
  const a = before && typeof before === "object" ? before : {};
  const b = after && typeof after === "object" ? after : {};
  const known = new Set(CADENCE_FIELD_ORDER);
  const extras = Object.keys({ ...a, ...b }).filter(
    (k) => !known.has(k) && k !== "updated_at"
  );
  const fields = [...CADENCE_FIELD_ORDER, ...extras.sort()];

  const changed = [];
  for (const field of fields) {
    if (!(field in a) && !(field in b)) continue;
    const from = a[field] ?? null;
    const to = b[field] ?? null;
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    changed.push({ field, label: cadenceFieldLabel(field), before: from, after: to });
  }
  return changed;
}
