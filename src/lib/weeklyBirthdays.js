// Weekly Birthday Report — pure helpers (no React, no network).
//
// The DATABASE decides who has a birthday in a week (public.get_weekly_birthdays
// → public.birthday_in_week: Feb 29 shown on Feb 28 in non-leap years, each day
// of the week checked with its own year so a Dec 28 – Jan 3 week works). This
// file only works out WHICH week to ask for, groups the rows by LLC and formats
// the lines and the plain-text Copy block.
//
// Dates are 'YYYY-MM-DD' strings throughout, handled as calendar dates in UTC
// arithmetic so the browser's timezone never shifts a day. "Today" comes from
// todayLA() (Pacific) at the call site — never from new Date().toISOString().

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseISODate(s) {
  const m = ISO_RE.exec(String(s || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // Reject roll-overs like 2026-02-31.
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return d;
}

function fmtISO(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 'YYYY-MM-DD' plus n days (n may be negative). Null for a bad date. */
export function addDays(iso, n) {
  const d = parseISODate(iso);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + n);
  return fmtISO(d);
}

/** True when `iso` is a valid date that falls on a Monday. */
export function isMonday(iso) {
  const d = parseISODate(iso);
  return !!d && d.getUTCDay() === 1;
}

/** The Monday on or before `iso`. */
export function mondayOf(iso) {
  const d = parseISODate(iso);
  if (!d) return null;
  const back = (d.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  return addDays(iso, -back);
}

/**
 * The report's default week: the Monday strictly AFTER `todayIso` (the list is
 * sent on Friday and covers the FOLLOWING Monday–Sunday).
 *   Fri 2026-10-16 → 2026-10-19   ·   Fri 2026-10-23 → 2026-10-26
 *   Mon 2026-10-19 → 2026-10-26 (the week the Monday task is about)
 */
export function nextWeekMonday(todayIso) {
  const m = mondayOf(todayIso);
  return m ? addDays(m, 7) : null;
}

/** Sunday that ends the week starting `mondayIso`. */
export function weekEnd(mondayIso) {
  return addDays(mondayIso, 6);
}

/**
 * The report week a birthday task is about. The task is due on a Friday and
 * covers the Monday three days later. Null when there is no due date.
 */
export function weekForTaskDueDate(dueIso) {
  const d = parseISODate(dueIso);
  if (!d) return null;
  return nextWeekMonday(fmtISO(d));
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 22 → "22nd", 23 → "23rd". */
export function ordinal(n) {
  const v = Math.abs(Number(n)) % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (v % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

/** '2026-10-26' → 'October 26th'. No year, on purpose. */
export function birthdayDayLabel(iso) {
  const d = parseISODate(iso);
  if (!d) return "";
  return `${MONTHS[d.getUTCMonth()]} ${ordinal(d.getUTCDate())}`;
}

/** '2026-10-26' → 'October 26 – November 1, 2026' (both years shown when the week crosses Dec 31). */
export function weekRangeLabel(mondayIso) {
  const a = parseISODate(mondayIso);
  const b = parseISODate(weekEnd(mondayIso));
  if (!a || !b) return "";
  const left = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`;
  const right = `${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
  if (a.getUTCFullYear() !== b.getUTCFullYear()) {
    return `${left}, ${a.getUTCFullYear()} – ${right}`;
  }
  return `${left} – ${right}`;
}

/** How a home is named on a line: "Home #12", or the home's name when it has no number. */
export function homeLabel(row) {
  const num = row?.home_number != null ? String(row.home_number).trim() : "";
  if (num) return `Home #${num}`;
  return String(row?.home_name || "Home").trim();
}

/** "Home #12 - Jane Doe - October 26th - turning 87" */
export function birthdayLine(row) {
  return `${homeLabel(row)} - ${row.resident_name} - ${birthdayDayLabel(row.birthday)} - turning ${row.turning}`;
}

function homeSortKey(row) {
  const num = row?.home_number != null ? String(row.home_number).trim() : "";
  if (/^\d+$/.test(num)) return [0, Number(num), ""];
  if (num) return [1, 0, num.toLowerCase()];
  return [2, 0, String(row?.home_name || "").toLowerCase()];
}

/** Sort: home number (numeric), then date, then name. Homes without a number last. */
export function compareRows(a, b) {
  const ka = homeSortKey(a);
  const kb = homeSortKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  if (a.birthday !== b.birthday) return a.birthday < b.birthday ? -1 : 1;
  return String(a.resident_name).localeCompare(String(b.resident_name));
}

/**
 * Group get_weekly_birthdays rows into LLC blocks.
 * An LLC with no birthdays arrives as one row with birthday NULL; it becomes a
 * block with an empty `rows` list. Blocks are ordered by LLC name.
 *
 * @returns {{ llc_id: string, llc_name: string, llc_dba_name: string|null, rows: object[] }[]}
 */
export function groupByLlc(rows) {
  const byId = new Map();
  for (const r of rows || []) {
    if (!r?.llc_id) continue;
    if (!byId.has(r.llc_id)) {
      byId.set(r.llc_id, { llc_id: r.llc_id, llc_name: r.llc_name || r.llc_id, llc_dba_name: r.llc_dba_name || null, rows: [] });
    }
    if (r.birthday && r.resident_name) byId.get(r.llc_id).rows.push(r);
  }
  const blocks = [...byId.values()];
  for (const b of blocks) b.rows.sort(compareRows);
  blocks.sort((a, b) => a.llc_name.localeCompare(b.llc_name));
  return blocks;
}

/** Block heading: the LLC name, with its DBA when it has one. */
export function llcHeading(block) {
  return block.llc_dba_name ? `${block.llc_name} (dba ${block.llc_dba_name})` : block.llc_name;
}

export const NO_BIRTHDAYS_TEXT = "No birthdays this week.";

/** Plain text a Copy button puts on the clipboard for one LLC block. */
export function llcBlockText(block, mondayIso) {
  const lines = [
    llcHeading(block),
    `Birthdays ${weekRangeLabel(mondayIso)}`,
    "",
    ...(block.rows.length ? block.rows.map(birthdayLine) : [NO_BIRTHDAYS_TEXT]),
  ];
  return lines.join("\n");
}
