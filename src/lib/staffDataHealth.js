// ============================================================================
// Staff Data Health — read-only loader.
//
// Powers /staff-data-health: one row per staff member showing which
// contact / pay-setup / scheduling facts are on file, so an admin can spot and
// fix gaps without running SQL.
//
// ── PAY-AMOUNT SAFETY (non-negotiable) ──────────────────────────────────────
// This page must be usable by Team Leads (compliance_manager) and Home
// Directors, who are NOT in the pay-rate tier (canViewPayRates). It must NEVER
// reveal a pay AMOUNT to anyone. Two mechanisms guarantee that:
//   1. We NEVER select a `pay_rate` value. Pay-rate PRESENCE is derived from
//      id-only queries with a server-side `pay_rate is not null` predicate, so
//      the dollar figure never leaves Postgres:
//        supabase.from('staff').select('id').not('pay_rate','is',null)
//      (same on staff_role_assignment, where per-role pay now lives).
//   2. The row objects this module returns carry booleans only — `payRate:
//      true|false` — never a number. The page renders "Set" / "MISSING".
//
// ── EMAIL: PRESENCE vs DELIVERABILITY ───────────────────────────────────────
// The Email column used to answer "is contact_email filled in?", which reported
// a green check for an address Resend has permanently suppressed. It now answers
// "can we actually reach this person?", and rows carry THREE extra fields
// (emailBouncing / emailBounceReason / emailBouncedAt) so the page can show
// "Email bouncing" as a state distinct from "No email" — different problem,
// different fix. See supabase/migrations/20260803000000_email_bounce_handling.sql.
//
// `payment_method` is a text enum (direct_deposit / live_check), NOT a wage, and
// is explicitly in scope to display. payRateVisibility.js strips it from the
// shared staff read for non-payroll roles, so we fetch it with a scoped
// `select('id,payment_method')` via the raw client instead of the entity layer.
//
// This module WRITES NOTHING.
// ============================================================================
import { supabase } from "@/lib/supabaseClient";
import { base44 } from "@/api/base44Client";
import { todayLA } from "@/lib/dateLA";
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

// Human labels for the stored staff.payment_method codes (mirrors StaffDetail).
export const PAYMENT_METHOD_LABELS = {
  direct_deposit: "Direct deposit",
  live_check: "Live check",
};
export const PAYMENT_METHOD_NOT_SET = "Not set";

// Shift a 'YYYY-MM-DD' calendar date by whole days, staying on the calendar
// (no timezone drift). Deliberately avoids `.toISOString().slice(0,10)` — that
// yields the UTC date and is ESLint-blocked (see CLAUDE.md §3.10). The base date
// comes from todayLA(), so this stays Pacific-faithful.
function shiftDate(iso, deltaDays) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

// Fetch every row of a PostgREST query in <=1000-row pages (PostgREST caps at
// 1000). Mirrors fetchAll() in schedulingData.js so large tables (a year of
// schedule_assignment rows) are never silently truncated.
async function fetchAll(build) {
  const PAGE = 1000;
  let from = 0;
  const out = [];
  for (;;) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

// vendor.ach_account_last4 is jsonb — treat any non-empty array/object/scalar as
// "on file". We only ever look at PRESENCE, never the digits.
function achOnFile(vendor) {
  const a = vendor?.ach_account_last4;
  if (!a) return false;
  if (Array.isArray(a)) return a.length > 0;
  if (typeof a === "object") return Object.keys(a).length > 0;
  return true;
}

/**
 * Load the full Staff Data Health dataset.
 *
 * @returns {Promise<{ today: string, rows: object[] }>} rows are one-per-staff,
 *   each carrying only booleans/labels/counts — never a pay amount.
 */
export async function loadStaffDataHealth() {
  const today = todayLA();
  const start30 = shiftDate(today, -30);
  const start365 = shiftDate(today, -365);

  const [
    staffRows,
    facilities,
    vendors,
    users,
    payRateStaffIdRows,     // staff ids with a staff-level pay_rate set
    payRateRoleRows,        // staff_ids with any per-role pay_rate set
    paymentMethodRows,      // {id, payment_method} — scoped, no wage columns
    schedRows,              // {staff_id, service_date} within the last 365d + future
    bouncingRows,           // staff whose address is known-bouncing (usually 0-few)
  ] = await Promise.all([
    // Base facts (names/status/role/facility/contact) via the entity layer, the
    // same source Staff.jsx uses. Any pay columns it may carry are ignored — we
    // never read a pay_rate value off these rows.
    base44.entities.Staff.list(),
    base44.entities.Facility.list(),
    base44.entities.Vendor.list(),
    base44.entities.User.list(), // user_profile
    // PRESENCE-only pay queries: select id alone, filter server-side. The amount
    // never crosses the wire, so this is safe for Team Leads / Home Directors.
    fetchAll(() => filterHasPayRate(supabase.from(readTableFor("staff")).select("id"))),
    fetchAll(() => filterHasPayRate(supabase.from(readTableFor("staff_role_assignment")).select("staff_id"))),
    fetchAll(() => supabase.from(readTableFor("staff")).select(readTableFor("staff") === "staff" ? "id,payment_method" : "id,has_payment_method"))
      // A pay seat reads the real column; every other seat reads the yes/no flag and never the method itself.
      .then((rows) => (readTableFor("staff") === "staff" ? rows : rows.map((r) => ({ id: r.id, payment_method: r.has_payment_method ? "set" : null })))),
    fetchAll(() => supabase.from("schedule_assignment").select("staff_id,service_date").gte("service_date", start365)),
    // Email DELIVERABILITY, kept separate from the base staff read so the page
    // never depends on the entity layer carrying these columns. Set by the
    // resend-inbound webhook on a hard bounce or spam complaint; cleared by a DB
    // trigger the moment contact_email is edited. "Has an address" and "mail
    // actually reaches them" are different facts and this page must show both —
    // an address that bounces looked perfectly healthy here until now. Filtered
    // server-side to the bouncing rows only, so this stays a handful of rows.
    fetchAll(() => supabase
      .from(readTableFor("staff"))
      .select("id,email_bounced_at,email_bounce_reason,email_bounce_detail")
      .not("email_bounced_at", "is", null)),
  ]);

  // id → bounce facts. Only bouncing staff are in this map, so a plain lookup
  // miss means "reachable as far as we know".
  const bounceByStaff = Object.fromEntries(
    (bouncingRows || []).map((r) => [r.id, r]),
  );

  const facById = Object.fromEntries((facilities || []).map((f) => [f.id, f]));

  // First linked vendor per staff member (ACH + W-9 live on the vendor row).
  const vendorByStaff = {};
  for (const v of vendors || []) {
    if (v.staff_id && !vendorByStaff[v.staff_id]) vendorByStaff[v.staff_id] = v;
  }

  // CRM login = a user_profile whose email matches the staff contact_email.
  const loginEmails = new Set(
    (users || []).map((u) => (u.email || "").trim().toLowerCase()).filter(Boolean),
  );

  const payRateSet = new Set([
    ...payRateStaffIdRows.map((r) => r.id),
    ...payRateRoleRows.map((r) => r.staff_id),
  ]);

  const methodByStaff = Object.fromEntries(
    paymentMethodRows.map((r) => [r.id, r.payment_method || null]),
  );

  // Trailing-30-day shift count and most-recent service_date per staff.
  const shifts30 = {};
  const lastScheduled = {};
  for (const r of schedRows) {
    const sid = r.staff_id;
    const d = r.service_date;
    if (!sid || !d) continue;
    if (d >= start30 && d <= today) shifts30[sid] = (shifts30[sid] || 0) + 1;
    if (!lastScheduled[sid] || d > lastScheduled[sid]) lastScheduled[sid] = d;
  }

  const rows = (staffRows || []).map((s) => {
    const vendor = vendorByStaff[s.id];
    const hasAddress = nonEmpty(s.contact_email);
    const bounce = bounceByStaff[s.id] || null;
    const emailBouncing = hasAddress && !!bounce;
    // `email` is the DELIVERABILITY answer, not the presence answer: an address
    // that bounces is not "on file" in any sense that matters, so it must never
    // render a green check. The page distinguishes the two states (MISSING vs
    // BOUNCING) using emailBouncing below.
    const email = hasAddress && !emailBouncing;
    const phone = nonEmpty(s.contact_phone);
    const payRate = payRateSet.has(s.id);
    const ach = achOnFile(vendor);
    const w9 = !!(vendor && (vendor.w9_received_at || vendor.w9_url));
    // A CRM login is about the account existing, not about mail reaching them —
    // key it off the address being present, so a bouncing address doesn't
    // spuriously report the login as missing too.
    const crmLogin = hasAddress && loginEmails.has(s.contact_email.trim().toLowerCase());
    const method = methodByStaff[s.id] || null;
    const fac = s.assigned_facility_id ? facById[s.assigned_facility_id] : null;

    // The six green-check / red-MISSING indicator columns. Payment Method is a
    // value column (not a check), so it is deliberately NOT part of this set.
    const missingCount = [email, phone, payRate, ach, w9, crmLogin].filter((x) => !x).length;

    return {
      id: s.id,
      name: `${s.first_name || ""} ${s.last_name || ""}`.trim() || "—",
      facilityId: s.assigned_facility_id || null,
      home: fac ? fac.name : "—",
      status: s.status || "—",
      // email === false covers BOTH "no address" and "address is bouncing"; the
      // three fields below say which, so the page can render a distinct state.
      email,
      emailAddress: s.contact_email || null,
      emailBouncing,
      emailBounceReason: bounce?.email_bounce_reason || null,
      emailBounceDetail: bounce?.email_bounce_detail || null,
      emailBouncedAt: bounce?.email_bounced_at || null,
      phone,
      payRate,
      paymentMethod: method, // stored code or null
      paymentMethodLabel: method
        ? PAYMENT_METHOD_LABELS[method] || method
        : PAYMENT_METHOD_NOT_SET,
      ach,
      w9,
      crmLogin,
      shifts30: shifts30[s.id] || 0,
      lastScheduled: lastScheduled[s.id] || null,
      missingCount,
    };
  });

  return { today, rows };
}
