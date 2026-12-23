// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToString } from "react-dom/server";

vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));

import {
  DEPARTMENTS, DEFAULT_ROUTE, routeFromLead, isDefaultRoute, routeLabel, routeForKind, routeBlocker,
} from "@/lib/leadFollowupRouting";
import FollowUpRoutePicker from "@/components/pipeline/FollowUpRoutePicker";

const sql = readFileSync("supabase/migrations/20261215213000_lead_followup_routing.sql", "utf8");
const api = readFileSync("src/lib/leadFollowupRoutingApi.js", "utf8");
const sheet = readFileSync("src/components/pipeline/WorkingUpdateSheet.jsx", "utf8");

describe("department list matches the database", () => {
  it("every JS department maps to the same role in lead_followup_department_role()", () => {
    const body = sql.slice(sql.indexOf("function public.lead_followup_department_role"), sql.indexOf("revoke all on function public.lead_followup_department_role"));
    const pairs = [...body.matchAll(/when '([a-z_]+)'\s+then '([a-z_]+)'/g)].map((m) => [m[1], m[2]]);
    expect(pairs).toEqual(DEPARTMENTS.map((d) => [d.value, d.role]));
  });
  it("targets lists the same departments in the same order", () => {
    const m = sql.match(/from \(values (\('placement'[^)]*\)(?:, \('[a-z_]+', \d\))*)\) d\(v, o\)/);
    const vals = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(vals).toEqual(DEPARTMENTS.map((d) => d.value));
  });
});

describe("route rules", () => {
  it("a lead with no saved route uses placement", () => {
    expect(routeFromLead({})).toEqual(DEFAULT_ROUTE);
    expect(routeFromLead({ followup_route_kind: "role", followup_route_value: "resident_services_coordinator" }))
      .toEqual({ kind: "role", value: "resident_services_coordinator" });
    expect(isDefaultRoute(DEFAULT_ROUTE)).toBe(true);
    expect(isDefaultRoute({ kind: "role", value: "x" })).toBe(false);
  });
  it("labels read plainly", () => {
    expect(routeLabel(DEFAULT_ROUTE)).toBe("Placement department");
    expect(routeLabel({ kind: "department", value: "admin" })).toBe("Executives department");
    expect(routeLabel({ kind: "person", value: "u1" }, [{ id: "u1", name: "Pat Lee" }])).toBe("Pat Lee");
    expect(routeLabel({ kind: "role", value: "resident_services_coordinator" })).toMatch(/role$/);
  });
  it("switching kind never leaves a half route that saves silently", () => {
    expect(routeForKind("department")).toEqual(DEFAULT_ROUTE);
    expect(routeForKind("role", { roles: [{ value: "placement_agent" }] })).toEqual({ kind: "role", value: "placement_agent" });
    expect(routeForKind("person")).toEqual({ kind: "person", value: "" });
    expect(routeBlocker({ kind: "person", value: "" }, "2026-12-20")).toMatch(/Choose who/);
    expect(routeBlocker({ kind: "person", value: "" }, "")).toBeNull();
    expect(routeBlocker(DEFAULT_ROUTE, "2026-12-20")).toBeNull();
  });
});

describe("database safety properties", () => {
  it("only pipeline seats; recipients helper is not callable by a login", () => {
    expect(sql).toMatch(/lead_followup_targets[\s\S]*?if not public\.can_access_pipeline\(\)/);
    expect(sql).toMatch(/lead_followup_set[\s\S]*?if not public\.can_access_pipeline\(\)/);
    expect(sql).toMatch(/revoke all on function public\.lead_followup_recipients\(text, text\) from public, anon, authenticated;/);
    expect(sql).toMatch(/revoke all on function public\.lead_followup_set\(uuid, date, text, text, text, boolean\) from public, anon;/);
  });
  it("recipients are found by role at run time, never a typed name", () => {
    expect(sql).toMatch(/up\.is_active and not coalesce\(up\.exclude_from_task_assignment, false\)/);
    expect(sql).not.toMatch(/Nina|Mike Her|Jose/);
  });
  it("Mark done closes it, and one copy closes the rest", () => {
    expect(sql).toMatch(/r\.user_id, v_actor, r\.user_id, 'pending'/);
    expect(sql).toMatch(/create or replace trigger trg_task_close_lead_followup_siblings/);
    expect(sql).toMatch(/create or replace trigger trg_lead_cancel_followups_on_close/);
  });
  it("dry run is the default, and it writes no alert or email", () => {
    expect(sql).toMatch(/p_dry_run\s+boolean default true/);
    expect(sql).not.toMatch(/insert into public\.system_alert/);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
  it("task.department is only set to a value its CHECK allows", () => {
    expect(sql).toMatch(/v_value in \('resident_services', 'accounting'\) then v_value end/);
  });
});

describe("client calls", () => {
  it("the API names only the two RPCs and touches no table", () => {
    const rpcs = [...api.matchAll(/rpc\("([a-z_]+)"/g)].map((m) => m[1]);
    expect(new Set(rpcs)).toEqual(new Set(["lead_followup_targets", "lead_followup_set"]));
    expect(api).not.toMatch(/\.from\(/);
  });
  it("the sheet runs the dry run before it writes anything", () => {
    const i = sheet.indexOf("previewLeadFollowup(");
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(sheet.indexOf("LeadEvent.create"));
    expect(sheet.indexOf("setLeadFollowup(lead.id")).toBeGreaterThan(sheet.indexOf("Lead.update"));
  });
  it("the picker renders the default and every kind", () => {
    const html = renderToString(<FollowUpRoutePicker route={DEFAULT_ROUTE} onChange={() => {}} targets={null} loading />);
    expect(html).toContain("Send this follow-up to");
    expect(html).toContain("Loading choices");
    for (const kind of ["role", "person"]) {
      const h = renderToString(<FollowUpRoutePicker route={{ kind, value: "" }} onChange={() => {}}
        targets={{ departments: [], roles: [{ value: "placement_agent", holders: 2 }], people: [{ id: "u1", name: "Pat Lee" }] }} />);
      expect(h).toContain("followup-route-picker");
    }
  });
});
