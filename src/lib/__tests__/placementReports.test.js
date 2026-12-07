import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewPlacementReports, PLACEMENT_REPORTS_PATH, ROLE_NAV_ACCESS,
} from "@/lib/permissions";
import { AVAILABLE_TABS, TAB_CHILDREN, childToken } from "@/lib/tabAccessConfig";
import {
  PLACEMENT_REPORT_TYPES, DEFAULT_PLACEMENT_REPORT, allowedPlacementReports, resolvePlacementReport,
  formerResidentsRpcArgs, defaultRange, toFormerResidentExport, FORMER_RESIDENT_HEADERS,
  NO_CONTACT, DATE_NOT_RECORDED, HOME_NOT_RECORDED, homeLabel, notesText,
  EMPTY_FILTERS, NOT_RECORDED_TYPE, CONTACT_YES, CONTACT_NO, formerResidentFilterOptions,
  applyFormerResidentFilters, isFormerResidentFilterActive, formerResidentsExportPayload,
} from "@/lib/placementReports";

const root = path.resolve(__dirname, "../../..");
const MIGRATION = "supabase/migrations/20261023153526_placement_reports_former_residents.sql";
const sql = fs.readFileSync(path.join(root, MIGRATION), "utf8");
const pagesDir = path.join(root, "src/pages");

// ── The SQL gate, read from the migration ───────────────────────────────────
// Each list in can_view_placement_reports() carries a /* tag */ comment.
function taggedArrays(tag) {
  const re = new RegExp(String.raw`array\[([^\]]*)\]\s*\)?\s*\/\*\s*${tag}\s*\*\/`, "g");
  return [...sql.matchAll(re)].map(m => m[1].split(",").map(s => s.trim().replace(/^'|'$/g, "")).filter(Boolean));
}
const one = (tag) => {
  const lists = taggedArrays(tag);
  expect(lists.length, `${tag} lists in the migration`).toBeGreaterThan(0);
  for (const l of lists) expect(l, `${tag} lists agree with each other`).toEqual(lists[0]);
  return lists[0];
};
const SQL_BLANKET = one("blanket_roles");
const SQL_NAV = one("nav_roles");
const SQL_TABS = one("tab_tokens");

// A JS transcription of the SQL predicate's structure, fed by the lists above.
function sqlGate({ fr, platformRole, addl = [], tabs = [] }) {
  if (fr && SQL_BLANKET.includes(fr)) return true;
  if (fr) return SQL_NAV.includes(fr) || addl.some(r => SQL_NAV.includes(r)) || tabs.some(t => SQL_TABS.includes(t));
  return platformRole === "admin";
}

const ALL_TOKENS = [
  ...AVAILABLE_TABS,
  ...Object.entries(TAB_CHILDREN).flatMap(([group, children]) => children.map(c => childToken(group, c.key))),
];
const ROLES = [
  null, ...new Set([
    ...Object.keys(ROLE_NAV_ACCESS),
    "resident_services_coordinator", "placement_agent", "accounting_manager", "home_admin",
    "home_director", "caregiver", "compliance_manager", "office_manager", "executive_director",
    "app_manager", "it_department",
  ]),
].filter(r => r !== "care_home_director" && r !== "care_home_admin" && r !== "care_home_staff"); // normalized at login
const ADDL = [[], ["placement_agent"], ["resident_services_coordinator"], ["accounting_manager"], ["executive_director"], ["operations"], ["resident_services_coordinator", "placement_agent"]];
const TABSETS = [[], ...ALL_TOKENS.map(t => [t]), ["Reports", "Placement"], ["Placement", "Residents"]];

describe("can_view_placement_reports() matches the Placement Reports tab gate", () => {
  it("the SQL lists are the ones the owner approved", () => {
    expect(SQL_BLANKET).toEqual(["app_manager", "executive_director", "office_manager", "compliance_manager"]);
    expect(SQL_NAV).toEqual(["placement_agent"]);
    expect(SQL_TABS).toEqual(["Reports"]);
  });

  it("nav_roles = exactly the roles whose ROLE_NAV_ACCESS lists /agent-metrics", () => {
    const fromJs = Object.entries(ROLE_NAV_ACCESS)
      .filter(([, paths]) => Array.isArray(paths) && paths.includes(PLACEMENT_REPORTS_PATH))
      .map(([r]) => r);
    expect(fromJs.sort()).toEqual([...SQL_NAV].sort());
  });

  it("tab_tokens = exactly the tab_access tokens that open /agent-metrics", () => {
    const opens = ALL_TOKENS.filter(t => canAccess("home_admin", "user", PLACEMENT_REPORTS_PATH, [], [t]));
    expect(opens.sort()).toEqual([...SQL_TABS].sort());
  });

  it("every role × platform role × additional roles × tab grant agrees", () => {
    let checked = 0;
    for (const fr of ROLES) for (const platformRole of ["admin", "user"]) for (const addl of ADDL) for (const tabs of TABSETS) {
      const js = canViewPlacementReports(fr, platformRole, addl, tabs);
      const route = canAccess(fr, platformRole, PLACEMENT_REPORTS_PATH, addl, tabs);
      const db = sqlGate({ fr, platformRole, addl, tabs });
      expect(js, JSON.stringify({ fr, platformRole, addl, tabs })).toBe(route);
      expect(db, JSON.stringify({ fr, platformRole, addl, tabs })).toBe(js);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("the report function refuses anyone the gate refuses, and anon cannot call it", () => {
    expect(sql).toMatch(/if not public\.can_view_placement_reports\(\) then\s+raise exception[^;]*errcode = '42501'/);
    expect(sql).toMatch(/security definer[\s\S]*placement_report_former_residents|placement_report_former_residents[\s\S]*security definer/);
    expect(sql).toMatch(/revoke all on function public\.placement_report_former_residents\(date, date, boolean, boolean\) from public, anon;/);
    expect(sql).toMatch(/revoke all on function public\.can_view_placement_reports\(\) from public, anon;/);
  });
});

describe("Former Residents rules live in the database function", () => {
  const body = sql.slice(sql.indexOf("create or replace function public.placement_report_former_residents"));
  it("discharged only; deceased status only with the box; never resident_stay", () => {
    expect(body).toMatch(/r\.status = 'discharged' or \(coalesce\(p_include_deceased, false\) and r\.status = 'deceased'\)/);
    expect(body).not.toMatch(/resident_stay/);
  });
  it("never do-not-readmit", () => {
    expect(body).toMatch(/and not coalesce\(r\.do_not_readmit, false\)/);
  });
  it("deceased keywords; no hospice / expired", () => {
    expect(body).toMatch(/passed\\s\+away\|passed\\s\+on\|\\mdied\\M\|deceased\|\\mdeath\\M/);
    expect(body).toMatch(/coalesce\(r\.discharge_type, ''\) = 'deceased'/);
    expect(body.toLowerCase()).not.toMatch(/hospice|expired/);
  });
  it("hides an exact first/last/DOB match with an active resident", () => {
    expect(body).toMatch(/x\.status = 'active'[\s\S]*x\.first_name = r\.first_name[\s\S]*x\.last_name = r\.last_name[\s\S]*x\.date_of_birth = r\.date_of_birth/);
  });
  it("60-day Pacific default; undated rows only under all time", () => {
    expect(body).toMatch(/v_today date := \(now\(\) at time zone 'America\/Los_Angeles'\)::date/);
    expect(body).toMatch(/coalesce\(p_from, v_today - 60\)/);
    expect(body).toMatch(/r\.discharge_date is not null and r\.discharge_date between v_from and v_to/);
  });
  it("returns no health, SSN or income fields", () => {
    const returns = body.slice(body.indexOf("returns table"), body.indexOf("language plpgsql"));
    expect(returns.toLowerCase()).not.toMatch(/diagnos|ssn|social|income|medic|health|allerg/);
  });
});

describe("the picker", () => {
  const exec = { functionalRole: "executive_director", platformRole: "admin", additionalRoles: [], tabAccess: [] };
  const rsc = { functionalRole: "resident_services_coordinator", platformRole: "user", additionalRoles: [], tabAccess: [] };

  it("Agent Performance first, Former Residents second, Agent Performance by default", () => {
    expect(PLACEMENT_REPORT_TYPES.map(r => r.label)).toEqual(["Agent Performance", "Former Residents", "Overseer accountability"]);
    expect(DEFAULT_PLACEMENT_REPORT).toBe("agent_performance");
    expect(resolvePlacementReport(null, exec)).toBe("agent_performance");
    expect(resolvePlacementReport("former_residents", exec)).toBe("former_residents");
    expect(resolvePlacementReport("nonsense", exec)).toBe("agent_performance");
  });

  it("each report's own check equals the tab gate", () => {
    for (const r of PLACEMENT_REPORT_TYPES) {
      expect(r.canRun(exec)).toBe(true);
      expect(r.canRun(rsc)).toBe(false);
    }
    expect(allowedPlacementReports(rsc)).toEqual([]);
  });

  it("the route still renders the original Agent Performance page unchanged", () => {
    const routes = fs.readFileSync(path.join(root, "src/AuthenticatedRoutes.jsx"), "utf8");
    expect(routes).toMatch(/<Route path="\/agent-metrics" element={<PlacementReports \/>} \/>/);
    const page = fs.readFileSync(path.join(pagesDir, "PlacementReports.jsx"), "utf8");
    expect(page).toMatch(/import AgentMetrics from "@\/pages\/AgentMetrics";/);
    expect(page).toMatch(/active\?\.id === "agent_performance" && <AgentMetrics \/>/);
  });

  it("the sidebar item is unchanged", () => {
    const nav = fs.readFileSync(path.join(root, "src/lib/navConfig.js"), "utf8");
    expect(nav).toMatch(/label: "Placement Reports",\s+path: "\/agent-metrics"/);
  });
});

describe("Former Residents row model (screen = export)", () => {
  it("RPC arguments per range mode", () => {
    expect(formerResidentsRpcArgs({ mode: "last60", includeDeceased: false })).toEqual({ p_include_deceased: false, p_all_time: false, p_from: null, p_to: null });
    expect(formerResidentsRpcArgs({ mode: "custom", from: "2026-01-01", to: "2026-02-01", includeDeceased: true })).toEqual({ p_include_deceased: true, p_all_time: false, p_from: "2026-01-01", p_to: "2026-02-01" });
    expect(formerResidentsRpcArgs({ mode: "all", from: "2026-01-01", includeDeceased: false })).toEqual({ p_include_deceased: false, p_all_time: true, p_from: null, p_to: null });
  });

  it("default range is 60 days back from the Pacific day", () => {
    expect(defaultRange("2026-10-23")).toEqual({ from: "2026-08-24", to: "2026-10-23" });
    expect(defaultRange("2026-03-01")).toEqual({ from: "2025-12-31", to: "2026-03-01" });
  });

  it("export rows: same order, placeholders, discharge notes kept first", () => {
    const rows = [
      { first_name: "Ann", last_name: "Lee", home_name: "#5 Peace", llc_name: "Peace LLC", discharge_date: "2026-10-01",
        discharge_type: "family", discharge_reason: "Moved closer to son", days_since_discharge: 22,
        notes: [{ note_type: "care", body: "Discharged to son", created_at: "2026-10-01T10:00:00Z" }, { note_type: "billing_general", body: "Final bill", created_at: "2026-10-05T10:00:00Z" }],
        responsible_party_name: "Bo Lee", responsible_party_relationship: "son", responsible_party_phone: "555", responsible_party_email: null },
      { first_name: "Cy", last_name: "Doe", home_name: null, discharge_date: null, notes: [], days_since_discharge: null },
    ];
    const out = toFormerResidentExport(rows);
    expect(out.headers).toEqual(FORMER_RESIDENT_HEADERS);
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]).toEqual(["Ann Lee", "#5 Peace (Peace LLC)", "2026-10-01", "family", "Moved closer to son",
      "[Care 2026-10-01] Discharged to son\n[Billing 2026-10-05] Final bill", "Bo Lee", "son", "555", "", 22]);
    expect(out.rows[1]).toEqual(["Cy Doe", HOME_NOT_RECORDED, DATE_NOT_RECORDED, "", "", "", NO_CONTACT, "", "", "", ""]);
    expect(homeLabel({ home_name: "#5 Peace" })).toBe("#5 Peace");
    expect(notesText(null)).toBe("");
  });

  it("no diagnosis / health / SSN / income column", () => {
    expect(FORMER_RESIDENT_HEADERS.join(" ").toLowerCase()).not.toMatch(/diagnos|ssn|income|health|medic/);
  });
});

describe("Former Residents column filters (screen only)", () => {
  const mk = (id, type, extra = {}) => ({
    resident_id: id, first_name: `First${id}`, last_name: `Last${id}`, discharge_type: type,
    home_name: "#5 Peace", llc_name: "Peace LLC", is_deceased: false, notes: [], discharge_reason: null, ...extra,
  });
  // Shaped like All time with the box off: no deceased rows come back from the database.
  const boxOff = [
    mk("1", "transferred", { responsible_party_name: "Bo" }), mk("2", "transferred"), mk("3", "transferred"),
    mk("4", "family", { home_name: "#9 Hill", llc_name: "Hill LLC" }), mk("5", "family"),
    mk("6", "other", { discharge_reason: "Moved closer to SON" }), mk("7", null), mk("8", null, { home_name: null }),
    mk("9", "discharged", { notes: [{ note_type: "care", body: "Went to Vita Bella", created_at: "2026-10-01" }] }),
  ];
  // Box on: the database adds deceased residents.
  const boxOn = [...boxOff, mk("10", "deceased", { is_deceased: true }), mk("11", null, { is_deceased: true }), mk("12", "deceased", { is_deceased: true })];
  const types = (rows, f, o) => applyFormerResidentFilters(rows, { ...EMPTY_FILTERS, ...f }, o).map(r => r.resident_id);

  it("default: nothing filtered, every row shown in the same order", () => {
    expect(isFormerResidentFilterActive(EMPTY_FILTERS)).toBe(false);
    expect(applyFormerResidentFilters(boxOff, EMPTY_FILTERS, { includeDeceased: false })).toEqual(boxOff);
    expect(applyFormerResidentFilters(boxOn, EMPTY_FILTERS, { includeDeceased: true })).toEqual(boxOn);
  });

  it("type filter narrows correctly", () => {
    expect(types(boxOff, { types: ["transferred"] })).toEqual(["1", "2", "3"]);
    expect(types(boxOff, { types: ["family"] })).toEqual(["4", "5"]);
    expect(types(boxOff, { types: ["transferred", "family"] })).toEqual(["1", "2", "3", "4", "5"]);
    expect(types(boxOff, { types: [] })).toEqual([]);
    expect(isFormerResidentFilterActive({ ...EMPTY_FILTERS, types: ["family"] })).toBe(true);
  });

  it('"Not recorded" matches rows with no type', () => {
    expect(types(boxOff, { types: [NOT_RECORDED_TYPE] })).toEqual(["7", "8"]);
    expect(types(boxOn, { types: [NOT_RECORDED_TYPE] }, { includeDeceased: true })).toEqual(["7", "8", "11"]);
    const opt = formerResidentFilterOptions(boxOff).types.find(o => o.value === NOT_RECORDED_TYPE);
    expect(opt).toEqual({ value: NOT_RECORDED_TYPE, label: "Not recorded", count: 2 });
  });

  it("Deceased option appears only when Include deceased is ticked", () => {
    expect(formerResidentFilterOptions(boxOff, { includeDeceased: false }).types.map(o => o.label))
      .toEqual(["Discharged", "Family", "Other", "Transferred", "Not recorded"]);
    // Even if deceased rows were somehow present, the option stays hidden without the box.
    expect(formerResidentFilterOptions(boxOn, { includeDeceased: false }).types.map(o => o.label)).not.toContain("Deceased");
    const on = formerResidentFilterOptions(boxOn, { includeDeceased: true }).types;
    expect(on.find(o => o.label === "Deceased")).toEqual({ value: "deceased", label: "Deceased", count: 2 });
    expect(types(boxOn, { types: ["deceased"] }, { includeDeceased: true })).toEqual(["10", "12"]);
  });

  it("filters never add rows and never bring back deceased without the box", () => {
    expect(types(boxOn, {}, { includeDeceased: false })).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(types(boxOn, { types: ["deceased", NOT_RECORDED_TYPE] }, { includeDeceased: false })).toEqual(["7", "8"]);
    for (const f of [{ types: ["transferred"] }, { homes: ["#9 Hill (Hill LLC)"] }, { contact: [CONTACT_NO] }, { name: "first1" }]) {
      const out = applyFormerResidentFilters(boxOff, { ...EMPTY_FILTERS, ...f }, {});
      expect(out.every(r => boxOff.includes(r))).toBe(true);
      expect(out.length).toBeLessThanOrEqual(boxOff.length);
    }
  });

  it("home, contact and text filters", () => {
    const opts = formerResidentFilterOptions(boxOff);
    expect(opts.homes).toEqual([
      { value: "#5 Peace (Peace LLC)", label: "#5 Peace (Peace LLC)", count: 7 },
      { value: "#9 Hill (Hill LLC)", label: "#9 Hill (Hill LLC)", count: 1 },
      { value: HOME_NOT_RECORDED, label: HOME_NOT_RECORDED, count: 1 },
    ]);
    expect(opts.contact).toEqual([
      { value: CONTACT_YES, label: "Has contact", count: 1 },
      { value: CONTACT_NO, label: NO_CONTACT, count: 8 },
    ]);
    expect(types(boxOff, { homes: [HOME_NOT_RECORDED] })).toEqual(["8"]);
    expect(types(boxOff, { contact: [CONTACT_YES] })).toEqual(["1"]);
    expect(types(boxOff, { name: "LAST4" })).toEqual(["4"]);
    expect(types(boxOff, { reason: "closer to son" })).toEqual(["6"]);
    expect(types(boxOff, { notes: "vita bella" })).toEqual(["9"]);
    expect(types(boxOff, { name: "   " })).toEqual(boxOff.map(r => r.resident_id));
    expect(isFormerResidentFilterActive({ ...EMPTY_FILTERS, notes: "x" })).toBe(true);
  });

  it("exports respect filters: same rows, same order as on screen", () => {
    const f = { ...EMPTY_FILTERS, types: ["transferred", "family"], contact: [CONTACT_NO] };
    const onScreen = applyFormerResidentFilters(boxOff, f, { includeDeceased: false });
    const out = formerResidentsExportPayload(boxOff, f, { includeDeceased: false });
    expect(out.rows.map(r => r[0])).toEqual(onScreen.map(r => `${r.first_name} ${r.last_name}`));
    expect(out.rows.map(r => r[0])).toEqual(["First2 Last2", "First3 Last3", "First4 Last4", "First5 Last5"]);
    expect(out).toEqual(toFormerResidentExport(onScreen));
    expect(formerResidentsExportPayload(boxOff, EMPTY_FILTERS, {})).toEqual(toFormerResidentExport(boxOff));
  });
});
