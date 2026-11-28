import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { canAccess, ROLE_NAV_ACCESS } from "@/lib/permissions";

// Guards migration 20261128020000_security_definer_views_audit.sql: four owner-rights views stop being readable by
// every signed-in login, six are left alone on purpose. The live proof is
// supabase/tests/security_definer_views/01_rollback_test.sql; this file pins what a file read can pin.
const file = readdirSync("supabase/migrations").find((f) => f.endsWith("_security_definer_views_audit.sql"));
const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
const rollback = readFileSync(
  `supabase/rollbacks/${file.replace("_security_definer_views_audit", "_rollback_security_definer_views_audit")}`,
  "utf8",
);
// executable SQL only: the header comment names the views that are left alone, and must be allowed to
const code = sql.replace(/--[^\n]*/g, "");

const CHANGED = ["v_active_resident_holds", "accounting_corrections_weekly", "v_delivery_queue", "legacy_import_drift_check"];
const LEFT_ALONE = [
  "billing_profile_operational",
  "staff_directory",
  "staff_role_assignment_directory",
  "staff_editor",
  "staff_role_assignment_editor",
  "staff_payroll_adjustment_floor",
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name === "__snapshots__") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("security definer views migration", () => {
  it("makes all four changed views run as the caller", () => {
    expect(code).toMatch(/create or replace view public\.v_active_resident_holds\s+with \(security_invoker = true\)/);
    for (const v of ["accounting_corrections_weekly", "v_delivery_queue", "legacy_import_drift_check"]) {
      expect(code, v).toContain(`alter view public.${v} set (security_invoker = true)`);
    }
  });

  it("takes every signed-in grant off the two views nothing signed-in reads, and keeps service_role", () => {
    expect(code).toContain("revoke all on public.v_delivery_queue from authenticated");
    expect(code).toContain("revoke all on public.legacy_import_drift_check from authenticated");
    expect(code).not.toMatch(/grant [^;]*on public\.(v_delivery_queue|legacy_import_drift_check)/);
    expect(code).not.toMatch(/revoke [^;]*(v_delivery_queue|legacy_import_drift_check)[^;]* from[^;]*service_role/);
  });

  it("leaves signed-in SELECT only on the two views that stay readable", () => {
    for (const v of ["accounting_corrections_weekly", "v_active_resident_holds"]) {
      expect(code, v).toContain(`grant select on public.${v} to authenticated`);
    }
    expect(code).not.toMatch(/grant (insert|update|delete|all)[^;]*to authenticated/i);
  });

  it("does not touch the six views that are deliberate", () => {
    for (const v of LEFT_ALONE) expect(code, v).not.toContain(v);
  });

  it("changes no table, policy or row", () => {
    expect(code).not.toMatch(/\b(create|alter|drop)\s+(table|policy|trigger)\b/i);
    expect(code).not.toMatch(/\b(insert into|update\s+\w+\s+set|delete from)\b/i);
  });

  it("keeps v_active_resident_holds's 14 columns in the same order", () => {
    const body = code.slice(code.indexOf("create or replace view public.v_active_resident_holds"));
    const select = body.slice(body.indexOf("select"), body.indexOf("from resident_hold_event"));
    const aliases = [...select.matchAll(/\bas (\w+)|^\s+(?:h\.)?(\w+),$/gm)].map((m) => m[1] || m[2]);
    expect(aliases).toEqual([
      "hold_id", "resident_id", "resident_name", "facility_name", "llc_name", "payer_name", "payer_alias_canonical",
      "hold_reason", "hold_start", "notes", "discharge_pending_doc", "hours_out", "days_out", "follow_up_tier",
    ]);
  });

  it("the new gate function is revoked from public and anon", () => {
    expect(code).toContain("revoke all on function public.can_view_resident_holds() from public, anon");
  });

  it("rollback restores the original text, options and grants, and drops the function", () => {
    expect(rollback).toContain("drop function public.can_view_resident_holds()");
    for (const v of CHANGED) expect(rollback, v).toContain(v);
    expect(rollback).toMatch(/alter view public\.v_active_resident_holds reset \(security_invoker\)/);
    expect(rollback).toMatch(/grant select, maintain on public\.v_delivery_queue to authenticated/);
  });
});

describe("who may read active holds", () => {
  const roles = sql.match(/array\['executive_director'[^\]]*\]/)[0].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1));
  const tabs = sql.match(/array\['Residents'\]/);
  // placement_agent was added to the SQL list by owner decision 2026-11-28 (Jose and Mike keep seeing who is on hold) and
  // ROLE_NAV_ACCESS.placement_agent now lists "/residents-on-hold", so SQL and canAccess agree again with no exemption.

  it("the SQL role list is exactly the roles canAccess lets open /residents-on-hold", () => {
    const everyRole = new Set([...Object.keys(ROLE_NAV_ACCESS), ...roles]);
    const jsRoles = [...everyRole].filter((r) => canAccess(r, "user", "/residents-on-hold", [], []));
    expect(roles.slice().sort()).toEqual(jsRoles.sort());
  });

  it("placement agents can open the page, since the owner decided they keep seeing who is on hold", () => {
    expect(roles).toContain("placement_agent");
    expect(canAccess("placement_agent", "user", "/residents-on-hold", [], [])).toBe(true);
  });

  it("the Residents tab grant opens the same route, and no other role is widened by it in SQL", () => {
    expect(tabs).not.toBeNull();
    expect(canAccess("home_director", "user", "/residents-on-hold", [], ["Residents"])).toBe(true);
    expect(canAccess("home_director", "user", "/residents-on-hold", [], ["Workforce"])).toBe(false);
  });

  it("seats that cannot open the page are not in the list", () => {
    for (const r of ["home_director", "caregiver", "home_admin", "it_department", "care_home_staff", "care_home_admin"]) {
      expect(roles, r).not.toContain(r);
      expect(canAccess(r, "user", "/residents-on-hold", [], []), r).toBe(false);
    }
  });
});

describe("nothing a signed-in screen needs is closed", () => {
  const srcFiles = [...walk("src"), ...walk("supabase/functions")];

  it.each(["v_delivery_queue", "legacy_import_drift_check", "accounting_corrections_weekly"])(
    "no app or edge-function code reads %s",
    (view) => {
      const hits = srcFiles.filter((f) => readFileSync(f, "utf8").includes(view));
      expect(hits).toEqual([]);
    },
  );

  it("the only signed-in reader of v_active_resident_holds is the page the SQL role list mirrors", () => {
    const hits = srcFiles.filter((f) => readFileSync(f, "utf8").includes('"v_active_resident_holds"')).sort();
    expect(hits).toEqual(["src/pages/ResidentsOnHold.jsx", "supabase/functions/ai-help-assistant/index.ts"].sort());
  });

  it("ai-help-assistant reads holds only through the service client, which the view lets through", () => {
    const src = readFileSync("supabase/functions/ai-help-assistant/index.ts", "utf8");
    const calls = [...src.matchAll(/await residentOverview\(([^,)]+)/g)].map((m) => m[1].trim());
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(["ctx.service", "service"], c).toContain(c);
    expect(sql).toContain("current_user in ('postgres', 'service_role', 'ai_readonly_reader')");
  });
});
