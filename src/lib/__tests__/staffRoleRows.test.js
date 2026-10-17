// ============================================================================
// A staff edit by someone who cannot see pay must not change pay.
//
// Team Leads and Home Directors open the staff edit form with the pay columns
// stripped (payRateVisibility.js), so the form holds blanks. The old save sent
// those blanks on every role row, and the upsert wrote NULL over every role's
// rate, rate type, frequency, first cycle date and payout date.
//
// These tests run the save plan against an in-memory staff_role_assignment
// that behaves like PostgREST's upsert: INSERT a new key, UPDATE only the
// columns the payload names on an existing key.
// ============================================================================
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { planRoleAssignmentSave, ROLE_PAY_FIELDS } from "@/lib/staffRoleRows";
import { setPayRateVisibility, stripPayList } from "@/lib/payRateVisibility";

const STAFF = "staff-1";
const H6 = "home-6", H14 = "home-14", H23 = "home-23";

const PAY = {
  pay_rate: 170,
  pay_rate_type: "daily",
  pay_frequency: "biweekly",
  pay_cycle_start_date: "2026-01-04",
  pay_one_time_date: null,
};
const LICENSEE_PAY = {
  pay_rate: 3000,
  pay_rate_type: "monthly",
  pay_frequency: "one_time",
  pay_cycle_start_date: null,
  pay_one_time_date: "2026-11-01",
};

// ── a tiny staff_role_assignment with PostgREST upsert semantics ────────────
let table;
const key = (r) => `${r.staff_id}|${r.facility_id}|${r.staff_role}`;
let seq = 0;
function seed(rows) {
  table = new Map();
  for (const r of rows) {
    const row = { id: `sra-${++seq}`, ...Object.fromEntries(ROLE_PAY_FIELDS.map(f => [f, null])), ...r };
    table.set(key(row), row);
  }
}
function upsert(rows) {
  for (const r of rows) {
    const k = key(r);
    if (table.has(k)) table.set(k, { ...table.get(k), ...r }); // UPDATE SET only named columns
    else table.set(k, { id: `sra-${++seq}`, ...Object.fromEntries(ROLE_PAY_FIELDS.map(f => [f, null])), ...r });
  }
}
function remove(rows) {
  for (const r of rows) for (const [k, v] of table) if (v.id === r.id) table.delete(k);
}
const rowAt = (fid, role) => table.get(`${STAFF}|${fid}|${role}`);
const payOf = (row) => Object.fromEntries(ROLE_PAY_FIELDS.map(f => [f, row[f]]));

// Build the form's role groups from what the viewer actually fetched — the
// same rule StaffFormDialog's seeding effect uses (primary row's pay, else
// the first row's; missing column → "").
function groupsFrom(fetched) {
  const byRole = {};
  for (const r of fetched) (byRole[r.staff_role] ||= []).push(r);
  return Object.entries(byRole).map(([role, rows]) => {
    const src = rows.find(x => x.is_primary) || rows[0];
    return {
      staff_role: role,
      facility_ids: rows.map(x => x.facility_id),
      is_primary: rows.some(x => x.is_primary),
      ...Object.fromEntries(ROLE_PAY_FIELDS.map(f => [f, src?.[f] ?? ""])),
    };
  });
}

// One save, the way the dialog runs it: plan → upsert → delete.
function save({ groups, loadedRows, includePay }) {
  const primaryGroup = groups.find(g => g.is_primary && g.facility_ids.length) || groups[0];
  const { upserts, deletes } = planRoleAssignmentSave({
    roleGroups: groups,
    staffId: STAFF,
    primaryGroup,
    primaryFacilityId: primaryGroup?.facility_ids?.[0] || null,
    loadedRows,
    includePay,
  });
  if (upserts.length) upsert(upserts);
  remove(deletes);
  return { upserts, deletes };
}

beforeEach(() => {
  seed([
    { staff_id: STAFF, facility_id: H6, staff_role: "caregiver", is_primary: true, status: "active", ...PAY },
    { staff_id: STAFF, facility_id: H23, staff_role: "caregiver", is_primary: false, status: "active", ...PAY },
    { staff_id: STAFF, facility_id: H6, staff_role: "licensee", is_primary: false, status: "active", ...LICENSEE_PAY },
  ]);
});

describe("(a) a viewer WITHOUT pay visibility saves a staff edit", () => {
  // What a Team Lead / Home Director actually receives from the data layer.
  const fetchAsNonPayroll = () => {
    setPayRateVisibility(false);
    try { return stripPayList("staff_role_assignment", [...table.values()]); }
    finally { setPayRateVisibility(false); }
  };

  it("receives no pay columns, so the form holds blanks", () => {
    const fetched = fetchAsNonPayroll();
    for (const r of fetched) for (const f of ROLE_PAY_FIELDS) expect(f in r).toBe(false);
    for (const g of groupsFrom(fetched)) for (const f of ROLE_PAY_FIELDS) expect(g[f]).toBe("");
  });

  it("sends no pay column on any row", () => {
    const fetched = fetchAsNonPayroll();
    const { upserts } = save({ groups: groupsFrom(fetched), loadedRows: fetched, includePay: false });
    expect(upserts.length).toBe(3);
    for (const r of upserts) for (const f of ROLE_PAY_FIELDS) expect(r).not.toHaveProperty(f);
  });

  it("an unchanged re-save leaves every pay field exactly as it was", () => {
    const fetched = fetchAsNonPayroll();
    save({ groups: groupsFrom(fetched), loadedRows: fetched, includePay: false });
    expect(payOf(rowAt(H6, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H23, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
  });

  it("adding a home keeps every existing row's pay; the new row only gets the defaults", () => {
    const fetched = fetchAsNonPayroll();
    const groups = groupsFrom(fetched);
    groups.find(g => g.staff_role === "caregiver").facility_ids.push(H14);
    const before = { id6: rowAt(H6, "caregiver").id, id23: rowAt(H23, "caregiver").id };
    save({ groups, loadedRows: fetched, includePay: false });
    // updated in place, not deleted and recreated
    expect(rowAt(H6, "caregiver").id).toBe(before.id6);
    expect(rowAt(H23, "caregiver").id).toBe(before.id23);
    expect(payOf(rowAt(H6, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H23, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
    expect(rowAt(H14, "caregiver")).toBeTruthy();
    for (const f of ROLE_PAY_FIELDS) expect(rowAt(H14, "caregiver")[f]).toBeNull();
  });

  it("removing a home deletes only that row and keeps the rest of the pay", () => {
    const fetched = fetchAsNonPayroll();
    const groups = groupsFrom(fetched);
    const cg = groups.find(g => g.staff_role === "caregiver");
    cg.facility_ids = cg.facility_ids.filter(f => f !== H23);
    const { deletes } = save({ groups, loadedRows: fetched, includePay: false });
    expect(deletes.map(d => d.facility_id)).toEqual([H23]);
    expect(rowAt(H23, "caregiver")).toBeUndefined();
    expect(payOf(rowAt(H6, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
  });

  it("adding and removing homes in the same save still changes no pay", () => {
    const fetched = fetchAsNonPayroll();
    const groups = groupsFrom(fetched);
    const cg = groups.find(g => g.staff_role === "caregiver");
    cg.facility_ids = [H6, H14]; // drop 23, add 14
    groups.find(g => g.staff_role === "licensee").facility_ids.push(H23);
    save({ groups, loadedRows: fetched, includePay: false });
    expect(payOf(rowAt(H6, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
    expect(rowAt(H23, "caregiver")).toBeUndefined();
  });

  it("the OLD behaviour (pay sent from a stripped form) is what blanked the pay", () => {
    // Guard on the test itself: with includePay forced on, the blanks win.
    const fetched = fetchAsNonPayroll();
    save({ groups: groupsFrom(fetched), loadedRows: fetched, includePay: true });
    expect(rowAt(H6, "caregiver").pay_rate).toBeNull();
  });
});

describe("(b) a payroll viewer can still edit pay", () => {
  const fetchAsPayroll = () => {
    setPayRateVisibility(true);
    try { return stripPayList("staff_role_assignment", [...table.values()]); }
    finally { setPayRateVisibility(false); }
  };

  it("receives the pay and an unchanged save writes the same pay back", () => {
    const fetched = fetchAsPayroll();
    expect(fetched.find(r => r.staff_role === "caregiver").pay_rate).toBe(170);
    const { upserts } = save({ groups: groupsFrom(fetched), loadedRows: fetched, includePay: true });
    for (const r of upserts) for (const f of ROLE_PAY_FIELDS) expect(r).toHaveProperty(f);
    expect(payOf(rowAt(H6, "caregiver"))).toEqual(PAY);
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
  });

  it("a changed rate is written to every home row for that role", () => {
    const fetched = fetchAsPayroll();
    const groups = groupsFrom(fetched);
    Object.assign(groups.find(g => g.staff_role === "caregiver"), { pay_rate: 185, pay_frequency: "semimonthly", pay_cycle_start_date: "" });
    save({ groups, loadedRows: fetched, includePay: true });
    for (const fid of [H6, H23]) {
      expect(rowAt(fid, "caregiver").pay_rate).toBe(185);
      expect(rowAt(fid, "caregiver").pay_frequency).toBe("semimonthly");
      expect(rowAt(fid, "caregiver").pay_cycle_start_date).toBeNull();
    }
    expect(payOf(rowAt(H6, "licensee"))).toEqual(LICENSEE_PAY);
  });

  it("a newly added home gets the role's pay, as before", () => {
    const fetched = fetchAsPayroll();
    const groups = groupsFrom(fetched);
    groups.find(g => g.staff_role === "caregiver").facility_ids.push(H14);
    save({ groups, loadedRows: fetched, includePay: true });
    expect(payOf(rowAt(H14, "caregiver"))).toEqual(PAY);
  });

  it("a payroll viewer can clear a rate on purpose", () => {
    const fetched = fetchAsPayroll();
    const groups = groupsFrom(fetched);
    groups.find(g => g.staff_role === "licensee").pay_rate = "";
    save({ groups, loadedRows: fetched, includePay: true });
    expect(rowAt(H6, "licensee").pay_rate).toBeNull();
  });
});

describe("StaffFormDialog is wired to the plan", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/components/workforce/StaffFormDialog.jsx"), "utf8");
  it("passes includePay from the payroll check, and builds no role row itself", () => {
    expect(src).toMatch(/planRoleAssignmentSave\(\{[\s\S]*?includePay:\s*showPayroll/);
    expect(src).toMatch(/const showPayroll = canAccessPayroll\(functionalRole\)/);
    // the only pay_rate the dialog may name is in seeding / the payroll-only inputs
    expect(src).not.toMatch(/pay_rate:\s*g\.pay_rate/);
  });
});
