// facility_lease (migration 20261212191500_facility_lease_role_gate): the open policy (any signed-in login, every command) is replaced by
// four per-command policies behind two gate functions. This pins (1) the migration's safety properties, (2) that the rollback restores
// exactly the live policy, (3) that the client role lists are the SQL twins, (4) who keeps / loses what on the care-home Lease tab,
// (5) that the proof files are wired to the committed files and that the tab is the table's only writer.
// Reads files and calls permissions.js only; no database. The behaviour itself is proved by scripts/verify-facility-lease-role-gate-sql.sh.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ROLE_NAV_ACCESS, FACILITY_LEASE_READ_ROLES, FACILITY_LEASE_WRITE_ROLES,
  canViewFacilityLease, canWriteFacilityLease, canViewFacilityOpsRecords, canViewOperationsTab, canAccess,
} from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const SUFFIX = "_facility_lease_role_gate.sql";
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(SUFFIX));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const noComments = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const MIG = read("supabase/migrations", MIG_FILE);
const STMTS = noComments(MIG);
const RB_FILE = MIG_FILE.replace(SUFFIX, "_rollback" + SUFFIX);
const RB = read("supabase/rollbacks", RB_FILE);
const RB_STMTS = noComments(RB);
const FIXTURE = read("supabase/tests/facility_lease_role_gate/00_fixture.sql");
const PROOF = read("supabase/tests/facility_lease_role_gate/01_proof.sql");
const SCRIPT = read("scripts/verify-facility-lease-role-gate-sql.sh");

// The tab ids, read from the component source (importing it would pull the browser-only UI into this file-level test).
const OPERATIONS_TABS = [...fs.readFileSync(path.join(ROOT, "src/components/carehome/operations/OperationsTab.jsx"), "utf8")
  .matchAll(/\{ id: "([a-z]+)",\s+label:/g)].map((m) => ({ id: m[1] }));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "__tests__") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("migration identity", () => {
  it("is stamped after the live ledger max (20261212191000) and below the bucket stack (20261212194700)", () => {
    expect(MIG_FILE.slice(0, 14) > "20261212191000").toBe(true);
    expect(MIG_FILE.slice(0, 14) < "20261212194700").toBe(true);
  });
  it("shares its 14-digit version with no other migration", () => {
    const v = MIG_FILE.slice(0, 14);
    expect(fs.readdirSync(path.join(ROOT, "supabase/migrations")).filter((f) => f.startsWith(v + "_"))).toEqual([MIG_FILE]);
  });
  it("has a one-step rollback outside the migrations folder, with the same stamp", () => {
    expect(RB).toMatch(/NOT in supabase\/migrations on purpose/);
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations", RB_FILE))).toBe(false);
  });
  it("asks for an independent reviewer and never opens or closes a transaction itself", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEWER/);
    expect(STMTS).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
  });
  it("tells PostgREST to reload its schema", () => {
    expect(STMTS).toMatch(/notify pgrst, 'reload schema';/);
    expect(RB_STMTS).toMatch(/notify pgrst, 'reload schema';/);
  });
});

describe("the migration", () => {
  it("creates exactly one policy per command, each TO authenticated", () => {
    for (const cmd of ["select", "insert", "update", "delete"]) {
      expect(STMTS).toMatch(new RegExp(`create policy facility_lease_${cmd}_(readers|writers) on public\\.facility_lease\\s+for ${cmd} to authenticated`));
    }
    expect((STMTS.match(/create policy /g) || []).length).toBe(4);
  });
  it("SELECT uses the READ gate; INSERT / UPDATE / DELETE use the WRITE gate (USING and WITH CHECK)", () => {
    expect(STMTS).toMatch(/for select to authenticated\s+using \(\(select public\.can_read_facility_lease\(\)\)\)/);
    expect(STMTS).toMatch(/for insert to authenticated\s+with check \(\(select public\.can_write_facility_lease\(\)\)\)/);
    expect(STMTS).toMatch(/for update to authenticated\s+using \(\(select public\.can_write_facility_lease\(\)\)\)\s+with check \(\(select public\.can_write_facility_lease\(\)\)\)/);
    expect(STMTS).toMatch(/for delete to authenticated\s+using \(\(select public\.can_write_facility_lease\(\)\)\)/);
  });
  it("never writes a literal-true predicate, an FOR ALL policy, or a grant to anon / public on the table", () => {
    expect(STMTS).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(STMTS).not.toMatch(/with check\s*\(\s*true\s*\)/i);
    expect(STMTS).not.toMatch(/for all/i);
    expect(STMTS).not.toMatch(/grant [^;]*\bon (table )?public\.facility_lease\b/i);
  });
  it("drops the old open policy and keeps row security on", () => {
    expect(STMTS).toMatch(/drop policy if exists facility_lease_authenticated_all on public\.facility_lease;/);
    expect(STMTS).toMatch(/alter table public\.facility_lease enable row level security;/);
  });
  it("does not change can_run_payout(), the table's columns, grants, indexes or trigger", () => {
    expect(STMTS).not.toMatch(/create (or replace )?function public\.can_run_payout/i);
    expect(STMTS).not.toMatch(/alter table public\.facility_lease (add|drop|alter|rename)/i);
    expect(STMTS).not.toMatch(/\b(create|drop) (unique )?(index|trigger)\b/i);
    expect(STMTS).not.toMatch(/truncate|delete from|drop table/i);
  });
  it("both gates are SECURITY DEFINER with a fixed search_path, PUBLIC and anon revoked, authenticated + service_role granted", () => {
    for (const fn of ["can_read_facility_lease", "can_write_facility_lease"]) {
      expect(STMTS).toMatch(new RegExp(`create or replace function public\\.${fn}\\(\\)[\\s\\S]*?security definer\\s+set search_path = public, pg_temp`));
      expect(STMTS).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(\\)\\s+from public, anon;`));
      expect(STMTS).toMatch(new RegExp(`grant execute on function public\\.${fn}\\(\\)\\s+to authenticated, service_role;`));
    }
  });
  it("the WRITE gate is can_run_payout() AND an active login; the READ gate adds the two read-only seats on the PRIMARY role", () => {
    expect(STMTS).toMatch(/select public\.can_run_payout\(\)\s+and exists \(\s+select 1 from public\.user_profile up\s+where up\.id = auth\.uid\(\) and coalesce\(up\.is_active, false\)/);
    expect(STMTS).toMatch(/select public\.can_write_facility_lease\(\)\s+or exists \([\s\S]*?coalesce\(up\.is_active, false\)[\s\S]*?public\.normalize_role\(fa\.assigned_role\) in \('accounting_manager', 'resident_services_coordinator'\)/);
    // additional_roles must not widen the read-only seats
    expect(STMTS).not.toMatch(/_has_functional_role/);
    expect(STMTS).not.toMatch(/additional_roles/);
  });
  it("carries a self-check that fails the migration if a policy is open or a gate is callable signed out", () => {
    expect(STMTS).toMatch(/self-check failed/);
    expect(STMTS).toMatch(/has_function_privilege\('anon'/);
  });
  it("names its follow-ups in the header (parent facility cascade, lease documents, column exposure) and the date it was measured", () => {
    expect(MIG).toMatch(/ON DELETE CASCADE/);
    expect(MIG).toMatch(/facility_document rows with entity_type 'lease'/);
    expect(MIG).toMatch(/Row security is row-level/);
    expect(MIG).toMatch(/read from live 2026-12-02/);
  });
});

describe("the rollback restores exactly the live policy", () => {
  it("recreates facility_lease_authenticated_all as PERMISSIVE FOR ALL TO authenticated USING (true) WITH CHECK (true)", () => {
    expect(RB_STMTS).toMatch(/create policy facility_lease_authenticated_all on public\.facility_lease\s+as permissive for all to authenticated using \(true\) with check \(true\);/);
  });
  it("drops the four new policies BEFORE the two functions they call, and the functions last", () => {
    const iPolicy = RB_STMTS.indexOf("drop policy if exists facility_lease_select_readers");
    const iFn = RB_STMTS.indexOf("drop function if exists public.can_read_facility_lease()");
    expect(iPolicy).toBeGreaterThanOrEqual(0);
    expect(iFn).toBeGreaterThan(iPolicy);
    for (const n of ["select_readers", "insert_writers", "update_writers", "delete_writers"]) {
      expect(RB_STMTS).toMatch(new RegExp(`drop policy if exists facility_lease_${n}\\s+on public\\.facility_lease;`));
    }
    expect(RB_STMTS).toContain("drop function if exists public.can_write_facility_lease();");
  });
});

describe("the proof files are wired to the committed files", () => {
  it("the script reads the committed migration and rollback, and rejects broken copies built from them", () => {
    expect(SCRIPT).toContain(MIG_FILE);
    expect(SCRIPT).toContain(RB_FILE);
    expect(SCRIPT).toMatch(/for the proof to have teeth|broken copies/i);
    expect((SCRIPT.match(/^mutate /gm) || []).length).toBeGreaterThanOrEqual(7);
  });
  it("the fixture asserts the live body hashes of the three REAL gate functions", () => {
    for (const md5 of ["89df9c8374026f5cf0fda7a3222867fc", "4285d2d96bb143ce8206fd46422a12a9", "0814f50865b7ddc49f75285706001e9c"]) {
      expect(FIXTURE).toContain(md5);
      expect(PROOF).toContain(md5);
    }
  });
  it("the proof covers every required seat, all four commands, the rollback and the re-apply", () => {
    for (const seat of ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator",
      "compliance_manager", "placement_agent", "home_director"]) {
      expect(FIXTURE).toContain(`'${seat}'`);
    }
    expect(FIXTURE).toMatch(/NO functional role/);
    expect(FIXTURE).toMatch(/INACTIVE/);
    for (const op of ["'sel'", "'ins'", "'upd'", "'del'"]) expect(PROOF).toContain(op);
    for (const stage of ["1 BEFORE", "2 AFTER", "3 AFTER x2", "4 ROLLED BACK", "6 RE-APPLIED"]) expect(PROOF).toContain(stage);
  });
});

describe("the client role lists are the SQL twins", () => {
  it("WRITE = the three can_run_payout() seats (the live body is asserted by md5 in the proof)", () => {
    expect([...FACILITY_LEASE_WRITE_ROLES].sort()).toEqual(["app_manager", "executive_director", "office_manager"]);
  });
  it("READ = write seats + accounting_manager + resident_services_coordinator, and the migration's read-only list says the same", () => {
    expect([...FACILITY_LEASE_READ_ROLES].sort()).toEqual([
      "accounting_manager", "app_manager", "executive_director", "office_manager", "resident_services_coordinator",
    ]);
    const m = STMTS.match(/normalize_role\(fa\.assigned_role\) in \(([^)]*)\)/);
    const sqlReadOnly = m[1].split(",").map((x) => x.trim().replace(/'/g, "")).sort();
    const jsReadOnly = [...FACILITY_LEASE_READ_ROLES].filter((r) => !FACILITY_LEASE_WRITE_ROLES.has(r)).sort();
    expect(sqlReadOnly).toEqual(jsReadOnly);
  });
  it("every writer can read", () => {
    for (const r of FACILITY_LEASE_WRITE_ROLES) expect(canViewFacilityLease(r)).toBe(true);
  });
});

// Every role the app knows, plus the shapes with no role.
const ROLES = [...new Set([
  ...Object.keys(ROLE_NAV_ACCESS),
  "app_manager", "executive_director", "office_manager", "compliance_manager", "accounting_manager",
  "resident_services_coordinator", "placement_agent", "home_director", "home_admin", "caregiver", "it_department",
])];
const NOBODY = [null, undefined, "", "not_a_role"];

describe("who sees the Lease tab and who can change it", () => {
  const expected = {
    app_manager: ["tab", "write"], executive_director: ["tab", "write"], office_manager: ["tab", "write"],
    accounting_manager: ["tab", "read-only"], resident_services_coordinator: ["tab", "read-only"],
  };
  it("matrix, for every known role", () => {
    for (const r of ROLES) {
      const [tab, mode] = expected[r] || ["no tab", "none"];
      expect([canViewOperationsTab("lease", r) ? "tab" : "no tab", canWriteFacilityLease(r) ? "write" : canViewFacilityLease(r) ? "read-only" : "none"],
        r).toEqual([tab, mode]);
    }
  });
  it("a login with no role, an unknown role or no value sees nothing and writes nothing", () => {
    for (const r of NOBODY) {
      expect(canViewFacilityLease(r)).toBe(false);
      expect(canWriteFacilityLease(r)).toBe(false);
      expect(canViewOperationsTab("lease", r)).toBe(false);
    }
  });
  it("the blanket-access seats that are NOT lease seats lose the tab: compliance_manager (Team Lead), home_director, placement_agent", () => {
    for (const r of ["compliance_manager", "home_director", "placement_agent", "home_admin", "caregiver", "it_department"]) {
      expect(canViewOperationsTab("lease", r), r).toBe(false);
    }
  });
  it("every OTHER operations sub-tab is unchanged for every role (the licensing tabs still follow their own rule)", () => {
    for (const t of OPERATIONS_TABS.filter((x) => x.id !== "lease")) {
      for (const r of [...ROLES, ...NOBODY]) {
        const licensing = t.id === "licenses" || t.id === "licensing";
        const licensingSeat = ["executive_director", "app_manager", "home_director", "compliance_manager", "office_manager"].includes(r);
        expect(canViewOperationsTab(t.id, r), `${t.id}/${r}`).toBe(licensing ? licensingSeat : canViewFacilityOpsRecords(r));
      }
    }
  });
  it("the Lease tab is still offered for the five lease seats, in its original place in the tab list", () => {
    expect(OPERATIONS_TABS.map((t) => t.id)).toEqual(["utilities", "lease", "licenses", "associations", "services", "maintenance", "insurance", "licensing"]);
  });
  // The shapes of the 19 ACTIVE logins on live, read 2026-12-02 (role, platform role, tab_access grants; no names or emails).
  // before = can the login open the care-home page at all (the tab was visible to everyone who could); after = and may see the Lease tab.
  const CARE_HOME_GRANT = ["Facilities:care-homes"];
  const LIVE_SHAPES = [
    { n: 1, role: "app_manager", platform: "admin", tabs: [] },
    { n: 3, role: "executive_director", platform: "admin", tabs: [] },
    { n: 1, role: "office_manager", platform: "user", tabs: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities", "Workforce"] },
    { n: 1, role: "accounting_manager", platform: "user", tabs: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities"] },
    { n: 0, role: "resident_services_coordinator", platform: "user", tabs: [] }, // the one login with this role is INACTIVE
    { n: 2, role: "compliance_manager", platform: "user", tabs: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] },
    { n: 1, role: "home_director", platform: "user", tabs: ["Communications", "Compliance", "Documents", "Facilities:care-homes", "Facilities:partner-facilities", "Placement", "Residents", "Workforce"] },
    { n: 1, role: "home_admin", platform: "staff", tabs: [] },
    { n: 2, role: "placement_agent", platform: "user", tabs: [] },
    { n: 7, role: null, platform: "staff", tabs: [] },
  ];
  it("live logins: who keeps and who loses the Lease tab, and who may edit (19 active + the inactive resident_services_coordinator seat)", () => {
    const out = {};
    for (const x of LIVE_SHAPES) {
      const reachesPage = canAccess(x.role, x.platform, "/care-home", [], x.tabs);
      const sees = reachesPage && canViewOperationsTab("lease", x.role);
      const edits = reachesPage && canWriteFacilityLease(x.role);
      out[x.role || "(none)"] = `${x.n}: ${reachesPage ? (sees ? (edits ? "keeps tab + edit" : "tab, view only") : "LOSES tab") : "never reached the page"}`;
    }
    expect(out).toEqual({
      app_manager: "1: keeps tab + edit",
      executive_director: "3: keeps tab + edit",
      office_manager: "1: keeps tab + edit",
      accounting_manager: "1: tab, view only",
      resident_services_coordinator: "0: tab, view only",
      compliance_manager: "2: LOSES tab",
      home_director: "1: LOSES tab",       // reaches the page through the Facilities:care-homes grant
      home_admin: "1: never reached the page",
      placement_agent: "2: LOSES tab",
      "(none)": "7: never reached the page",
    });
    expect(canAccess("home_director", "user", "/care-home", [], CARE_HOME_GRANT)).toBe(true);
    expect(canAccess("home_director", "user", "/care-home", [], [])).toBe(false);
  });
  it("live logins: who reaches Reserve Planning (/finance-dashboard) and whether they get the section or the not-available sentence", () => {
    const out = {};
    for (const x of LIVE_SHAPES) {
      const reaches = canAccess(x.role, x.platform, "/finance-dashboard", [], x.tabs);
      out[x.role || "(none)"] = reaches ? (canViewFacilityLease(x.role) ? "section shown" : "NOT AVAILABLE sentence") : "never reached the page";
    }
    expect(out).toEqual({
      app_manager: "section shown", executive_director: "section shown", office_manager: "section shown",
      accounting_manager: "section shown", resident_services_coordinator: "section shown",
      compliance_manager: "NOT AVAILABLE sentence",
      home_director: "never reached the page", home_admin: "never reached the page",
      placement_agent: "never reached the page", "(none)": "never reached the page",
    });
  });
});

describe("the Lease tab is the only writer of facility_lease, and it goes through the gate", () => {
  const files = walk(path.join(ROOT, "src"));
  it("no other source file writes the table", () => {
    const writers = files.filter((f) => /facility_lease["'`]/.test(fs.readFileSync(f, "utf8")) && !/facility_lease_payment/.test(path.basename(f)))
      .map((f) => path.relative(ROOT, f).replace(/\\/g, "/"))
      .filter((f) => !/permissions\.js$|CRMDocumentation\.jsx$/.test(f));
    expect(writers.sort()).toEqual(["src/components/carehome/operations/LeaseTab.jsx", "src/lib/facilityOperationsData.js"]);
  });
  const TAB = fs.readFileSync(path.join(ROOT, "src/components/carehome/operations/LeaseTab.jsx"), "utf8");
  it("LeaseTab gates every Add / Edit on canWriteFacilityLease, never queries without read access, and uses the update that cannot lie", () => {
    expect(TAB).toMatch(/canWriteFacilityLease/);
    expect(TAB).toMatch(/enabled: !!facilityId && canRead/);
    expect(TAB).toMatch(/updateLeaseRow\(id, values\)/);
    expect(TAB).not.toMatch(/updateRow\("facility_lease"/);
    const ungated = TAB.split("\n").filter((l) => /actionLabel="Add lease"|actionLabel=\{?"Add lease"/.test(l));
    expect(ungated).toEqual([]);
  });
  it("get_reserve_targets is only called from the Reserve Planning section, which handles a seat without lease access", () => {
    const callers = files.filter((f) => fs.readFileSync(f, "utf8").includes("rpc(\"get_reserve_targets\"")).map((f) => path.relative(ROOT, f).replace(/\\/g, "/"));
    expect(callers).toEqual(["src/components/budget/ReservePlanningSection.jsx"]);
    const sec = fs.readFileSync(path.join(ROOT, callers[0]), "utf8");
    expect(sec).toMatch(/canViewFacilityLease/);
    expect(sec).toMatch(/Reserve planning is not available for your role\./);
    expect(sec).toMatch(/enabled: available/);
  });
});
