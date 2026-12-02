import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The Finance Dashboard's facility dropdown narrows the Reserve Planning
// per-home table and completeness banner. The LLC roll-up stays LLC-level and
// always lists every LLC. Server-rendered against a synthetic RPC payload
// shaped like get_reserve_targets (29 homes, one of them "#31 Abundant Peace").

// src/lib/utils.js reads window.self/top at module load; stub it before imports.
vi.hoisted(() => {
  const win = {};
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

const ABUNDANT_PEACE_ID = "0d81c832-0670-42ca-9380-7f64c5b2ebb2";

const homes = Array.from({ length: 29 }, (_, i) => {
  const isAbundant = i === 28;
  return {
    facility_id: isAbundant ? ABUNDANT_PEACE_ID : `home-${i + 1}`,
    facility_name: isAbundant ? "#31 Abundant Peace" : `#${i + 1} Test Home ${i + 1}`,
    llc_id: `LLC-${String((i % 3) + 1).padStart(4, "0")}`,
    // One complete home so the "all" banner reads "28 of 29".
    is_complete: i === 0,
    missing: i === 0 ? [] : ["insurance"],
    monthly_reserve: 1000 + i,
    reserve_target: (1000 + i) * 3,
    components: {
      payroll: { status: "partial" },
      rent: { status: "bank_history" },
      insurance: { status: i === 0 ? "ok" : "missing" },
      utilities: { status: "bank_history" },
      opex: { status: "partial" },
    },
  };
});

const llcs = ["LLC-0001", "LLC-0002", "LLC-0003"].map((id) => ({
  llc_id: id,
  llc_name: `${id} Name`,
  homes: 10,
  homes_incomplete: 9,
  is_complete: false,
  reserve_target: 30000,
  corporate_monthly: 100,
  bed_lease: { amount: null },
  cash: { present: false },
  coverage_ratio: null,
}));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
// The seat looking at the page. Lease records are limited to five roles (migration 20261203140000); the first describes run as a seat that can read them,
// exactly as before the change.
const seat = vi.hoisted(() => ({ functionalRole: "executive_director" }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: seat.functionalRole }) }));
const queryOptions = vi.hoisted(() => []);
vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts) => { queryOptions.push(opts); return { data: { facilities: homes, llcs }, isPending: false, error: null }; },
}));

const { default: ReservePlanningSection } = await import("../ReservePlanningSection.jsx");

const render = (props) => renderToStaticMarkup(<ReservePlanningSection {...props} />);
const homeRowCount = (html) => homes.filter((h) => html.includes(`>${h.facility_name}<`)).length;

describe("ReservePlanningSection facility filter", () => {
  it("All Facilities: shows all 29 homes and the unfiltered banner (unchanged)", () => {
    for (const html of [render({}), render({ facilityId: "all" })]) {
      expect(homeRowCount(html)).toBe(29);
      expect(html).toContain("28 of 29 homes");
      expect(html).not.toContain("LLC roll-up always shows all LLCs.");
      for (const l of llcs) expect(html).toContain(l.llc_id);
    }
  });

  it("#31 Abundant Peace: shows only that home; banner counts 1 of 1; LLC roll-up still lists every LLC", () => {
    const html = render({ facilityId: ABUNDANT_PEACE_ID });
    expect(homeRowCount(html)).toBe(1);
    expect(html).toContain(">#31 Abundant Peace<");
    expect(html).toContain("1 of 1 homes");
    expect(html).not.toContain("of 29 homes");
    expect(html).toContain("LLC roll-up always shows all LLCs.");
    for (const l of llcs) expect(html).toContain(l.llc_id);
  });

  it("home not in the RPC result: shows an EmptyState, not a blank table", () => {
    const html = render({ facilityId: "not-a-reserve-home" });
    expect(homeRowCount(html)).toBe(0);
    expect(html).toContain("No reserve data for this home");
    expect(html).not.toContain("Monthly reserve");
    for (const l of llcs) expect(html).toContain(l.llc_id);
  });
});

// ── Role ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// get_reserve_targets is SECURITY INVOKER and reads facility_lease. Measured on live (rolled-back dry run, 2026-12-02): for a role
// that cannot read leases it returned 1 home instead of 29, so any list it gives such a role is partial. Those roles get one
// sentence and nothing else, and the RPC is never requested.
describe("ReservePlanningSection: a role that cannot read leases", () => {
  const READERS = ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator"];
  const BLIND = ["compliance_manager", "home_director", "placement_agent", "home_admin", "caregiver", "it_department", null, undefined, "not_a_role"];
  const as = (role, props = {}) => { seat.functionalRole = role; queryOptions.length = 0; return render(props); };

  it("a seat that can read leases sees exactly what it saw before and the query runs", () => {
    for (const r of READERS) {
      const html = as(r);
      expect(html, r).not.toContain("not available for your role");
      expect(homeRowCount(html)).toBe(29);
      expect(html).toContain("28 of 29 homes");
      expect(html).toContain("LLC Roll-Up");
      expect(queryOptions[0].enabled).toBe(true);
    }
  });

  it("every other seat gets the one sentence, no home, no LLC row, no table, no figure and no selector", () => {
    for (const r of BLIND) {
      const html = as(r);
      expect(html, String(r)).toContain("Reserve planning is not available for your role.");
      expect(html).toContain('data-testid="reserve-planning-unavailable"');
      expect(homeRowCount(html)).toBe(0);
      for (const text of ["LLC Roll-Up", "Monthly reserve", "3-month target", "Trailing", "<table", "$", "incomplete", "Insufficient data"]) {
        expect(html, `${r}: ${text}`).not.toContain(text);
      }
      for (const l of llcs) expect(html).not.toContain(l.llc_id);
    }
  });

  it("the query is DISABLED for those seats, so the partial answer is never requested", () => {
    for (const r of BLIND) {
      as(r);
      expect(queryOptions[0].enabled, String(r)).toBe(false);
    }
  });

  it("the facility filter does not bring the section back for a locked-out seat", () => {
    const html = as("placement_agent", { facilityId: ABUNDANT_PEACE_ID });
    expect(html).toContain("Reserve planning is not available for your role.");
    expect(homeRowCount(html)).toBe(0);
  });
});
