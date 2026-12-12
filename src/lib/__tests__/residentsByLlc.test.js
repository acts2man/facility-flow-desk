/** @vitest-environment jsdom */
// jsdom only because this file imports the real ReportTypeSelector, whose shadcn
// Select pulls in src/lib/utils.js and its top-level `window` read. The rules
// under test are pure.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildResidentsByLlcRows, groupRowsByLlc, buildResidentsByLlcExport, totalResidents,
  placementTypeLabel, residentDisplayName, matchesStatusFilter,
  STATUS_FILTERS, DEFAULT_STATUS_FILTER, EXPORT_HEADERS, NO_ROOM,
} from "@/lib/residentsByLlc";
import { REPORT_TYPES, getAllowedGroups } from "@/components/finance/ReportTypeSelector";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// ── Fixtures ────────────────────────────────────────────────────────────────
// LLC-0002 has a DBA name; LLC-0013 has none (both shapes exist on live).
const LLCS = [
  { id: "u1", llc_id: "LLC-0002", name: "1 North American Investment Company LLC", dba_name: "Abundant Peace" },
  { id: "u2", llc_id: "LLC-0013", name: "Sacramento Senior Care LLC", dba_name: null },
  { id: "u3", llc_id: "LLC-0099", name: "Empty Holdings LLC", dba_name: null },
];

const FACILITIES = [
  { id: "f1", name: "#7 Abundant Peace I", display_name: "Abundant Peace I", llc_id: "LLC-0002", status: "active" },
  { id: "f2", name: "#23 Sac Senior Care II", display_name: "", llc_id: "LLC-0013", status: "active" },
];

const ROOMS = [
  { id: "r1", facility_id: "f1", room_number: "101" },
  { id: "r2", facility_id: "f2", room_number: "2B" },
];

const RESIDENTS = [
  { id: "p1", first_name: "Jane",  last_name: "Doe",    status: "active", llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: "r1", move_in_date: "2026-03-04", placement_type: "in_house" },
  { id: "p2", first_name: "Alan",  last_name: "Adams",  status: "active", llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: null,  move_in_date: null,         placement_type: null },
  { id: "p3", first_name: "Carl",  last_name: "Carter", status: "active", llc_id: "LLC-0013", assigned_facility_id: "f2", assigned_room_id: "r2", move_in_date: "2025-11-20", placement_type: "bed_lease" },
  { id: "p4", first_name: "Dina",  last_name: "Dunn",   status: "discharged", llc_id: "LLC-0013", assigned_facility_id: "f2", assigned_room_id: "r2", move_in_date: "2024-01-02", placement_type: "in_house" },
  { id: "p5", first_name: "Eli",   last_name: "Evans",  status: "deceased",   llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: "r1", move_in_date: "2023-06-06", placement_type: "in_house" },
  { id: "p6", first_name: "Fay",   last_name: "Ford",   status: "pending",    llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: "r1", move_in_date: "2026-12-01", placement_type: "in_house" },
  // Soft-deleted: never appears under any filter.
  { id: "p7", first_name: "Gus",   last_name: "Gray",   status: "active", llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: "r1", move_in_date: "2026-01-01", placement_type: "in_house", is_soft_deleted: true },
];

const base = (over = {}) => buildResidentsByLlcRows({
  residents: RESIDENTS, facilities: FACILITIES, rooms: ROOMS, llcs: LLCS, ...over,
});

// ── The dropdown entry ──────────────────────────────────────────────────────
describe("the Report Type dropdown entry", () => {
  const entry = REPORT_TYPES.find(r => r.id === "residents_by_llc");

  it("exists exactly once, labelled 'Residents by LLC'", () => {
    expect(REPORT_TYPES.filter(r => r.id === "residents_by_llc")).toHaveLength(1);
    expect(entry.label).toBe("Residents by LLC");
  });

  it("sits in the Resident Data group, beside the other resident reports", () => {
    expect(entry.group).toBe("Resident Data");
    const residentData = REPORT_TYPES.filter(r => r.group === "Resident Data").map(r => r.id);
    expect(residentData).toContain("insurance_policies");
    expect(residentData).toContain("transportation");
    expect(residentData).toContain("lic_602_compliance");
  });

  it("every report id is still unique", () => {
    expect(new Set(REPORT_TYPES.map(r => r.id)).size).toBe(REPORT_TYPES.length);
  });

  it("widens nobody: it is visible exactly to the roles that already see Resident Data", () => {
    const roles = [
      "executive_director", "compliance_manager", "app_manager", "accounting_manager",
      "home_admin", "home_director", "caregiver", "placement_agent", "resident_services_coordinator",
    ];
    for (const role of roles) {
      const groups = getAllowedGroups(role, "user");
      expect(groups.includes("Resident Data")).toBe(groups.includes(entry.group));
    }
    // A placement agent sees no report group at all, this one included.
    expect(getAllowedGroups("placement_agent", "user")).toEqual([]);
  });
});

// ── Page wiring ─────────────────────────────────────────────────────────────
describe("the Financial Reports page wiring", () => {
  const page = read("src/pages/FinanceReports.jsx");

  it("renders the report and treats it as a resident-data report", () => {
    expect(page).toContain('const isResidentsByLlc     = reportType === "residents_by_llc"');
    expect(page).toContain("<ResidentsByLlcReport");
    // Part of isResidentDataReport, so the invoice table does not also render.
    const line = page.split("\n").find(l => l.includes("const isResidentDataReport"));
    expect(line).toContain("isResidentsByLlc");
    // Takes the typed search text and the page's Home picker.
    const search = page.split("\n").find(l => l.includes("const isResidentSearchReport"));
    expect(search).toContain("isResidentsByLlc");
    const home = page.split("\n").find(l => l.includes("const isHomeScopedReport"));
    expect(home).toContain("isResidentsByLlc");
  });

  it("reuses the shared report framework rather than a private one", () => {
    const component = read("src/components/finance/ResidentsByLlcReport.jsx");
    expect(component).toContain('from "@/lib/reportExporters"');   // CSV / XLSX / PDF
    expect(component).toContain('from "@/lib/reportScope"');       // scope caption + LLC codes
    expect(component).toContain('from "@/components/ui/table"');   // shared table
    expect(component).toContain('from "@/lib/llcLabel"');          // LLC naming
  });

  it("is read-only — no write of any kind", () => {
    const component = read("src/components/finance/ResidentsByLlcReport.jsx");
    const logic = read("src/lib/residentsByLlc.js");
    for (const src of [component, logic]) {
      expect(src).not.toMatch(/\.(create|update|delete|upsert|insert)\s*\(/);
      expect(src).not.toMatch(/useMutation/);
      expect(src).not.toMatch(/\.rpc\s*\(/);
    }
  });

  it("names no real person", () => {
    const component = read("src/components/finance/ResidentsByLlcReport.jsx");
    const logic = read("src/lib/residentsByLlc.js");
    for (const src of [component, logic]) expect(src).not.toMatch(/Troy|Johnson/i);
  });
});

// ── Status filter ───────────────────────────────────────────────────────────
describe("the Status filter", () => {
  it("defaults to Active, and offers Discharged, Deceased and All", () => {
    expect(DEFAULT_STATUS_FILTER).toBe("active");
    expect(STATUS_FILTERS.map(s => s.value)).toEqual(["active", "discharged", "deceased", "all"]);
  });

  it("Active keeps only status 'active', soft-deleted rows excluded", () => {
    const rows = base();
    // Sorted once across every LLC: Adams, Carter, Doe.
    expect(rows.map(r => r.residentId)).toEqual(["p2", "p3", "p1"]);
    expect(rows.every(r => r.status === "active")).toBe(true);
    expect(rows.map(r => r.residentId)).not.toContain("p7");
  });

  it("Discharged and Deceased each keep only their own status", () => {
    expect(base({ statusFilter: "discharged" }).map(r => r.residentId)).toEqual(["p4"]);
    expect(base({ statusFilter: "deceased" }).map(r => r.residentId)).toEqual(["p5"]);
  });

  it("All keeps every status, 'pending' included, but never a soft-deleted row", () => {
    const ids = base({ statusFilter: "all" }).map(r => r.residentId);
    expect(ids.sort()).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(matchesStatusFilter({ status: "pending" }, "all")).toBe(true);
    expect(matchesStatusFilter({ status: "pending" }, "active")).toBe(false);
  });

  it("a missing is_soft_deleted column counts as live, never as deleted", () => {
    const rows = buildResidentsByLlcRows({
      residents: [{ id: "x", first_name: "No", last_name: "Flag", status: "active", llc_id: "LLC-0002" }],
      facilities: FACILITIES, rooms: ROOMS, llcs: LLCS,
    });
    expect(rows).toHaveLength(1);
  });
});

// ── Columns ─────────────────────────────────────────────────────────────────
describe("the columns", () => {
  const rows = base();
  const doe = rows.find(r => r.residentId === "p1");
  const adams = rows.find(r => r.residentId === "p2");
  const carter = rows.find(r => r.residentId === "p3");

  it("names the resident 'Last, First' and sorts on it", () => {
    expect(doe.name).toBe("Doe, Jane");
    expect(rows.map(r => r.name)).toEqual(["Adams, Alan", "Carter, Carl", "Doe, Jane"]);
    expect(residentDisplayName({ last_name: "Solo" })).toBe("Solo");
    expect(residentDisplayName({})).toBe("(no name)");
  });

  it("shows the LLC by name — never a bare code", () => {
    expect(doe.llcName).toBe("Abundant Peace");           // DBA wins
    expect(carter.llcName).toBe("Sacramento Senior Care LLC"); // no DBA -> legal name
    for (const r of rows) expect(r.llcName).not.toMatch(/^LLC-\d+$/);
  });

  it("falls back to the code only when the LLC row is unknown", () => {
    const rows2 = buildResidentsByLlcRows({
      residents: [{ id: "z", first_name: "Un", last_name: "Known", status: "active", llc_id: "LLC-9999" }],
      facilities: FACILITIES, rooms: ROOMS, llcs: LLCS,
    });
    expect(rows2[0].llcName).toBe("LLC-9999");
  });

  it("uses facility display_name, falling back to name with the #NN prefix stripped", () => {
    expect(doe.home).toBe("Abundant Peace I");
    expect(carter.home).toBe("Sac Senior Care II");
  });

  it("shows the room number, or a dash when there is none", () => {
    expect(doe.room).toBe("101");
    expect(adams.room).toBe(NO_ROOM);
  });

  it("keeps the raw move-in date (null when absent) for the caller to format", () => {
    expect(doe.moveInDate).toBe("2026-03-04");
    expect(adams.moveInDate).toBeNull();
  });

  it("labels placement type, and says 'Not set' rather than guessing 'In house'", () => {
    expect(doe.placementLabel).toBe("In house");
    expect(carter.placementLabel).toBe("Bed lease");
    expect(adams.placementLabel).toBe("Not set");
    expect(placementTypeLabel("transferred")).toBe("Transferred");
    expect(placementTypeLabel(null)).toBe("Not set");
    expect(placementTypeLabel("   ")).toBe("Not set");
    expect(placementTypeLabel("some_new_value")).toBe("Some new value");
  });
});

// ── Scope, LLC filter, home filter, search ──────────────────────────────────
describe("narrowing", () => {
  it("the page's LLC scope drops residents outside it", () => {
    const rows = base({ scopedLLCCodes: new Set(["LLC-0013"]) });
    expect(rows.map(r => r.residentId)).toEqual(["p3"]);
  });

  it("a null scope means no narrowing (buildScopedLLCCodes's contract)", () => {
    expect(base({ scopedLLCCodes: null })).toHaveLength(3);
  });

  it("the in-report LLC filter keeps one LLC; 'all' keeps every one", () => {
    expect(base({ llcFilter: "LLC-0002" }).map(r => r.residentId)).toEqual(["p2", "p1"]); // Adams, Doe
    expect(base({ llcFilter: "all" })).toHaveLength(3);
  });

  it("the LLC filter cannot widen the page scope", () => {
    const rows = base({ scopedLLCCodes: new Set(["LLC-0013"]), llcFilter: "LLC-0002" });
    expect(rows).toHaveLength(0);
  });

  it("the home and single-resident filters each narrow to one key", () => {
    expect(base({ facilityId: "f2" }).map(r => r.residentId)).toEqual(["p3"]);
    expect(base({ residentId: "p1" }).map(r => r.residentId)).toEqual(["p1"]);
  });

  it("search matches resident name, home, room, and either LLC name or its code", () => {
    expect(base({ search: "doe" }).map(r => r.residentId)).toEqual(["p1"]);
    expect(base({ search: "jane" }).map(r => r.residentId)).toEqual(["p1"]);
    expect(base({ search: "Sac Senior" }).map(r => r.residentId)).toEqual(["p3"]);
    expect(base({ search: "2B" }).map(r => r.residentId)).toEqual(["p3"]);
    expect(base({ search: "abundant peace" }).map(r => r.residentId)).toEqual(["p2", "p1"]);
    expect(base({ search: "1 north american" }).map(r => r.residentId)).toEqual(["p2", "p1"]); // the legal name matches too
    expect(base({ search: "LLC-0013" }).map(r => r.residentId)).toEqual(["p3"]);
    expect(base({ search: "nobody" })).toHaveLength(0);
  });
});

// ── Grouping, counts, total ─────────────────────────────────────────────────
describe("grouping and totals", () => {
  it("groups by LLC with a count each, ordered by the name shown", () => {
    const groups = groupRowsByLlc(base());
    expect(groups.map(g => [g.llcName, g.count])).toEqual([
      ["Abundant Peace", 2],
      ["Sacramento Senior Care LLC", 1],
    ]);
    expect(groups[0].rows.map(r => r.name)).toEqual(["Adams, Alan", "Doe, Jane"]);
  });

  it("the grand total is the sum of the group counts", () => {
    const groups = groupRowsByLlc(base());
    expect(totalResidents(groups)).toBe(3);
    expect(totalResidents(groups)).toBe(base().length);
  });

  it("hides LLCs with no residents by default, and lists them when asked", () => {
    const rows = base();
    expect(groupRowsByLlc(rows).map(g => g.llcName)).not.toContain("Empty Holdings LLC");

    const withEmpty = groupRowsByLlc(rows, { includeEmpty: true, llcs: LLCS });
    expect(withEmpty.map(g => g.llcName)).toContain("Empty Holdings LLC");
    expect(withEmpty.find(g => g.llcName === "Empty Holdings LLC").count).toBe(0);
    // An empty heading adds nothing to the total.
    expect(totalResidents(withEmpty)).toBe(3);
  });

  it("an empty LLC outside the scope or the LLC filter is not listed either", () => {
    const rows = base();
    const scoped = groupRowsByLlc(rows, { includeEmpty: true, llcs: LLCS, scopedLLCCodes: new Set(["LLC-0002", "LLC-0013"]) });
    expect(scoped.map(g => g.llcName)).not.toContain("Empty Holdings LLC");
    const filtered = groupRowsByLlc(base({ llcFilter: "LLC-0002" }), { includeEmpty: true, llcs: LLCS, llcFilter: "LLC-0002" });
    expect(filtered.map(g => g.llcName)).toEqual(["Abundant Peace"]);
  });
});

// ── Export ──────────────────────────────────────────────────────────────────
describe("the export payload", () => {
  const payload = buildResidentsByLlcExport(groupRowsByLlc(base()));

  it("carries one line per resident plus a grand-total line", () => {
    expect(payload.headers).toEqual(EXPORT_HEADERS);
    expect(payload.rows).toHaveLength(4); // 3 residents + total
    expect(payload.rows[0]).toEqual(["Abundant Peace", "Adams, Alan", "Abundant Peace I", "—", "", "Not set", "Active"]);
    expect(payload.rows.at(-1)[0]).toBe("Grand total — 3 residents");
  });

  it("every line has as many cells as there are headers", () => {
    for (const row of payload.rows) expect(row).toHaveLength(EXPORT_HEADERS.length);
  });

  it("names the LLC, never the code", () => {
    for (const row of payload.rows) expect(row[0]).not.toMatch(/^LLC-\d+$/);
  });

  it("says '1 resident' in the singular", () => {
    const one = buildResidentsByLlcExport(groupRowsByLlc(base({ residentId: "p1" })));
    expect(one.rows.at(-1)[0]).toBe("Grand total — 1 resident");
  });
});
