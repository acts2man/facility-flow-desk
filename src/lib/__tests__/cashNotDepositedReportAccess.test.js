import { describe, it, expect } from "vitest";
import {
  canAccess, canViewCashNotDepositedReport, CASH_NOT_DEPOSITED_PATH,
} from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import {
  toReportRows, filterReportRows, reportTotals, indexAllocations,
  CND_CSV_HEADERS, cndCsvRow,
} from "@/lib/cashNotDepositedReport";

// Cash Not Deposited per Home is executive-only by the owner's decision
// (2026-10-08): PRIMARY functional role executive_director or app_manager.
// Everyone else loses the sidebar item, the global-search entry and the route.
const P = CASH_NOT_DEPOSITED_PATH;

// The nine seats the decision named, with the platform role, additional roles
// and tab_access they carry in production (user_profile + functional_assignment,
// read 2026-10-07).
const ALLOWED = [
  { name: "Troy Johnson", role: "app_manager", platform: "admin", extra: [], tabs: [] },
  { name: "Mark LaBella", role: "executive_director", platform: "admin", extra: [], tabs: [] },
  { name: "Javier Castro", role: "executive_director", platform: "admin", extra: [], tabs: [] },
  { name: "Nina Johnson", role: "executive_director", platform: "admin", extra: ["operations"], tabs: [] },
];
const BLOCKED = [
  { name: "Esther Waqalala", role: "office_manager", platform: "user",
    extra: ["resident_services_coordinator", "placement_agent", "accounting_manager"],
    tabs: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities", "Workforce"] },
  { name: "Desiree Morales", role: "accounting_manager", platform: "user",
    extra: ["resident_services_coordinator", "placement_agent"],
    tabs: ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"] },
  { name: "Alyssa Kerswell", role: "resident_services_coordinator", platform: "user",
    extra: ["placement_agent", "accounting_manager"],
    tabs: ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"] },
  { name: "Julie Vunimatana", role: "compliance_manager", platform: "user", extra: [],
    tabs: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] },
  { name: "Pio Ratu Vunimatana", role: "compliance_manager", platform: "user", extra: [],
    tabs: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] },
];

const navHasIt = (u) =>
  buildNavGroups(u.role, u.platform, u.extra, u.tabs).flatMap(g => g.items).some(i => i.path === P);

// The exact page filter useGlobalSearch applies (src/hooks/useGlobalSearch.js):
// a page entry is offered only when canAccess(role, platformRole, basePath,
// additionalRoles) is true. The hook cannot run headless; this is its predicate.
const searchOffersIt = (u) =>
  SEARCHABLE_PAGES
    .filter(p => p.path.split("?")[0] === P)
    .some(p => canAccess(u.role, u.platform, p.path.split("?")[0], u.extra));

describe("canViewCashNotDepositedReport", () => {
  it("is true only for executive_director and app_manager", () => {
    expect(canViewCashNotDepositedReport("executive_director")).toBe(true);
    expect(canViewCashNotDepositedReport("app_manager")).toBe(true);
    for (const r of ["office_manager", "compliance_manager", "accounting_manager",
      "resident_services_coordinator", "placement_agent", "home_director", "home_admin",
      "caregiver", "it_department", null, undefined, ""]) {
      expect(canViewCashNotDepositedReport(r), String(r)).toBe(false);
    }
  });
});

describe("the four allowed seats", () => {
  for (const u of ALLOWED) {
    it(`${u.name} (${u.role}) gets the route, the sidebar item and the search entry`, () => {
      expect(canAccess(u.role, u.platform, P, u.extra, u.tabs)).toBe(true);
      expect(navHasIt(u)).toBe(true);
      expect(searchOffersIt(u)).toBe(true);
    });
  }
});

describe("the five blocked seats", () => {
  for (const u of BLOCKED) {
    it(`${u.name} (${u.role}) is denied the route, the sidebar item and the search entry`, () => {
      expect(canAccess(u.role, u.platform, P, u.extra, u.tabs)).toBe(false);
      expect(navHasIt(u)).toBe(false);
      expect(searchOffersIt(u)).toBe(false);
    });
  }
});

describe("nothing else can widen the gate", () => {
  const OTHERS = ["office_manager", "compliance_manager", "accounting_manager",
    "resident_services_coordinator", "placement_agent", "home_director", "home_admin",
    "caregiver", "it_department"];

  it("a tab_access grant for Reports / Finance does not unlock it", () => {
    for (const r of OTHERS) {
      expect(canAccess(r, "user", P, [], ["Reports", "Finance", P]), r).toBe(false);
      expect(navHasIt({ role: r, platform: "user", extra: [], tabs: ["Reports", "Finance"] }), r).toBe(false);
    }
  });

  it("executive_director as an ADDITIONAL role does not unlock it", () => {
    expect(canAccess("accounting_manager", "user", P, ["executive_director", "app_manager"], [])).toBe(false);
  });

  it("platform admin does not unlock it without the functional role", () => {
    expect(canAccess("office_manager", "admin", P, [], [])).toBe(false);
    expect(canAccess(null, "admin", P, [], [])).toBe(false); // no-role platform admin fallback
  });

  it("case and trailing-slash variants of the URL resolve to the same gate", () => {
    // React Router matches routes case-insensitively and ignores a trailing slash.
    for (const variant of ["/cash-not-deposited/", "/Cash-Not-Deposited", "/CASH-NOT-DEPOSITED//"]) {
      expect(canAccess("compliance_manager", "user", variant, [], []), variant).toBe(false);
      expect(canAccess("office_manager", "user", variant, [], []), variant).toBe(false);
      expect(canAccess("executive_director", "admin", variant, [], []), variant).toBe(true);
    }
  });

  it("does not touch neighbouring Reports pages", () => {
    // accounting_manager keeps the PNI Outstanding report it had before.
    expect(canAccess("accounting_manager", "user", "/reports/pni-outstanding", [], [])).toBe(true);
    expect(canAccess("office_manager", "user", "/payout-summary", [], [])).toBe(true);
  });
});

describe("report helpers", () => {
  const payments = [
    { id: "p1", payment_date: "2026-03-01", llc_id: "LLC-1", facility_id: "f1", resident_id: "r1",
      amount: "100.10", cash_taken_by: "Mark LaBella", cash_disposition: "owner_draw", reference_number: "11", notes: "n1" },
    { id: "p2", payment_date: "2026-04-01", llc_id: "LLC-2", amount: 50, cash_taken_by: "Placed in MJ envelope",
      cash_disposition: "1099" },
    { id: "p3", payment_date: "2026-04-02", amount: 999, is_soft_deleted: true },
    { id: "p4", payment_date: "2025-12-31", amount: 7 },
  ];
  const pni = [
    { id: "t1", transaction_date: "2026-05-01", txn_type: "deposit", llc_id: "LLC-1", amount: 150, cash_taken_by: "X" },
    { id: "t2", transaction_date: "2026-05-02", txn_type: "deposit", amount: 10, voided_at: "2026-05-03" },
    { id: "t3", transaction_date: "2026-05-02", txn_type: "purchase", amount: 10 },
  ];
  const alloc = indexAllocations([
    { payment_id: "p1", recipient_name: "Mark LaBella", amount: 50.05 },
    { payment_id: "p1", recipient_name: "Javier Castro", amount: 50.05 },
    { pni_transaction_id: "t1", recipient_name: "Javier Castro", amount: 75 },
  ]);

  it("keeps live rows only and drops the disposition from the row shape", () => {
    const rows = toReportRows(payments, pni);
    expect(rows.map(r => r.id)).toEqual(["p1", "p2", "p4", "t1"]);
    for (const r of rows) expect(r).not.toHaveProperty("cash_disposition");
  });

  it("totals Entries, PNI count and Total over the date range", () => {
    const rows = filterReportRows(toReportRows(payments, pni), { dateFrom: "2026-01-01", dateTo: "2026-10-08" }, alloc);
    expect(reportTotals(rows)).toEqual({ count: 3, pniCount: 1, total: 300.1 });
  });

  it("Allocated-to filter matches a row when ANY split row names the recipient", () => {
    const rows = toReportRows(payments, pni);
    expect(filterReportRows(rows, { recipientFilter: "Javier Castro" }, alloc).map(r => r.id)).toEqual(["p1", "t1"]);
  });

  it("CSV has the previous columns minus Disposition, in the same order", () => {
    const PREVIOUS = ["LLC", "Home", "Resident", "Source", "Date", "Amount", "Cash Taken By",
      "Allocated To", "Disposition", "Reference / Check #", "Notes"];
    expect(CND_CSV_HEADERS).toEqual(PREVIOUS.filter(h => h !== "Disposition"));
    const [p1] = toReportRows(payments, []);
    const line = cndCsvRow(p1, { llc: "L", home: "H", resident: "R", allocRows: alloc.get("p1") });
    expect(line).toEqual(["L", "H", "R", "Payment", "2026-03-01", "100.10", "Mark LaBella",
      "Javier Castro $50.05 · Mark LaBella $50.05", "11", "n1"]);
    expect(line).toHaveLength(CND_CSV_HEADERS.length);
  });
});
