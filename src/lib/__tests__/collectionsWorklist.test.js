import { describe, it, expect } from "vitest";
import {
  isBatchRow,
  buildWorklistItem,
  buildWorklistItems,
  compareWorklistItems,
  groupBySection,
  worklistProgress,
  sumAmount,
  rowIdsForCases,
  SECTION_ORDER,
} from "@/lib/collectionsWorklist";
import { indexCadenceByTrack } from "@/lib/collectionsCadence";

const CADENCE = indexCadenceByTrack([
  { track: "private_pay", label: "Private Pay", age_by_due_date: true, enabled: true },
  { track: "mastercare", label: "MasterCare", age_by_due_date: false, weekly_report_dow: 5, enabled: true },
]);

const TODAY = "2026-09-02";

const CASES = {
  "case-1": {
    id: "case-1", resident_id: "res-1", payer_alias_id: "pa-pp", payer_name: "Private Pay",
    llc_id: "LLC-0011", facility_id: "fac-1", balance_due: 4200, aging_bucket: "31-60",
    priority: "high", last_attempt_date: "2026-08-19", last_attempt_method: "phone",
    next_follow_up_date: null, oldest_due_date: "2026-08-19", status: "open",
  },
  "case-2": {
    id: "case-2", resident_id: "res-2", payer_alias_id: "pa-mc", payer_name: "MasterCare",
    llc_id: "LLC-0007", facility_id: "fac-2", balance_due: 9100, aging_bucket: "61-90",
    priority: "medium", last_attempt_date: null, oldest_due_date: "2026-07-01", status: "open",
  },
};

const INVOICES = {
  "inv-1": { id: "inv-1", resident_id: "res-3", payer_alias_id: "pa-pp", number: "LLC01-INV-2026-0042", balance: 1850, due_date: "2026-09-05" },
};

const RESIDENTS = {
  "res-1": { id: "res-1", first_name: "Ada", last_name: "Lovelace" },
  "res-2": { id: "res-2", first_name: "Grace", last_name: "Hopper" },
  "res-3": { id: "res-3", first_name: "Katherine", last_name: "Johnson" },
};

const CTX = {
  caseById: CASES,
  invoiceById: INVOICES,
  residentById: RESIDENTS,
  aliasById: { "pa-pp": { id: "pa-pp", canonical: "private_pay" } },
  cadenceByTrack: CADENCE,
  ptpsByCase: { "case-1": [{ status: "broken" }, { status: "pending", amount: 500, promise_date: "2026-09-10" }] },
  today: TODAY,
};

/** A `collections_worklist_item` row as the sweep writes it. */
const row = (over = {}) => ({
  id: "row-x",
  work_date: TODAY,
  collection_case_id: null,
  invoice_id: null,
  track: "private_pay",
  reason: "post_due",
  reason_detail: "14 days past due",
  days_offset: 14,
  amount: 100,
  section: "overdue",
  status: "open",
  completed_at: null,
  completed_by: null,
  ...over,
});

describe("isBatchRow — both ids null, and only that", () => {
  it("is true for the emailed pre-due batch and the remittance queue", () => {
    expect(isBatchRow(row({ reason: "pre_due_email_batch", section: "due_soon" }))).toBe(true);
    expect(isBatchRow(row({ reason: "remittance_unmatched", section: "remittance" }))).toBe(true);
  });

  it("is FALSE for a hand-delivered pre-due row with no open case", () => {
    // The sweep left-joins collection_case onto the invoice, so this row has a
    // null case id and a real invoice id. It is still one resident's invoice
    // and must render as a resident row, not as a batch action.
    expect(isBatchRow(row({ reason: "pre_due_manual", invoice_id: "inv-1" }))).toBe(false);
  });

  it("is false for an ordinary case row", () => {
    expect(isBatchRow(row({ collection_case_id: "case-1" }))).toBe(false);
  });
});

describe("buildWorklistItem", () => {
  it("keys on the WORKLIST row id and carries the case id separately", () => {
    // The bulk update writes a collection_effort against caseId; the completion
    // writes against rowId. Conflating them writes to the wrong table.
    const item = buildWorklistItem(row({ id: "row-1", collection_case_id: "case-1" }), CTX);
    expect(item.id).toBe("row-1");
    expect(item.rowId).toBe("row-1");
    expect(item.caseId).toBe("case-1");
  });

  it("prints the sweep's reason_detail verbatim", () => {
    const item = buildWorklistItem(
      row({ collection_case_id: "case-2", reason: "repeat", reason_detail: "Never contacted" }),
      CTX
    );
    expect(item.reasonDetail).toBe("Never contacted");
  });

  it("names the track by its cadence label, never the raw key", () => {
    expect(buildWorklistItem(row({ track: "mastercare" }), CTX).trackLabel).toBe("MasterCare");
    expect(buildWorklistItem(row({ track: "private_pay" }), CTX).trackLabel).toBe("Private Pay");
  });

  it("resolves the resident from the case", () => {
    const item = buildWorklistItem(row({ collection_case_id: "case-1" }), CTX);
    expect(item.residentId).toBe("res-1");
    expect(item.residentName).toBe("Ada Lovelace");
    expect(item.payerName).toBe("Private Pay");
    expect(item.llcId).toBe("LLC-0011");
  });

  it("resolves the resident from the INVOICE when there is no case", () => {
    const item = buildWorklistItem(
      row({ reason: "pre_due_manual", invoice_id: "inv-1", section: "due_soon", days_offset: -3 }),
      CTX
    );
    expect(item.caseId).toBeNull();
    expect(item.residentId).toBe("res-3");
    expect(item.residentName).toBe("Katherine Johnson");
    expect(item.invoice.number).toBe("LLC01-INV-2026-0042");
  });

  it("gives a batch row no resident at all", () => {
    const item = buildWorklistItem(
      row({ reason: "pre_due_email_batch", section: "due_soon", days_offset: -7 }),
      CTX
    );
    expect(item.isBatch).toBe(true);
    expect(item.residentName).toBeNull();
    expect(item.residentId).toBeNull();
  });

  it("carries the aging gate off the cadence row, not the track name", () => {
    expect(buildWorklistItem(row({ track: "mastercare" }), CTX).agesByDueDate).toBe(false);
    expect(buildWorklistItem(row({ track: "private_pay" }), CTX).agesByDueDate).toBe(true);
  });

  it("reports days since the last contact, and null when never contacted", () => {
    expect(buildWorklistItem(row({ collection_case_id: "case-1" }), CTX).daysSinceLastContact).toBe(14);
    expect(buildWorklistItem(row({ collection_case_id: "case-2" }), CTX).daysSinceLastContact).toBeNull();
  });

  it("surfaces the case's promises", () => {
    const item = buildWorklistItem(row({ collection_case_id: "case-1" }), CTX);
    expect(item.brokenPTP).toBe(true);
    expect(item.activePTP?.amount).toBe(500);
  });

  it("reads completion straight off the row", () => {
    const done = buildWorklistItem(
      row({ status: "done", completed_at: "2026-09-02T18:00:00Z", completed_by: "user-1" }),
      CTX
    );
    expect(done.isDone).toBe(true);
    expect(done.completedBy).toBe("user-1");
    expect(buildWorklistItem(row({ status: "deferred" }), CTX).isDeferred).toBe(true);
  });
});

describe("groupBySection", () => {
  const items = buildWorklistItems(
    [
      row({ id: "r1", collection_case_id: "case-1", section: "overdue" }),
      row({ id: "r2", invoice_id: "inv-1", section: "due_soon", reason: "pre_due_manual", days_offset: -3 }),
      row({ id: "r3", collection_case_id: "case-2", section: "mastercare", track: "mastercare" }),
      row({ id: "r4", section: "remittance", reason: "remittance_unmatched", track: "mastercare" }),
      row({ id: "r5", collection_case_id: "case-1", section: "overdue", status: "done" }),
      row({ id: "r6", section: "chores" }),
    ],
    CTX
  );

  it("buckets by the database's `section`, in the database's order", () => {
    const grouped = groupBySection(items);
    expect(SECTION_ORDER).toEqual(["overdue", "due_soon", "mastercare", "remittance"]);
    expect(grouped.overdue.map((i) => i.id)).toEqual(["r1"]);
    expect(grouped.due_soon.map((i) => i.id)).toEqual(["r2"]);
    expect(grouped.mastercare.map((i) => i.id)).toEqual(["r3"]);
    expect(grouped.remittance.map((i) => i.id)).toEqual(["r4"]);
  });

  it("keeps only OPEN rows — a done row is not still on the list", () => {
    expect(groupBySection(items).overdue.find((i) => i.id === "r5")).toBeUndefined();
  });

  it("keeps an unrecognised section rather than dropping the work", () => {
    expect(groupBySection(items).other.map((i) => i.id)).toEqual(["r6"]);
  });
});

describe("compareWorklistItems", () => {
  const sortIds = (rows) => buildWorklistItems(rows, CTX).sort(compareWorklistItems).map((i) => i.id);

  it("puts the batch row first — one click clears many invoices", () => {
    expect(
      sortIds([
        row({ id: "manual", invoice_id: "inv-1", reason: "pre_due_manual", days_offset: -1, section: "due_soon" }),
        row({ id: "batch", reason: "pre_due_email_batch", days_offset: -7, section: "due_soon" }),
      ])
    ).toEqual(["batch", "manual"]);
  });

  it("puts a never-contacted case ahead of one already worked", () => {
    expect(
      sortIds([
        row({ id: "worked", collection_case_id: "case-1", days_offset: 14 }),
        row({ id: "never", collection_case_id: "case-2", days_offset: 14 }),
      ])
    ).toEqual(["never", "worked"]);
  });

  it("orders by days past due, furthest first", () => {
    expect(
      sortIds([
        row({ id: "d7", collection_case_id: "case-1", days_offset: 7 }),
        row({ id: "d30", collection_case_id: "case-1", days_offset: 30 }),
      ])
    ).toEqual(["d30", "d7"]);
  });

  it("orders pre-due rows nearest-due first (offsets are negative)", () => {
    expect(
      sortIds([
        row({ id: "in7", invoice_id: "inv-1", reason: "pre_due_manual", days_offset: -7, section: "due_soon" }),
        row({ id: "in1", invoice_id: "inv-1", reason: "pre_due_manual", days_offset: -1, section: "due_soon" }),
      ])
    ).toEqual(["in1", "in7"]);
  });
});

describe("worklistProgress", () => {
  const items = (statuses) =>
    buildWorklistItems(statuses.map((status, i) => row({ id: `r${i}`, status })), CTX);

  it("counts done against today's total", () => {
    const p = worklistProgress(items(["open", "open", "done", "done"]));
    expect(p).toMatchObject({ total: 4, doneCount: 2, remaining: 2, pct: 50, allClear: false });
  });

  it("reaches 100% when the last row is ticked — the old bar never could", () => {
    const p = worklistProgress(items(["done", "done"]));
    expect(p.pct).toBe(100);
    expect(p.allClear).toBe(true);
  });

  it("leaves a deferred row out of the denominator so 100% stays reachable", () => {
    const p = worklistProgress(items(["done", "deferred"]));
    expect(p).toMatchObject({ total: 1, doneCount: 1, deferredCount: 1, pct: 100, allClear: true });
  });

  it("an empty sweep is all clear at 100%, not 0%", () => {
    expect(worklistProgress([])).toMatchObject({ total: 0, pct: 100, allClear: true });
  });
});

describe("sumAmount / rowIdsForCases", () => {
  it("sums the money on a set of items", () => {
    const items = buildWorklistItems(
      [row({ id: "a", amount: 1200.5 }), row({ id: "b", amount: 800.25 })],
      CTX
    );
    expect(sumAmount(items)).toBe(2000.75);
  });

  it("finds the OPEN rows a set of cases put on the list", () => {
    const items = buildWorklistItems(
      [
        row({ id: "a", collection_case_id: "case-1" }),
        row({ id: "b", collection_case_id: "case-2" }),
        row({ id: "c", collection_case_id: "case-1", status: "done" }),
        row({ id: "d" }),
      ],
      CTX
    );
    expect(rowIdsForCases(items, ["case-1"])).toEqual(["a"]);
    expect(rowIdsForCases(items, ["case-1", "case-2"])).toEqual(["a", "b"]);
    expect(rowIdsForCases(items, [])).toEqual([]);
  });
});
