// RLS ops lane PR 2 (follow-up to #1199): invoice_sequence closed to nobody, billing_contact reads = finance + the seats that can compose
// email, billing_contact writes = the finance gate. Pins the migration's safety properties, that the rollback and the proofs list the
// same things, and that the SQL "can compose email" list matches what the app lets open /communications.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess } from "@/lib/permissions";
import { PERSONAS, canComposeFor, composeExpectationsSql } from "../../../supabase/tests/rls_ops_followup/composePersonas.js";

const ROOT = path.resolve(__dirname, "../../..");
const SUFFIX = "_rls_ops_followup_invoice_sequence_billing_contact.sql";
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(SUFFIX));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", MIG_FILE), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", MIG_FILE.replace(SUFFIX, "_rollback" + SUFFIX)), "utf8");
const LIVE = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_ops_followup/02_live_rollback_test.sql"), "utf8");
const AFTER = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_ops_followup/02_after.sql"), "utf8");
const GEN_PATH = path.join(ROOT, "supabase/tests/rls_ops_followup/compose_expectations.sql");
const POST = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_ops_followup/03_post_merge_check.sql"), "utf8");
const PLANS = fs.readFileSync(path.join(ROOT, "docs/agent/RLS_OPS_LANE_PLANS.md"), "utf8");

const gateBody = () => {
  const start = STMTS.indexOf("create or replace function public.can_read_billing_contacts");
  expect(start).toBeGreaterThan(-1);
  return STMTS.slice(start, STMTS.indexOf("$fn$;", start + 20));
};
const sqlRoles = (text) => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

describe("migration identity", () => {
  it("is stamped after the live ledger's newest version when drafted (20261126031049)", () => {
    expect(MIG_FILE.slice(0, 14) > "20261126031049").toBe(true);
  });
  it("has a one-step rollback outside the migrations folder", () => {
    expect(RB).toMatch(/NOT in supabase\/migrations on purpose/);
    expect(RB).toMatch(/begin;/);
    expect(RB).toMatch(/commit;/);
  });
  it("says in the file that an independent reviewer is needed", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEWER/);
  });
});

describe("invoice_sequence: nobody through the API, the owner-rights functions keep working", () => {
  it("drops all four finance-seat policies, leaves no policy, and takes the table privileges from signed-in and signed-out", () => {
    for (const c of ["select", "insert", "update", "delete"]) {
      expect(STMTS).toContain(`drop policy if exists invoice_sequence_${c}_finance_seat on public.invoice_sequence;`);
    }
    expect(STMTS).not.toMatch(/create policy \w+ on public\.invoice_sequence/);
    expect(STMTS).toContain("revoke all on table public.invoice_sequence from public, anon, authenticated;");
    // row security is never switched off
    expect(STMTS).not.toMatch(/disable row level security/);
  });
  it("does not redefine either claim_invoice_number function, and checks both are SECURITY DEFINER before it closes the table", () => {
    expect(STMTS).not.toMatch(/create or replace function public\.claim_invoice_number/);
    expect(STMTS).toContain("public.claim_invoice_number(text,integer)");
    expect(STMTS).toContain("public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text)");
    expect(STMTS).toMatch(/closing invoice_sequence would break invoicing/);
  });
  it("the rollback gives back the four policies and the table privileges", () => {
    for (const c of ["select", "insert", "update", "delete"]) {
      expect(RB).toContain(`create policy invoice_sequence_${c}_finance_seat on public.invoice_sequence`);
    }
    expect(RB).toContain("grant select, insert, update, delete on table public.invoice_sequence to authenticated;");
  });
  it("no client code touches the table (the only caller is the owner-rights function)", () => {
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!["node_modules", "__tests__"].includes(e.name)) walk(p); continue; }
        if (!/\.(js|jsx|ts|tsx)$/.test(e.name) || /\.test\./.test(e.name)) continue;
        if (/invoice_sequence/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, "src"));
    walk(path.join(ROOT, "supabase/functions"));
    // the entity map names it (so a call would be possible) but nothing calls it
    expect(hits).toEqual(["src/api/supabaseEntities.js"]);
    const calls = fs.readFileSync(path.join(ROOT, "src/api/supabaseEntities.js"), "utf8").match(/InvoiceSequence\??\.(list|filter|create|update|delete)/g) ?? [];
    expect(calls).toEqual([]);
  });
});

describe("billing_contact: reads = finance + compose seats, writes = the finance gate", () => {
  it("replaces the open policy with exactly one policy per command", () => {
    expect(STMTS).toContain("drop policy if exists authenticated_all on public.billing_contact;");
    for (const c of ["select", "insert", "update", "delete"]) {
      expect(STMTS).toMatch(new RegExp(`create policy billing_contact_${c}_\\w+ on public\\.billing_contact for ${c} to authenticated`));
    }
    expect((STMTS.match(/create policy billing_contact_/g) ?? []).length).toBe(4);
    expect(STMTS).not.toMatch(/using \(true\)/);
    expect(STMTS).not.toMatch(/with check \(true\)/);
  });
  it("reads use the new gate; every write uses the finance gate", () => {
    expect(STMTS).toMatch(/billing_contact_select_reader on public\.billing_contact for select to authenticated\s+using \(\(select public\.can_read_billing_contacts\(\)\)\)/);
    for (const c of ["insert", "update", "delete"]) {
      const re = new RegExp(`create policy billing_contact_${c}_finance_seat[\\s\\S]*?;`);
      const stmt = STMTS.match(re)[0];
      expect(stmt).toContain("public.can_use_billing_money_tables()");
      expect(stmt).not.toContain("can_read_billing_contacts");
    }
  });
  it("the read gate is the finance gate OR the compose seats, runs as owner, is read-only, and is closed to PUBLIC and anon", () => {
    const g = gateBody();
    expect(g).toContain("public.can_use_billing_money_tables()");
    expect(g).toMatch(/security definer/);
    expect(g).toMatch(/\bstable\b/);
    expect(g).toContain("set search_path to 'public'");
    expect(STMTS).toContain("revoke all on function public.can_read_billing_contacts() from public, anon;");
    expect(STMTS).toContain("grant execute on function public.can_read_billing_contacts() to authenticated, service_role;");
  });
  // every role the app knows about: the keys of ROLE_NAV_ACCESS (read from the source) plus the blanket roles and the odd ones
  const KNOWN_ROLES = (() => {
    const perms = fs.readFileSync(path.join(ROOT, "src/lib/permissions.js"), "utf8");
    const block = perms.slice(perms.indexOf("export const ROLE_NAV_ACCESS = {"));
    const keys = [...block.slice(0, block.indexOf("\n};")).matchAll(/^  (\w+): (?:\[|null)/gm)].map((m) => m[1]);
    return [...new Set([...keys, "app_manager", "executive_director", "office_manager", "compliance_manager", "it_department", "accounting_manager",
      "resident_services_coordinator", "placement_agent", "home_director", "care_home_director", "home_admin", "caregiver", "care_home_staff", "operations"])];
  })();
  const gateLists = () => {
    const g = gateBody();
    const pStart = g.indexOf("normalize_role(fa.assigned_role) in");
    const primary = sqlRoles(g.slice(pStart, g.indexOf("or (normalize_role(fa.assigned_role) is not null", pStart)));
    const aStart = g.indexOf("?| array[");
    const additional = sqlRoles(g.slice(aStart, g.indexOf("])", aStart)));
    return { g, primary, additional };
  };
  it("the SQL PRIMARY-role list is exactly the roles canAccess lets open /communications on their own", () => {
    const { primary } = gateLists();
    const fromApp = KNOWN_ROLES.filter((r) => canAccess(r, "user", "/communications", [], [])).sort();
    expect(primary.slice().sort()).toEqual(fromApp);
    expect(fromApp.length).toBeGreaterThan(0);
  });
  it("the SQL ADDITIONAL-role list is exactly the roles canAccess counts as an additional role (canAccess called WITH additional roles)", () => {
    const { additional } = gateLists();
    // home_director gets nothing for /communications by itself, so any access here comes from the additional role alone
    expect(canAccess("home_director", "user", "/communications", [], [])).toBe(false);
    const fromApp = KNOWN_ROLES.filter((r) => canAccess("home_director", "user", "/communications", [r], [])).sort();
    expect(additional.slice().sort()).toEqual(fromApp);
    expect(fromApp).toEqual(["accounting_manager", "it_department", "placement_agent", "resident_services_coordinator"]);
  });
  it("the four blanket roles give NOTHING as an additional role (the reviewer's defect), and the SQL does not list them", () => {
    const { additional } = gateLists();
    for (const r of ["app_manager", "executive_director", "office_manager", "compliance_manager"]) {
      expect(canAccess("home_director", "user", "/communications", [r], [])).toBe(false);
      expect(canAccess("caregiver", "user", "/communications", [r], ["Residents"])).toBe(false);
      expect(additional).not.toContain(r);
    }
    expect(canAccess("home_director", "user", "/communications", ["app_manager", "executive_director", "office_manager", "compliance_manager"], [])).toBe(false);
  });
  it("with NO functional role, additional roles and tab grants count for nothing; only a platform admin gets in (canAccess called with no role)", () => {
    expect(canAccess(null, "user", "/communications", ["placement_agent", "it_department", "accounting_manager"], ["Communications"])).toBe(false);
    expect(canAccess(undefined, "user", "/communications", [], ["Communications"])).toBe(false);
    expect(canAccess("", "user", "/communications", ["placement_agent"], ["Communications"])).toBe(false);
    expect(canAccess(null, "user", "/communications", [], [])).toBe(false);
    expect(canAccess(null, "admin", "/communications", [], [])).toBe(true);
    // the same tab grant WITH a functional role does open it
    expect(canAccess("home_director", "user", "/communications", [], ["Communications"])).toBe(true);
    expect(canAccess("home_director", "user", "/communications", [], ["Residents", "Documents"])).toBe(false);
    // and the SQL says the same: additional roles and the tab grant need a functional role; the admin arm needs none
    const g = gateBody();
    const addlArm = g.slice(g.indexOf("or (normalize_role(fa.assigned_role) is not null"), g.indexOf("-- the Communications tab grant") > 0 ? undefined : undefined);
    expect(g).toMatch(/normalize_role\(fa\.assigned_role\) is not null\s+and coalesce\(fa\.additional_roles/);
    expect(g).toMatch(/normalize_role\(fa\.assigned_role\) is not null\s+and exists \(select 1\s+from jsonb_array_elements_text\(coalesce\(up\.tab_access[\s\S]*?tok = 'Communications'/);
    expect(g).toMatch(/normalize_role\(fa\.assigned_role\) is null and up\.role = 'admin'/);
    expect(addlArm.length).toBeGreaterThan(0);
  });
  it("compose_expectations.sql is exactly what canAccess produces for the persona list (regenerate with UPDATE_COMPOSE_EXPECTATIONS=1)", () => {
    const fresh = composeExpectationsSql();
    if (process.env.UPDATE_COMPOSE_EXPECTATIONS === "1") fs.writeFileSync(GEN_PATH, fresh);
    expect(fs.readFileSync(GEN_PATH, "utf8")).toBe(fresh);
  });
  it("the persona list covers every defect case: each blanket role as an additional role, no role with tab/additional roles, and the real seat shapes", () => {
    const keys = PERSONAS.map((p) => p.key);
    for (const k of ["HD_ADDL_APP", "HD_ADDL_ED", "HD_ADDL_OM", "HD_ADDL_CM", "HD_ADDL_ALL_BLANKET", "NOROLE_TAB", "NOROLE_ROW_ADDL_TAB", "CARE_PLACE_ADDL", "CARE_IT_ADDL", "HD_COMMS_TAB"]) {
      expect(keys).toContain(k);
    }
    expect(PERSONAS.filter((p) => !p.synthetic).length).toBe(6);
    // every blanket-additional persona is expected NOT to compose, straight from canAccess
    for (const k of ["HD_ADDL_APP", "HD_ADDL_ED", "HD_ADDL_OM", "HD_ADDL_CM", "HD_ADDL_ALL_BLANKET", "NOROLE_TAB", "NOROLE_ROW_ADDL_TAB"]) {
      expect(canComposeFor(PERSONAS.find((p) => p.key === k))).toBe(false);
    }
    for (const k of ["CARE_PLACE_ADDL", "CARE_IT_ADDL", "HD_COMMS_TAB", "PLATADMIN"]) {
      expect(canComposeFor(PERSONAS.find((p) => p.key === k))).toBe(true);
    }
  });
  it("the live proof takes its expected values from compose_expectations.sql and carries no role list of its own", () => {
    expect(LIVE).toContain("zz_gen");
    expect(LIVE).not.toMatch(/'it_department'/);
    expect(LIVE).not.toMatch(/array\['app_manager'/);
    expect(LIVE).not.toMatch(/function pg_temp\.compose/);
    expect(AFTER).toContain("can_compose");
    expect(AFTER).not.toMatch(/array\['TEAMLEAD'/);
  });
  it("the rollback restores the open policy and drops the new gate", () => {
    expect(RB).toContain("create policy authenticated_all on public.billing_contact for all to authenticated using (true) with check (true);");
    expect(RB).toContain("drop function if exists public.can_read_billing_contacts();");
  });
});

describe("what the file deliberately does NOT do", () => {
  it("touches no row, no cron job, no other table, and no function except the one new gate", () => {
    expect(STMTS).not.toMatch(/^\s*(insert into|update public|delete from)/im);
    expect(STMTS).not.toMatch(/cron\./i);
    expect(STMTS).not.toMatch(/\balter function\b/i);
    expect((STMTS.match(/create or replace function public\.(\w+)/g) ?? [])).toEqual(["create or replace function public.can_read_billing_contacts"]);
    for (const t of ["bed_lease_facility", "invoice_pending_payment", "partner_facility", "accounting_payment", "collection_case", "system_alert",
      "communication_thread", "communication_message", "billing_profile", "accounting_invoice"]) {
      expect(STMTS).not.toMatch(new RegExp(`on public\\.${t}\\b`));
    }
    expect(STMTS).not.toMatch(/revoke\s+(truncate|references|trigger)/i);
  });
});

describe("proofs and docs", () => {
  it("the local proof and the live proof cover both tables and every command", () => {
    for (const f of [AFTER, LIVE]) {
      expect(f).toContain("billing_contact");
      expect(f).toContain("invoice_sequence");
      for (const op of ["select", "insert", "update", "delete"]) expect(f).toContain(`'${op}'`);
    }
    expect(AFTER).toContain("claim_invoice_number");
    expect(LIVE).toContain("claim_invoice_number");
  });
  it("the post-merge check states its proven-when conditions and always ends in an exception", () => {
    expect(POST).toMatch(/PROVEN WHEN/);
    expect(POST).toMatch(/raise exception E'POST-MERGE CHECK/);
    expect(POST).not.toMatch(/\bcommit\b/i);
  });
  it("the plans doc no longer lists the merged work as 'not built'", () => {
    expect(PLANS).toMatch(/#1199/);
    expect(PLANS).not.toMatch(/PR 1 \(`claude\/rls-ops-safe-now`\) builds only/);
  });
});
