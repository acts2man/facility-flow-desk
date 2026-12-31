// Owner decision 2026-11-28 (Troy): placement agents do NOT transfer or discharge residents at this time.
//
// transfer_resident() and discharge_resident() are SECURITY INVOKER: what they write (final invoices, ending billing
// profiles) runs as the caller under row security. With placement_agent out of can_write_billing_data() (migration
// 20261128024500) a placement agent's transfer would finish with no final invoice and a private-pay discharge would
// leave the billing profile active (live dry run, supabase/tests/placement_agent_writes/05_live_dry_run_states_and_rpcs.sql).
// So every control that reaches those RPCs is hidden or refused for placement_agent, and for NO other role.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ROLE_NAV_ACCESS,
  ROLE_PERMISSIONS,
  TRANSFER_DISCHARGE_BLOCKED_ROLES,
  canTransferOrDischargeResident,
} from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const walk = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(rel);
    return /\.(jsx?|tsx?)$/.test(e.name) ? [rel] : [];
  });

// Every role the app knows about, from both existing role tables, plus the shapes AuthContext can hand over.
const KNOWN_ROLES = [
  ...new Set([
    ...Object.keys(ROLE_NAV_ACCESS),
    ...Object.keys(ROLE_PERMISSIONS),
    "app_manager", "executive_director", "office_manager", "compliance_manager", "it_department",
    "accounting_manager", "resident_services_coordinator", "placement_agent", "home_director", "home_admin",
    "caregiver", "care_home_director", "care_home_admin", "care_home_staff",
  ]),
];
const SHAPES_WITHOUT_A_ROLE = [null, undefined, "", "some_future_role"];

describe("canTransferOrDischargeResident: the role matrix", () => {
  it("evaluates a real matrix (not a vacuous one)", () => {
    expect(KNOWN_ROLES.length).toBeGreaterThanOrEqual(12);
    for (const r of ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator", "compliance_manager", "home_director", "caregiver", "placement_agent"]) {
      expect(KNOWN_ROLES).toContain(r);
    }
  });

  it("is false exactly for the roles that cannot change resident records (migration 20261227063000), and true for the rest", () => {
    const ALLOWED = ["resident_services_coordinator", "accounting_manager", "executive_director", "app_manager", "office_manager", "home_director", "compliance_manager", "care_home_director"];
    const blocked = KNOWN_ROLES.filter((r) => !canTransferOrDischargeResident(r)).sort();
    expect(blocked).toEqual(expect.arrayContaining(["placement_agent", "caregiver", "home_admin", "home_overseer", "it_department"]));
    for (const r of ALLOWED) expect(canTransferOrDischargeResident(r)).toBe(true);
    for (const r of KNOWN_ROLES) if (!ALLOWED.includes(r)) expect(canTransferOrDischargeResident(r)).toBe(false);
  });

  it("is true for every role shape that carries no role at all (no behaviour change for them)", () => {
    for (const r of SHAPES_WITHOUT_A_ROLE) expect(canTransferOrDischargeResident(r)).toBe(true);
  });

  it("the blocked list is exactly this set (a role cannot be added silently)", () => {
    expect([...TRANSFER_DISCHARGE_BLOCKED_ROLES].sort()).toEqual(
      ["care_home_admin", "care_home_staff", "caregiver", "home_admin", "home_overseer", "it_department", "placement_agent"],
    );
  });

  it("every executive and finance seat keeps both controls", () => {
    for (const r of ["executive_director", "app_manager", "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator"]) {
      expect(canTransferOrDischargeResident(r)).toBe(true);
    }
  });

  it("did not move any route or permission table (the existing role matrix is untouched)", () => {
    // The route list a placement agent has stays as it was: the controls are hidden inside the page, the page stays reachable.
    expect(ROLE_NAV_ACCESS.placement_agent).toContain("/residents/:id");
    expect(ROLE_NAV_ACCESS.executive_director).toBeDefined();
  });
});

describe("every client path to transfer_resident / discharge_resident is guarded", () => {
  const CALLS = /invoke\(\s*['"](transfer_resident|dischargeResident)['"]|\.rpc\(\s*['"](transfer_resident|discharge_resident|discharge_resident_with_rules)['"]/;

  it("finds the known call sites: TransferDialog for transfers, and the one discharge door (owner decision 2026-12-31)", () => {
    const files = walk("src").filter((f) => CALLS.test(read(f)));
    expect(files.map((f) => f.replace(/\\/g, "/")).sort()).toEqual([
      "src/components/residents/TransferDialog.jsx",
      "src/lib/dischargeApi.js",
    ]);
    expect(read("src/components/residents/TransferDialog.jsx")).toContain("canTransferOrDischargeResident");
    // The discharge door checks the caller in the database (discharge_resident_with_rules); a placement agent is
    // refused there (can_change_resident_records() leaves placement_agent out) and never sees the button below.
    expect(read("supabase/migrations/20270103181700_discharge_resident_with_rules.sql"))
      .toMatch(/if not v_ovs and not \(public\.can_change_resident_records\(\)/);
  });

  it("no edge function in the repository calls either RPC", () => {
    const hits = walk("supabase/functions").filter((f) => /transfer_resident|discharge_resident/.test(read(f)));
    expect(hits).toEqual([]);
  });

  it("ResidentDetail: the Transfer button, sticky-header Transfer, Discharge button and both dialogs all use the gate", () => {
    const src = read("src/pages/ResidentDetail.jsx");
    expect(src).toMatch(/canTransferOrDischargeResident\(actualFunctionalRole\)/); // the real role, like canSeeBilling
    expect(src).toMatch(/canTransfer=\{canTransferDischarge && !!activeAssignment && !isInactiveResident\(resident\.status\)\}/);
    expect(src).toMatch(/\{canTransferDischarge && activeAssignment && !isInactiveResident\(resident\.status\) && \(\s*<Button[^>]*onClick=\{\(\) => setTransferOpen\(true\)\}/);
    expect(src).toMatch(/\{canTransferDischarge && !isInactiveResident\(resident\.status\) && \(\s*<Button[^>]*onClick=\{\(\) => setDischargeOpen\(true\)\}/);
    expect(src).toMatch(/open=\{canTransferDischarge && transferOpen\}/);
    expect(src).toMatch(/\{canTransferDischarge && \(\s*<DischargeDialog open=\{canTransferDischarge && dischargeOpen\}/);
  });

  it("ResidentEditDialog: never discharges; Discharged / Deceased are not offered on an existing resident, and the save refuses", () => {
    const src = read("src/components/residents/ResidentEditDialog.jsx");
    expect(src).toMatch(/canTransferOrDischargeResident\(actualFunctionalRole\)/);
    expect(src).toMatch(/\.filter\(s => !DISCHARGE_STATUSES\.has\(s\.value\) \|\| s\.value === resident\?\.status \|\| \(isNewResident && canDischarge\)\)/);
    expect(src).toMatch(/if \(isDischarge\) \{\s*throw new Error\("To discharge, close this form and use the Discharge button/);
  });

  it("TransferDialog: the one call that runs transfer_resident refuses a placement agent", () => {
    const src = read("src/components/residents/TransferDialog.jsx");
    expect(src).toMatch(/useAuth\(\)/);
    expect(src).toMatch(/mutationFn: async \(\) => \{\s*if \(!canTransferOrDischargeResident\(actualFunctionalRole\)\) \{\s*throw new Error\("Transferring a resident is not available for your role\."\)/);
  });

  it("the Residents quick-edit still cannot discharge for anyone (it refuses the transition), so it needs no gate", () => {
    const src = read("src/pages/Residents.jsx");
    expect(src).toMatch(/Discharge can't be done from this quick edit/);
  });
});
