// LIC 602 / 603A / 625 on the walkthrough read their dates from the CRM (owner rule 2026-12-18).
// The overseer does not stop to fix a form during the walkthrough: a form the CRM shows as expired starts already marked
// "Out of date", and Submit turns it into a task that says to renew it in the resident's Compliance tab (Renew + Upload, which
// asks for the new date; walkthrough_submit, migration 20261218163500). Each of the three gets 2 weeks (a 602 needs a doctor's appointment).
// Pure functions, no React, no network. The read is in walkthroughFormDatesApi.js.

/** The walkthrough item code -> the CRM table its date lives in (the same tables the Compliance tab writes). */
export const FORM_DATE_TABLES = {
  "F01-602": "lic602_record",
  "F01-603A": "lic603_record",
  "F01-625": "lic625_record",
};
export const DATED_FORM_CODES = Object.keys(FORM_DATE_TABLES);
export const isDatedForm = (item) => Object.prototype.hasOwnProperty.call(FORM_DATE_TABLES, String(item?.code || ""));

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymdOf = (v) => (YMD.test(String(v || "").slice(0, 10)) ? String(v).slice(0, 10) : null);

/**
 * The newest record per resident (by created_at, the same "latest" the Compliance tab shows) -> its expiration date.
 * rows: [{ resident_id, expiration_date, created_at }]. Returns { [residentId]: "YYYY-MM-DD" | null }.
 */
export function latestExpiry(rows) {
  const best = {};
  for (const r of rows || []) {
    if (!r || !r.resident_id) continue;
    const cur = best[r.resident_id];
    if (!cur || String(r.created_at || "") > String(cur.created_at || "")) best[r.resident_id] = r;
  }
  const out = {};
  for (const [id, r] of Object.entries(best)) out[id] = ymdOf(r.expiration_date);
  return out;
}

/**
 * Dates by name, the way the walkthrough rows are keyed: { [code]: { [name]: "YYYY-MM-DD" | null } }.
 * residents: [{ id, name }] (the home's roster). byTable: { lic602_record: { [residentId]: ymd } , ... }.
 * A name two residents share is left out: the row could be either person, so nothing is guessed.
 */
export function datesByName(residents, byTable) {
  const count = {};
  for (const r of residents || []) { const n = String(r?.name || "").trim(); if (n) count[n] = (count[n] || 0) + 1; }
  const out = {};
  for (const code of DATED_FORM_CODES) {
    const table = (byTable || {})[FORM_DATE_TABLES[code]] || {};
    const m = {};
    for (const r of residents || []) {
      const n = String(r?.name || "").trim();
      if (!n || count[n] !== 1) continue;
      m[n] = Object.prototype.hasOwnProperty.call(table, r.id) ? table[r.id] : null;
    }
    out[code] = m;
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
/** Expired = the date is before today (a form that expires today is still good today). */
export const isExpired = (ymd, todayYmd) => !!ymdOf(ymd) && !!ymdOf(todayYmd) && ymd < todayYmd;

/** The line on the form's sheet: what the CRM says. */
export function crmDateText(ymd, todayYmd) {
  if (!ymdOf(ymd)) return "No expiration date in the CRM.";
  return isExpired(ymd, todayYmd) ? `Expired in the CRM on ${fmtDate(ymd)}.` : `In the CRM: expires ${fmtDate(ymd)}.`;
}

/** The CRM line for one resident's form, or null (not a dated form, no name, or the dates were not read / the name is shared). */
export function crmLineFor(item, name, dates, todayYmd) {
  if (!name || !dates || !isDatedForm(item)) return null;
  const m = dates[item.code] || {};
  return Object.prototype.hasOwnProperty.call(m, name) ? crmDateText(m[name], todayYmd) : null;
}

/**
 * The answers a dated form item starts with: { [name]: patch } for every resident whose form the CRM shows as expired.
 * Nobody else gets a patch (she still checks the binder for them).
 */
export function expiredPatches(item, dates, todayYmd) {
  if (!isDatedForm(item)) return {};
  const m = (dates || {})[item.code] || {};
  const out = {};
  for (const [name, ymd] of Object.entries(m)) {
    // No note: a resident's note is the ONE box on her panel. The CRM line on the row says the date, and the task says where to renew.
    if (isExpired(ymd, todayYmd)) out[name] = { status: "not_met", form_issue: "out_of_date" };
  }
  return out;
}

/**
 * 602, 603A and 625 (owner rule 2026-12-18, a 602 needs a doctor's appointment): the task is due the first Thursday at least 2 weeks
 * out, which is the Thursday 2 weeks after a Monday walkthrough. She can still move it one week herself (task_extension_submit).
 */
export const LONG_DUE_CODES = ["F01-602", "F01-603A", "F01-625"];
export function twoWeekThursday(todayYmd) {
  const [y, m, d] = String(todayYmd).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 14));
  while (dt.getUTCDay() !== 4) dt.setUTCDate(dt.getUTCDate() + 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
/** The due date a finding starts on before she picks one: 2 weeks out for a 602 / 603A / 625, otherwise none (the list's day). */
export function startingDue(code, todayYmd) {
  return todayYmd && LONG_DUE_CODES.includes(String(code || "")) ? twoWeekThursday(todayYmd) : null;
}
