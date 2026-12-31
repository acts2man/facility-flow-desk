// Who worked at a home lately, from the scheduling board (owner request 2026-12-29): the Staff Association tab lists everyone
// with a shift at that home in the last 4 weeks, and the same list prints as a LIC 500 style personnel roster.
// Pure rules only (no Supabase), so the summary and the printout are tested without a browser.
// Not built yet (owner, same day): a pool of staff per LLC that becomes the LIC 500 for every home in that LLC.
import { NO_BROWSER_HEADER_CSS } from "@/lib/printChrome";
import { isCancelledShift } from "@/lib/shiftStatus";

export const SCHEDULED_LOOKBACK_DAYS = 28;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** YYYY-MM-DD minus n days (calendar arithmetic, no time zone involved). */
export function minusDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d - n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The window the tab reads: the 4 weeks ending today (Pacific date passed in). */
export function scheduledWindow(todayISO) {
  return { start: minusDays(todayISO, SCHEDULED_LOOKBACK_DAYS - 1), end: todayISO };
}

function weekdayOf(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function laClock(ts) {
  if (!ts) return null;
  const s = String(ts);
  const norm = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`;
  const d = new Date(norm);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
}

export function staffName(s) {
  if (!s) return "";
  return [s.first_name, s.last_name].filter(Boolean).join(" ").trim();
}

/**
 * One row per person with a shift (not cancelled, linked to a staff record) at the home in the window.
 * @param rows   schedule rows: staff_id, service_date, shift_start, shift_end, status
 * @param staffById  Map or object of staff rows (first_name, last_name, role)
 * @param firstShiftById optional { staff_id: 'YYYY-MM-DD' } earliest shift at this home on the board
 */
export function summarizeScheduledStaff(rows, staffById = {}, firstShiftById = {}) {
  const get = (id) => (staffById instanceof Map ? staffById.get(id) : staffById[id]);
  const by = new Map();
  for (const r of rows || []) {
    if (!r?.staff_id || !r.service_date || isCancelledShift(r)) continue;
    let e = by.get(r.staff_id);
    if (!e) {
      e = { staff_id: r.staff_id, dates: new Set(), days: new Set(), windows: new Map(), last: r.service_date };
      by.set(r.staff_id, e);
    }
    e.dates.add(r.service_date);
    e.days.add(weekdayOf(r.service_date));
    if (r.service_date > e.last) e.last = r.service_date;
    const a = laClock(r.shift_start);
    const b = laClock(r.shift_end);
    if (a && b) {
      const w = `${a} - ${b}`;
      e.windows.set(w, (e.windows.get(w) || 0) + 1);
    }
  }
  const out = [...by.values()].map((e) => {
    const s = get(e.staff_id);
    const windows = [...e.windows.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    return {
      staff_id: e.staff_id,
      name: staffName(s) || "Name not available",
      role: s?.role || "",
      shifts: e.dates.size,
      lastDate: e.last,
      firstShift: firstShiftById[e.staff_id] || null,
      days: WEEK_ORDER.filter((d) => e.days.has(d)).map((d) => WEEKDAYS[d]).join(", "),
      hours: windows.slice(0, 2).map(([w]) => w).join("; "),
    };
  });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function roleLabel(role) {
  if (!role) return "";
  return String(role).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * The printable roster, laid out like the CDSS LIC 500 Personnel Report (facility, number, prepared by, date; name, job title,
 * date employed, days and hours on duty, license number; signature line). It is a CRM printout from the schedule board, not the
 * state's form, and says so. "First shift here" is the earliest shift on the board, which is not always the hire date.
 */
export function buildRosterHtml({ homeName, licenseNumber, preparedBy, todayISO, window, people }) {
  const rows = (people || [])
    .map(
      (p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${esc(p.home_list_label || roleLabel(p.role))}</td><td>${esc(fmtDate(p.firstShift))}</td><td>${esc(p.days)}${p.hours ? `<br><span class="sub">${esc(p.hours)}</span>` : ""}</td><td></td></tr>`,
    )
    .join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Personnel roster - ${esc(homeName)}</title>
<style>${NO_BROWSER_HEADER_CSS}
body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#111;margin:24px}
h1{font-size:16px;margin:0 0 2px}.note{color:#555;margin:0 0 12px}
.hdr{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px;margin-bottom:12px}
.hdr div{border-bottom:1px solid #999;padding:2px 0}.hdr b{display:inline-block;min-width:120px}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #777;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#eee}.sub{color:#555}.sig{margin-top:28px;display:grid;grid-template-columns:2fr 1fr;gap:24px}
.sig div{border-top:1px solid #111;padding-top:2px}@media print{body{margin:12px}}
</style></head><body>
<h1>Personnel Report (LIC 500 layout)</h1>
<p class="note">Everyone with a shift at this home on the CRM schedule board from ${esc(fmtDate(window?.start))} to ${esc(fmtDate(window?.end))}. Printed from the CRM; check it against the state form before you submit it.</p>
<div class="hdr">
<div><b>Name of facility:</b> ${esc(homeName)}</div><div><b>Facility number:</b> ${esc(licenseNumber || "")}</div>
<div><b>Prepared by:</b> ${esc(preparedBy || "")}</div><div><b>Date:</b> ${esc(fmtDate(todayISO))}</div>
</div>
<table><thead><tr><th>#</th><th>Name</th><th>Job title</th><th>First shift here</th><th>Days and hours on duty (last 4 weeks)</th><th>License / certificate no.</th></tr></thead>
<tbody>${rows || '<tr><td colspan="6">Nobody was scheduled at this home in the last 4 weeks.</td></tr>'}</tbody></table>
<div class="sig"><div>Signature of licensee or administrator</div><div>Date</div></div>
</body></html>`;
}
