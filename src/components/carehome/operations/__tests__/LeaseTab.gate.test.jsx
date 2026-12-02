// Operations -> Lease, by role (migration 20261203130000_facility_lease_role_gate). Server-rendered against a synthetic lease list.
//   write seats           -> Add / Edit shown
//   read-only seats       -> the same cards and history, a "View only" line, NO Add / Edit, and a truthful "No lease on file" with no button
//   every other seat      -> a notice, no query at all, never "No lease on file" / "Add lease"
//   OperationsTab         -> hides the tab itself for a seat that cannot read
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.hoisted(() => {
  const win = {};
  win.self = win;
  win.top = win;
  win.location = { search: "", href: "http://localhost/", pathname: "/", origin: "http://localhost", hostname: "localhost" };
  globalThis.window = win;
});

const state = vi.hoisted(() => ({ role: "executive_director", rows: [], queries: [], mutations: [] }));
vi.mock("@/api/base44Client", () => ({ default: { entities: {} }, base44: { entities: {} } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role }) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts) => {
    state.queries.push({ key: opts.queryKey, enabled: opts.enabled });
    return { data: opts.enabled === false ? undefined : state.rows, isLoading: false, error: null, refetch: () => {} };
  },
  useMutation: (opts) => { state.mutations.push(opts); return { mutate: () => {}, isPending: false }; },
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/carehome/operations/FacilityDocuments", () => ({ FacilityDocumentsDisclosure: () => null }));

const { default: LeaseTab } = await import("../LeaseTab.jsx");

const ACTIVE = { id: "l1", facility_id: "f1", landlord_name: "Landlord One", status: "active", monthly_rent: 1000, lease_start_date: "2025-01-01", lease_end_date: "2027-01-01" };
const ENDED = { id: "l0", facility_id: "f1", landlord_name: "Old Landlord", status: "ended", monthly_rent: 900, lease_start_date: "2023-01-01", lease_end_date: "2024-12-31" };
const render = (role, rows) => { state.role = role; state.rows = rows; state.queries = []; state.mutations = []; return renderToStaticMarkup(<LeaseTab facilityId="f1" />); };

const WRITERS = ["app_manager", "executive_director", "office_manager"];
const VIEW_ONLY = ["accounting_manager", "resident_services_coordinator"];
const BLIND = ["compliance_manager", "home_director", "placement_agent", "home_admin", "caregiver", "it_department", null, undefined, "not_a_role"];

describe("LeaseTab: write seats", () => {
  it("see the lease with Edit, and no view-only line", () => {
    for (const r of WRITERS) {
      const html = render(r, [ACTIVE, ENDED]);
      expect(html, r).toContain("Landlord One");
      expect(html).toContain("Edit");
      expect(html).not.toContain("View only");
      expect(state.queries[0].enabled).toBe(true);
    }
  });
  it("with no lease on file are offered Add lease", () => {
    for (const r of WRITERS) {
      const html = render(r, []);
      expect(html).toContain("No lease on file");
      expect(html).toContain("Add lease");
    }
  });
  it("with only ended leases are offered Add lease", () => {
    expect(render("office_manager", [ENDED])).toContain("Add lease");
  });
});

describe("LeaseTab: read-only seats", () => {
  it("see the current lease and the history, a View only line, and no Edit or Add lease", () => {
    for (const r of VIEW_ONLY) {
      const html = render(r, [ACTIVE, ENDED]);
      expect(html, r).toContain("Landlord One");
      expect(html).toContain("Old Landlord");
      expect(html).toContain("View only");
      expect(html).not.toMatch(/>\s*Edit\s*</);
      expect(html).not.toContain("Add lease");
      expect(state.queries[0].enabled).toBe(true);
    }
  });
  it("with no lease on file get the true statement and NO button", () => {
    for (const r of VIEW_ONLY) {
      const html = render(r, []);
      expect(html).toContain("No lease on file");
      expect(html).toContain("No lease has been recorded for this home yet.");
      expect(html).not.toContain("Add lease");
      expect(html).not.toContain("Record the landlord");
    }
  });
  it("with only ended leases get no Add lease", () => {
    expect(render("accounting_manager", [ENDED])).not.toContain("Add lease");
    expect(render("accounting_manager", [ENDED])).toContain("Every lease on file has ended.");
  });
});

describe("LeaseTab: every other seat", () => {
  it("gets a notice and the query is DISABLED, so the database's empty answer is never read as 'no lease'", () => {
    for (const r of BLIND) {
      const html = render(r, [ACTIVE]);
      expect(html, String(r)).toContain("Lease details are not available for your role");
      expect(state.queries[0].enabled).toBe(false);
    }
  });
  it("never shows a lease, 'No lease on file', 'No active lease', 'Add lease' or an Edit button", () => {
    for (const r of BLIND) {
      for (const rows of [[], [ACTIVE], [ENDED]]) {
        const html = render(r, rows);
        for (const text of ["Landlord One", "Old Landlord", "No lease on file", "No active lease", "Add lease", "View only"]) expect(html, `${r}: ${text}`).not.toContain(text);
        expect(html).not.toMatch(/>\s*Edit\s*</);
      }
    }
  });
});

describe("LeaseTab: saving cannot report a false success", () => {
  it("an update goes through updateLeaseRow, which fails when row security matched no row", async () => {
    const chain = (rows) => {
      const c = { update: () => c, eq: () => c, select: async () => ({ data: rows, error: null }) };
      return c;
    };
    const { supabase } = await import("@/lib/supabaseClient");
    const { updateLeaseRow } = await import("@/lib/facilityOperationsData");
    supabase.from.mockReturnValueOnce(chain([]));
    await expect(updateLeaseRow("l1", { landlord_name: "x" })).rejects.toThrow(/was not changed/);
    supabase.from.mockReturnValueOnce(chain([{ id: "l1" }]));
    await expect(updateLeaseRow("l1", { landlord_name: "x" })).resolves.toBeUndefined();
  });
});
