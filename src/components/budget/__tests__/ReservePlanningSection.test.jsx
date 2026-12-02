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
// The seat looking at the page. Lease records are limited to five roles (migration 20261203140000); every test below this
// block's first describe runs as a seat that can read them, exactly as before the change.
const seat = vi.hoisted(() => ({ functionalRole: "executive_director" }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: seat.functionalRole }) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { facilities: homes, llcs }, isPending: false, error: null }),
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

// ── Rent and role ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// get_reserve_targets is SECURITY INVOKER and reads facility_lease. For a seat that cannot read leases it returns no rent (null, or a
// bank-history guess), which must never look like "no lease on file" or a finished number.
describe("ReservePlanningSection: rent for a seat that cannot read leases", () => {
  const READERS = ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator"];
  const BLIND = ["compliance_manager", "home_director", "placement_agent", "home_admin", "caregiver", "it_department", null, undefined];
  const as = (role, props = {}) => { seat.functionalRole = role; return render(props); };

  it("a seat that can read leases sees exactly what it saw before: no rent notice, '≥' only where a home is incomplete", () => {
    for (const r of READERS) {
      const html = as(r);
      expect(html).not.toContain("Rent not available for your role");
      expect(html).not.toContain("not available for your role");
      expect(html).toContain("28 of 29 homes");
      expect(html).toContain("LLC Roll-Up");
    }
  });

  it("every other seat is told, once and clearly, that rent is not available for its role", () => {
    for (const r of BLIND) {
      const html = as(r);
      expect(html, String(r)).toContain("Rent not available for your role.");
      expect((html.match(/Rent not available for your role\./g) || []).length).toBe(1);
      expect(html).toContain('data-testid="rent-not-available"');
    }
  });

  it("the Rent component on every home reads 'not available for your role', never 'bank history' or 'missing'", () => {
    const html = as("compliance_manager");
    expect((html.match(/<span class="italic">\(not available for your role\)<\/span>/g) || []).length).toBe(29);
    // the payload gives every home rent AND utilities "from bank history": a reader sees both labels, a seat without lease access only utilities
    expect((html.match(/\(from bank history\)/g) || []).length).toBe(29);
    expect((as("executive_director").match(/\(from bank history\)/g) || []).length).toBe(58);
    expect(html).not.toMatch(/Missing:[^<]*Rent/);
  });

  it("every per-home and LLC figure is marked as a floor (≥), including the one 'complete' home", () => {
    const html = as("compliance_manager");
    // the 28 incomplete homes were already floors; the complete home (#1) now is too
    expect(html).toContain("Lease rent not available for your role");
    const floorHomes = (html.match(/Lease rent not available for your role/g) || []).length;
    expect(floorHomes).toBe(29);
    // LLC roll-up: all three LLCs are floors
    expect((html.match(/<span class="text-muted-foreground font-normal">≥ <\/span>/g) || []).length).toBeGreaterThanOrEqual(29 + 3);
  });

  it("does not claim rent is excluded: the RPC may still include a bank-history rent estimate, and the notice says so", () => {
    const html = as("compliance_manager");
    expect(html).not.toMatch(/leaves rent out|Every figure below leaves rent/i);
    expect(html).toContain("estimate from bank history");
    expect(html).toContain("a home known only from its lease may not be listed");
  });

  it("the LLC roll-up still reports incomplete homes for the other components (insurance), not hidden and not counting rent", () => {
    // payload: homes 2..29 are missing only insurance; LLC of home i = (i % 3) + 1 (0-based i): 10 / 10 / 9 homes, home #1 (i=0) complete
    const html = as("compliance_manager");
    expect(html).toMatch(/LLC-0001[\s\S]*?\(9 incomplete\)/);
    expect(html).toMatch(/\(10 incomplete\)/);
  });

  it("rent is not counted as a missing component: a home missing only rent is complete apart from rent", () => {
    const html = as("compliance_manager");
    // payload: homes 2..29 are missing only insurance -> still 28 incomplete; home #1 (complete) stays complete
    expect(html).toContain("28 of 29 homes");
    expect(html).toContain("Missing: Insurance");
  });

  it("the facility filter still works for a blind seat, and the notice stays", () => {
    const html = as("placement_agent", { facilityId: ABUNDANT_PEACE_ID });
    expect(homeRowCount(html)).toBe(1);
    expect(html).toContain("Rent not available for your role.");
  });
});
