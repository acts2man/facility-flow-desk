// People lane follow-up: TWELVE columns of public.staff_directory are blank for seats the owner did not approve (owner answers 2026-11-28).
// These tests read the COMMITTED migration, rollback and proofs, so a drift between them and the app's own permission lists fails here.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canSetDoNotRehire, canViewLawsuits } from "@/lib/permissions";
import { TAB_CHILDREN } from "@/lib/tabAccessConfig";
import { staffTaxIdLabel } from "@/lib/staffTaxIdLabel";

const ROOT = path.resolve(__dirname, "../../..");
const MIGS = path.join(ROOT, "supabase/migrations");
const find = (suffix) => fs.readdirSync(MIGS).find((f) => f.endsWith(suffix));
const migFile = find("_staff_directory_field_visibility.sql");
const MIG = fs.readFileSync(path.join(MIGS, migFile), "utf8");
const SQL = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const PRIOR = fs.readFileSync(path.join(MIGS, find("_rls_people_staff_pay.sql")), "utf8");
const SCHED = fs.readFileSync(path.join(MIGS, find("_rls_close_batch_b2_schedule_time_off.sql")), "utf8");
const RB_FILE = migFile.replace("_staff_directory_field_visibility", "_rollback_staff_directory_field_visibility");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", RB_FILE), "utf8");
const T = path.join(ROOT, "supabase/tests/staff_directory_field_visibility");
const PROOF = fs.readFileSync(path.join(T, "01_visibility.sql"), "utf8");
const DRY = fs.readFileSync(path.join(T, "02_live_dry_run.sql"), "utf8");
const FORM = fs.readFileSync(path.join(ROOT, "src/components/workforce/StaffFormDialog.jsx"), "utf8");
const PANEL = fs.readFileSync(path.join(ROOT, "src/components/scheduling/CaregiverDetailPanel.jsx"), "utf8");

// ---- tiny SQL readers -------------------------------------------------------------------------------------------------------------
const splitTop = (s) => { const out = []; let d = 0, cur = ""; for (const ch of s) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { out.push(cur); cur = ""; } else cur += ch; } if (cur.trim()) out.push(cur); return out.map((x) => x.trim()); };
const viewItems = (text, name = "staff_directory") => {
  const a = text.indexOf(`view public.${name}`); const body = text.slice(a, text.indexOf(";", a));
  const sel = body.replace(/\s+/g, " ").replace(/^.*? as select /i, "").replace(/ from public\.staff$/i, "");
  return splitTop(sel);
};
const colName = (item) => item.split(/\s+as\s+/i).pop().trim();
const gateBody = (text, fn) => { const a = text.indexOf(`function public.${fn}()`); return text.slice(a, text.indexOf("$fn$;", a)); };
const arrays = (body) => [...body.matchAll(/array\[([^\]]*)\]/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
const gate = (fn) => { const [roles, tokens] = arrays(gateBody(SQL, fn)); return { roles: roles || [], tokens: tokens || [] }; };

// LEADERSHIP (not "executives"): office_manager is in here by the owner's decision. The tax_id_type gate uses neither list.
const EXEC = ["app_manager", "executive_director", "office_manager"];
const FIVE = [...EXEC, "compliance_manager", "home_director"];
const COLUMN_GATES = {
  tax_id_type: "can_see_staff_tax_id_type",
  notes: "can_see_staff_notes",
  do_not_rehire: "can_see_staff_dnr_flag",
  do_not_rehire_reason: "can_see_staff_dnr_detail", do_not_rehire_by: "can_see_staff_dnr_detail", do_not_rehire_at: "can_see_staff_dnr_detail",
  email_bounced_at: "can_see_staff_email_bounce", email_bounce_reason: "can_see_staff_email_bounce", email_bounce_detail: "can_see_staff_email_bounce",
  email_bounce_count: "can_see_staff_email_bounce", email_last_bounce_at: "can_see_staff_email_bounce", email_delivery_delayed_at: "can_see_staff_email_bounce",
};

describe("migration placement and shape", () => {
  it("is stamped after the live ledger max read 2026-11-28 (20261127182000) and after both in-flight storage migrations", () => {
    const v = migFile.slice(0, 14);
    expect(v > "20261127182000").toBe(true);
    expect(v > "20261128131037").toBe(true);
    expect(v > "20261128131137").toBe(true);
  });

  it("keeps the same 31 columns in the same order as the prior migration's view, and gates exactly the twelve named columns", () => {
    const before = viewItems(PRIOR).map(colName);
    const after = viewItems(SQL).map(colName);
    expect(after).toEqual(before);
    expect(after.length).toBe(31);
    const gated = viewItems(SQL).filter((i) => /^case when /i.test(i)).map(colName).sort();
    expect(gated).toEqual(Object.keys(COLUMN_GATES).sort());
    expect(gated.length).toBe(12); // owner review 2026-11-28: it is TWELVE (1 tax + 1 notes + 1 flag + 3 reason/by/at + 6 bounce), not eleven
  });

  it("never says 'eleven' for the gated columns anywhere in the migration, rollback, proofs or runner", () => {
    for (const text of [MIG, RB, PROOF, DRY, fs.readFileSync(path.join(ROOT, "scripts/verify-staff-directory-field-visibility-sql.sh"), "utf8")]) expect(text).not.toMatch(/\beleven\b/i);
  });

  it("each gated column is exactly `case when (select public.<its gate>()) then <col> end as <col>`, and no other column carries a CASE", () => {
    for (const item of viewItems(SQL)) {
      const c = colName(item);
      if (COLUMN_GATES[c]) expect(item).toBe(`case when (select public.${COLUMN_GATES[c]}()) then ${c} end as ${c}`);
      else expect(item).not.toMatch(/\bcase\b/i);
    }
  });

  it("changes only the view and the five seat tests: no table, policy, grant on the view, or other function", () => {
    expect(SQL).not.toMatch(/\b(alter table|create policy|drop policy|create table|drop view|alter view)\b/i);
    expect(SQL).not.toMatch(/grant select on public\.staff_directory/i);
    expect(SQL).not.toMatch(/security_invoker/i);
    expect(SQL).not.toMatch(/block_schedule_for_do_not_rehire|staff_editor/);
    expect([...SQL.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(Object.values(COLUMN_GATES).filter((v, i, a) => a.indexOf(v) === i).sort());
  });

  it("self-checks the column count and that authenticated holds SELECT only, and says so", () => {
    expect(SQL).toMatch(/n <> 31/);
    expect(SQL).toMatch(/priv is distinct from 'SELECT'/);
    expect(SQL).toMatch(/has_table_privilege\('anon', 'public\.staff_directory', 'SELECT'\)/);
  });

  it("states the review requirement, the known staff_editor residual, and the ledger ordering in the file", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEW REQUIRED BEFORE MERGE/);
    expect(MIG).toMatch(/KNOWN RESIDUAL \(named, owner\s+--\s+decision 2026-11-28: NOT tightened in this PR, follow-up needed\)/);
    expect(MIG).toMatch(/ALL TWELVE columns through/);
    expect(MIG).toMatch(/FOLLOW-UP: give those seats a read path/);
    expect(MIG).toMatch(/20261128131037/);
    expect(MIG).toMatch(/service_role/);
  });
});

// Owner decision 2026-11-28 (review of PR #1245): the two PAGE tokens see the do-not-rehire FLAG and the bounce columns, nothing else.
const PAGE_TOKENS = ["Workforce:staff-directory", "Workforce:staff-data-health"];

describe("the five seat tests are the owner's lists (2026-11-28)", () => {
  it("every function is SECURITY DEFINER, pinned, revoked from PUBLIC and anon, executable by authenticated and service_role only", () => {
    for (const fn of new Set(Object.values(COLUMN_GATES))) {
      expect(gateBody(SQL, fn)).toMatch(/language sql stable security definer set search_path to 'public'/);
      expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(\\)\\s+from public, anon`));
      expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${fn}\\(\\)\\s+to authenticated, service_role`));
    }
  });

  it("tax_id_type: executives (executive_director + app_manager ONLY) + finance (has_finance_access) + primary accounting_manager / resident_services_coordinator", () => {
    const body = gateBody(SQL, "can_see_staff_tax_id_type");
    expect(body).toMatch(/public\.has_finance_access\(\)/);
    expect(body).not.toMatch(/can_view_staff_pay/); // that predicate admits office_manager, who is not an executive (owner, 2026-11-28)
    expect(gate("can_see_staff_tax_id_type")).toEqual({ roles: ["app_manager", "executive_director", "accounting_manager", "resident_services_coordinator"], tokens: [] });
    expect(gate("can_see_staff_tax_id_type").roles).not.toContain("office_manager");
    // the executive arm is the same role set as is_legal_exec() / is_security_policy_exec(): primary executive_director or app_manager
    expect(gate("can_see_staff_tax_id_type").roles.filter((r) => r === "app_manager" || r === "executive_director").sort()).toEqual(["app_manager", "executive_director"]);
    // and the client's executive-only predicates agree on who an executive is
    for (const r of ["executive_director", "app_manager"]) expect(canViewLawsuits(r)).toBe(true);
    expect(canViewLawsuits("office_manager")).toBe(false);
  });

  it("office_manager is leadership, not an executive: out of the tax_id_type roles, still in notes, the do-not-rehire flag and detail, and bounce", () => {
    expect(gate("can_see_staff_tax_id_type").roles).not.toContain("office_manager");
    for (const fn of ["can_see_staff_notes", "can_see_staff_dnr_flag", "can_see_staff_dnr_detail", "can_see_staff_email_bounce"]) expect(gate(fn).roles).toContain("office_manager");
    expect(MIG).toMatch(/office_manager is NOT an executive/);
    expect(MIG).toMatch(/office_manager is LEADERSHIP, not an executive/);
  });

  it("notes: the staff managers (can_edit_staff_nonpay) plus home_director", () => {
    const edit = arrays(PRIOR.slice(PRIOR.indexOf("function public.can_edit_staff_nonpay")));
    expect(gate("can_see_staff_notes").roles.sort()).toEqual([...edit[0], "home_director"].sort());
    expect(gate("can_see_staff_notes").tokens).toEqual(edit[1]); // ["Workforce"]
  });

  it("do_not_rehire flag: executives, Team Leads, home directors AND every seat that schedules (can_write_schedule_rows tokens)", () => {
    const sched = arrays(SCHED.slice(SCHED.indexOf("function public.can_write_schedule_rows")));
    const g = gate("can_see_staff_dnr_flag");
    expect(g.roles.sort()).toEqual([...FIVE].sort());
    for (const t of ["Workforce", "Workforce:scheduling", "Workforce:timesheets", ...PAGE_TOKENS]) expect(g.tokens).toContain(t);
    expect([...g.tokens].sort()).toEqual(["Workforce", "Workforce:scheduling", "Workforce:staff-data-health", "Workforce:staff-directory", "Workforce:timesheets"]);
    // the tokens can_write_schedule_rows() grants are all in the flag gate; the proof's reason for this is that the pickers use !do_not_rehire
    const schedTokens = SCHED.slice(SCHED.indexOf("function public.can_write_schedule_rows")).match(/tok in \(([^)]*)\)/)[1].match(/'[^']+'/g).map((x) => x.slice(1, -1));
    for (const t of schedTokens) expect(g.tokens).toContain(t);
    expect(sched.length).toBeGreaterThan(0);
  });

  it("do_not_rehire reason / by / at: executives, Team Leads, home directors; no tab token", () => {
    expect(gate("can_see_staff_dnr_detail")).toEqual({ roles: FIVE, tokens: [] });
    for (const r of EXEC) expect(canSetDoNotRehire(r, "user")).toBe(true); // the people who may set it can read why
  });

  it("email bounce fields: staff managers + schedulers + home_director + the unavailability and timecard-approval tab tokens", () => {
    const g = gate("can_see_staff_email_bounce");
    expect(g.roles.sort()).toEqual([...FIVE].sort());
    expect(g.tokens.sort()).toEqual(["Workforce", "Workforce:scheduling", "Workforce:staff-data-health", "Workforce:staff-directory", "Workforce:timecard-approval", "Workforce:timesheets", "Workforce:unavailability"]);
  });

  it("the two page tokens reach ONLY the flag and the bounce columns: not notes, not reason/by/at, not tax_id_type", () => {
    expect(PAGE_TOKENS.sort()).toEqual(["Workforce:staff-data-health", "Workforce:staff-directory"]);
    for (const t of PAGE_TOKENS) {
      expect(gate("can_see_staff_dnr_flag").tokens).toContain(t);
      expect(gate("can_see_staff_email_bounce").tokens).toContain(t);
      for (const fn of ["can_see_staff_notes", "can_see_staff_dnr_detail", "can_see_staff_tax_id_type"]) expect(gate(fn).tokens).not.toContain(t);
    }
    // and no OTHER Workforce child was widened by this change (training, time-clock, attendance-*, scheduling-adjacent pages stay blank)
    const allowed = new Set(["scheduling", "timesheets", "unavailability", "timecard-approval", "staff-directory", "staff-data-health"]);
    for (const fn of ["can_see_staff_dnr_flag", "can_see_staff_email_bounce"]) {
      for (const t of gate(fn).tokens.filter((x) => x.startsWith("Workforce:"))) expect(allowed.has(t.split(":")[1])).toBe(true);
    }
    expect(MIG).toMatch(/Owner decision 2026-11-28: compliance_manager \(Team Lead\) and home_director STAY in the notes and reason \/ by \/ at gates/);
  });

  it("the pages those two tokens open really read the flag / bounce columns (why the tokens are in the gates)", () => {
    const children = Object.fromEntries(TAB_CHILDREN.Workforce.map((c) => [c.key, c.paths]));
    expect(children["staff-directory"]).toEqual(expect.arrayContaining(["/staff", "/staff-import"]));
    expect(children["staff-data-health"]).toEqual(["/staff-data-health"]);
    const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
    expect(read("src/pages/Staff.jsx")).toMatch(/do_not_rehire/);
    expect(read("src/pages/StaffImport.jsx")).toMatch(/do_not_rehire: true/);
    expect(read("src/pages/StaffDataHealth.jsx")).toMatch(/do_not_rehire: true/);
    expect(read("src/lib/staffDataHealth.js")).toMatch(/email_bounced_at/);
  });

  it("every 'Workforce:<key>' token used is a real child key in TAB_CHILDREN.Workforce, so a typo cannot silently grant nobody", () => {
    const keys = new Set(TAB_CHILDREN.Workforce.map((c) => c.key));
    const used = new Set([...Object.values(COLUMN_GATES)].flatMap((fn) => gate(fn).tokens).filter((t) => t.startsWith("Workforce:")).map((t) => t.split(":")[1]));
    expect(used.size).toBeGreaterThan(0);
    for (const k of used) expect(keys.has(k)).toBe(true);
  });

  it("no gate lets additional_roles, a department name on the user, or a client value decide (only the named helpers)", () => {
    for (const fn of new Set(Object.values(COLUMN_GATES))) {
      const b = gateBody(SQL, fn);
      expect(b).not.toMatch(/additional_roles|current_setting|auth\.jwt|request\./);
    }
  });
});

describe("rollback and proofs", () => {
  it("the rollback is outside supabase/migrations, restores the plain projection, and replaces the view before dropping the functions", () => {
    expect(fs.existsSync(path.join(MIGS, RB_FILE))).toBe(false);
    expect(viewItems(RB).map(colName)).toEqual(viewItems(PRIOR).map(colName));
    expect(viewItems(RB).some((i) => /\bcase\b/i.test(i))).toBe(false);
    expect(RB.indexOf("create or replace view public.staff_directory")).toBeLessThan(RB.indexOf("drop function if exists public.can_see_staff_notes"));
    for (const fn of new Set(Object.values(COLUMN_GATES))) expect(RB).toMatch(new RegExp(`drop function if exists public\\.${fn}\\(\\)`));
    expect(RB).toMatch(/8dd24d1b4615ff40529b4a0eeb832270/);
  });

  it("the throwaway proof covers the seats, the residual, the rollback and idempotency, and the runner enforces a floor", () => {
    for (const s of ["app_manager", "office_manager", "compliance_manager (Team Lead)", "home_director", "care_home_director (legacy)", "accounting_manager",
      "resident_services_coordinator", "caregiver", "it_department", "platform admin, no functional role", "caregiver + tab Workforce:unavailability",
      "caregiver + tab Workforce:timecard-approval", "caregiver + tab Workforce:scheduling", "inactive app_manager",
      "office_manager in accounting dept (like live)", "executive_director, not a platform admin", "inactive executive_director (like Mark and Javier on live)",
      "caregiver + ONLY tab Workforce:staff-directory", "caregiver + ONLY tab Workforce:staff-data-health", "caregiver + BOTH new tokens", "INACTIVE caregiver + both new tokens",
      "placement_agent + ONLY tab Workforce:staff-data-health", "caregiver + tab Workforce:time-clock", "caregiver + tab Workforce:attendance-alerts",
      "caregiver + tab Workforce:staff (typo)", "caregiver + tab workforce:staff-directory (case)"]) expect(PROOF).toContain(`'${s}'`);
    expect(PROOF).toMatch(/KNOWN RESIDUAL/);
    expect(PROOF).toMatch(/\\i :rb/);
    expect(PROOF).toMatch(/idempotent/);
    expect(fs.readFileSync(path.join(ROOT, "scripts/verify-staff-directory-field-visibility-sql.sh"), "utf8")).toMatch(/-ge 359/);
  });

  it("the proof reads the ACL of every one of the five functions back (no PUBLIC grantee, no anon grantee, exactly postgres + authenticated + service_role, EXECUTE only)", () => {
    expect(PROOF).toMatch(/aclexplode\(p\.proacl\)/);
    expect(PROOF).toMatch(/ACL read-back: no PUBLIC grantee/);
    expect(PROOF).toMatch(/ACL read-back: no anon grantee/);
    expect(PROOF).toMatch(/array\['authenticated','postgres','service_role'\]/);
    expect(PROOF).toMatch(/foreach f in array array\['can_see_staff_tax_id_type','can_see_staff_notes','can_see_staff_dnr_flag','can_see_staff_dnr_detail','can_see_staff_email_bounce'\]/);
  });

  it("the live dry run always ends in RAISE EXCEPTION and never commits", () => {
    expect(DRY).toMatch(/raise exception 'STAFF-DIRECTORY-VISIBILITY DRY RUN/);
    expect(DRY).not.toMatch(/^\s*commit\s*;/im);
  });

  it("the live dry run reads back the ACL of the five functions (no PUBLIC, no anon, exactly postgres + authenticated + service_role) and the scoped seats", () => {
    expect(DRY).toMatch(/aclexplode\(p\.proacl\)/);
    expect(DRY).toMatch(/grantee = 0/);
    expect(DRY).toMatch(/'anon'::regrole/);
    expect(DRY).toMatch(/array\['authenticated','postgres','service_role'\]/);
  });
});

describe("the client", () => {
  it("prints a neutral 'Tax ID' when the type is hidden, and keeps EIN / SSN when it is known", () => {
    expect(staffTaxIdLabel(null)).toBe("Tax ID");
    expect(staffTaxIdLabel(undefined)).toBe("Tax ID");
    expect(staffTaxIdLabel("")).toBe("Tax ID");
    expect(staffTaxIdLabel("something_else")).toBe("Tax ID");
    expect(staffTaxIdLabel("ein")).toBe("EIN");
    expect(staffTaxIdLabel(" EIN ")).toBe("EIN");
    expect(staffTaxIdLabel("ssn")).toBe("SSN");
    expect(staffTaxIdLabel("itin")).toBe("SSN");
  });

  it("the scheduling caregiver panel uses it for both the field label and the 'No ... on file' line, and no longer defaults to SSN", () => {
    expect(PANEL).toContain('import { staffTaxIdLabel } from "@/lib/staffTaxIdLabel"');
    expect(PANEL).toContain("label={staffTaxIdLabel(ssnQ.data?.tax_id_type)}");
    expect(PANEL).toContain("No {staffTaxIdLabel(ssnQ.data?.tax_id_type)} on file.");
    expect(PANEL).not.toMatch(/=== "ein" \? "EIN" : "SSN"/);
    expect(PANEL).not.toMatch(/No SSN on file/);
  });

  it("a blanked read can never be written back: the staff form omits notes and writes tax_id_type only when it has a value", () => {
    expect(FORM).toMatch(/if \(data\.tax_id_type\) staffPayload\.tax_id_type = data\.tax_id_type;/);
    const payload = FORM.slice(FORM.indexOf("const staffPayload = {"), FORM.indexOf("const staffPayload = {") + 900);
    expect(payload).not.toMatch(/\bnotes\b|do_not_rehire|email_bounce/);
  });
});

describe("the live dry run embeds exactly the committed migration", () => {
  it("the statements between the $mig$ markers equal the migration with comments removed (whitespace-insensitive)", () => {
    const embedded = DRY.slice(DRY.indexOf("execute $mig$") + "execute $mig$".length, DRY.lastIndexOf("$mig$;"));
    const norm = (s) => s.replace(/\s+/g, " ").trim();
    expect(norm(embedded)).toBe(norm(SQL));
  });

  it("names every real expectation by uid8 only (no names or emails) and lists the simulated seats the throwaway proof also covers", () => {
    expect(DRY).not.toMatch(/@(?!example\.invalid)[a-z0-9-]+\.[a-z]{2,}/i);
    for (const s of ["SIM home_director", "SIM resident_services_coordinator (primary)", "SIM caregiver + tab Workforce:unavailability",
      "SIM caregiver + tab Workforce:timecard-approval", "SIM platform admin, no functional role", "SIM inactive app_manager",
      "SIM office_manager (no accounting dept): NOT an executive", "SIM office_manager in accounting dept (like the live one)",
      "SIM executive_director (not a platform admin)", "REAL-INACTIVE",
      "SIM caregiver + ONLY tab Workforce:staff-directory", "SIM caregiver + ONLY tab Workforce:staff-data-health", "SIM caregiver + BOTH new tokens",
      "SIM caregiver + tab Workforce:time-clock", "SIM caregiver + tab Workforce:staff (typo, negative)"]) expect(DRY).toContain(s);
  });
});
