import { describe, it, expect } from "vitest";
import {
  isBatchRow,
  buildWorklistItem,
  buildWorklistItems,
  compareWorklistItems,
  groupBySection,
  worklistProgress,
  parseCarriedDetail,
  CARRY_STALE_DAYS,
  sumAmount,
  rowIdsForCases,
  SECTION_ORDER,
  SECTION_META,
  REASON_LABELS,
  REASON_PLAN_MISSED,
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
  ptpsByCase: {
    "case-1": [
      { id: "ptp-old", status: "broken", amount: 900, promise_date: "2026-07-20", amount_received: 0 },
      { id: "ptp-broken", status: "broken", amount: 2400, promise_date: "2026-08-14", amount_received: 400 },
      { id: "ptp-live", status: "pending", amount: 500, promise_date: "2026-09-10" },
    ],
    // A remittance line wearing the promise table's clothes. Nobody committed
    // to anything, so it must never be read as a promise made or broken.
    "case-2": [{ id: "ptp-remit", status: "recorded", amount: 1500, promise_date: "2026-08-30" }],
  },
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

  it("carries the broken promise itself, so the row can print what was owed", () => {
    // The MOST RECENT broken promise — a case that has broken two is chased on
    // the one it broke last, not the one it broke first.
    const item = buildWorklistItem(
      row({ collection_case_id: "case-1", section: "broken_promise" }),
      CTX
    );
    expect(item.brokenPromise.id).toBe("ptp-broken");
    expect(item.promisedAmount).toBe(2400);
    expect(item.promisedDate).toBe("2026-08-14");
    expect(item.promiseReceived).toBe(400);
    // 2026-08-14 → 2026-09-02.
    expect(item.promiseDaysLate).toBe(19);
  });

  it("never treats a `recorded` remittance row as a promise", () => {
    const item = buildWorklistItem(row({ collection_case_id: "case-2" }), CTX);
    expect(item.brokenPTP).toBe(false);
    expect(item.brokenPromise).toBeNull();
    expect(item.activePTP).toBeNull();
    expect(item.promisedAmount).toBeNull();
  });

  it("leaves the promise fields null on a case with nothing broken", () => {
    const item = buildWorklistItem(row({ invoice_id: "inv-1" }), CTX);
    expect(item.brokenPromise).toBeNull();
    expect(item.promisedDate).toBeNull();
    expect(item.promiseDaysLate).toBeNull();
    expect(item.promiseReceived).toBe(0);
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
      row({ id: "r0", collection_case_id: "case-1", section: "broken_promise", reason: "repeat",
            reason_detail: "Promised $2,400.00 by Aug 14 - not received" }),
      row({ id: "r1", collection_case_id: "case-1", section: "overdue" }),
      row({ id: "r7", invoice_id: "inv-1", section: "due_now", days_offset: 3,
            reason_detail: "3 days past due - grace ends Sep 09" }),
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
    // Broken promise outranks overdue; due_now sits between overdue and
    // due_soon. This order IS the page's order — the flat list renders
    // SECTION_ORDER top to bottom.
    expect(SECTION_ORDER).toEqual([
      "broken_promise",
      "overdue",
      "due_now",
      "due_soon",
      "mastercare",
      "remittance",
    ]);
    expect(grouped.broken_promise.map((i) => i.id)).toEqual(["r0"]);
    expect(grouped.overdue.map((i) => i.id)).toEqual(["r1"]);
    expect(grouped.due_now.map((i) => i.id)).toEqual(["r7"]);
    expect(grouped.due_soon.map((i) => i.id)).toEqual(["r2"]);
    expect(grouped.mastercare.map((i) => i.id)).toEqual(["r3"]);
    expect(grouped.remittance.map((i) => i.id)).toEqual(["r4"]);
  });

  it("prints the new sections' reason_detail verbatim, like every other row", () => {
    const grouped = groupBySection(items);
    expect(grouped.broken_promise[0].reasonDetail).toBe(
      "Promised $2,400.00 by Aug 14 - not received"
    );
    expect(grouped.due_now[0].reasonDetail).toBe("3 days past due - grace ends Sep 09");
  });

  it("keeps only OPEN rows — a done row is not still on the list", () => {
    expect(groupBySection(items).overdue.find((i) => i.id === "r5")).toBeUndefined();
  });

  it("keeps an unrecognised section rather than dropping the work", () => {
    expect(groupBySection(items).other.map((i) => i.id)).toEqual(["r6"]);
  });
});

describe("SECTION_META", () => {
  it("describes every section the sweep can write", () => {
    for (const key of SECTION_ORDER) {
      expect(SECTION_META[key]?.title, key).toBeTruthy();
      expect(SECTION_META[key]?.description, key).toBeTruthy();
    }
  });

  it("gives the two new sections their one-line explanations", () => {
    expect(SECTION_META.broken_promise.description).toBe("Committed to pay and did not");
    expect(SECTION_META.due_now.description).toBe(
      "Past the due date, still inside the grace period"
    );
  });

  it("weights broken_promise hardest and due_now softer than overdue", () => {
    // due_now people are past the date but inside the grace period — no late fee
    // has landed, so the section must not wear the danger colour overdue does.
    expect(SECTION_META.broken_promise.emphasis).toBe("strong");
    expect(SECTION_META.broken_promise.tone).toBe("danger");
    expect(SECTION_META.due_now.emphasis).toBe("soft");
    expect(SECTION_META.due_now.tone).toBe("warning");
    expect(SECTION_META.overdue.tone).toBe("danger");
    expect(SECTION_META.overdue.emphasis).toBeUndefined();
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

  // closed_reason (2026-11): only a person working the item counts as done.
  it("counts only worked rows as done; payment / carry-forward closures sit outside", () => {
    const p = worklistProgress(
      buildWorklistItems(
        [
          row({ id: "a", status: "open" }),
          row({ id: "b", status: "done", closed_reason: "worked" }),
          row({ id: "c", status: "done", closed_reason: "effort_trigger" }),
          row({ id: "d", status: "done", closed_reason: "payment" }),
          row({ id: "e", status: "done", closed_reason: "carried_forward" }),
          row({ id: "f", status: "deferred", closed_reason: "plan_deferred" }),
        ],
        CTX
      )
    );
    expect(p).toMatchObject({
      total: 3, doneCount: 2, remaining: 1, deferredCount: 1, closedWithoutWorkCount: 2,
    });
  });

  it("reads a done row with no closed_reason (written before the column) as worked", () => {
    const p = worklistProgress(items(["done", "open"]));
    expect(p).toMatchObject({ total: 2, doneCount: 1, closedWithoutWorkCount: 0 });
  });

  it("an empty sweep is all clear at 100%, not 0%", () => {
    expect(worklistProgress([])).toMatchObject({ total: 0, pct: 100, allClear: true });
  });

  // The whole point of the denominator: 49 has to mean 49 things need
  // answering today. A carried row is the OLDEST work on the list — counting it
  // out would make the day look smaller the longer it went ignored.
  it("counts carried-forward rows in the denominator, not beside it", () => {
    const p = worklistProgress(
      buildWorklistItems(
        [
          row({ id: "fresh-1", reason_detail: "14 days past due" }),
          row({ id: "fresh-2", reason_detail: "Never contacted" }),
          row({ id: "carried", reason_detail: "14 days past due (carried from Sep 01)" }),
        ],
        CTX
      )
    );
    expect(p).toMatchObject({ total: 3, doneCount: 0, remaining: 3, carriedCount: 1 });
  });

  it("reports how much of the day is carried and how much has gone stale", () => {
    const p = worklistProgress(
      buildWorklistItems(
        [
          row({ id: "a", reason_detail: "14 days past due" }),
          row({ id: "b", reason_detail: "Never contacted (carried from Sep 01)" }),
          row({
            id: "c",
            reason_detail:
              "Never contacted (carried from Aug 29) (carried from Aug 30) (carried from Sep 01)",
          }),
          row({
            id: "d",
            status: "done",
            reason_detail:
              "Never contacted (carried from Aug 29) (carried from Aug 30) (carried from Sep 01)",
          }),
        ],
        CTX
      )
    );
    expect(p).toMatchObject({
      total: 4,
      carriedCount: 3,
      carriedRemaining: 2,
      staleCount: 2,
      staleRemaining: 1,
    });
  });

  it("keeps a deferred carried row out of every count", () => {
    const p = worklistProgress(
      buildWorklistItems(
        [
          row({ id: "a", reason_detail: "14 days past due" }),
          row({
            id: "b",
            status: "deferred",
            reason_detail: "Never contacted (carried from Sep 01)",
          }),
        ],
        CTX
      )
    );
    expect(p).toMatchObject({ total: 1, deferredCount: 1, carriedCount: 0, staleCount: 0 });
  });
});

describe("parseCarriedDetail", () => {
  it("leaves an uncarried reason exactly as the sweep wrote it", () => {
    expect(parseCarriedDetail("14 days past due")).toMatchObject({
      base: "14 days past due",
      carriedFrom: null,
      carriedDays: 0,
      isCarried: false,
      isStale: false,
    });
  });

  it("splits one carry off the reason", () => {
    expect(parseCarriedDetail("14 days past due (carried from Sep 01)")).toMatchObject({
      base: "14 days past due",
      carriedFrom: "Sep 01",
      carriedDates: ["Sep 01"],
      carriedDays: 1,
      isCarried: true,
      isStale: false,
    });
  });

  // carry_forward_collections_worklist() APPENDS rather than replaces, so the
  // trail accumulates one suffix per morning and the FIRST one is the day the
  // row originally landed.
  it("reads the whole trail and reports the day it first landed", () => {
    const parsed = parseCarriedDetail(
      "Never contacted (carried from Aug 29) (carried from Aug 30) (carried from Sep 01)"
    );
    expect(parsed).toMatchObject({
      base: "Never contacted",
      carriedFrom: "Aug 29",
      carriedDates: ["Aug 29", "Aug 30", "Sep 01"],
      carriedDays: 3,
      isCarried: true,
      isStale: true,
    });
  });

  it("marks stale at exactly CARRY_STALE_DAYS hops, not before", () => {
    const trail = (n) =>
      "Never contacted" + " (carried from Sep 01)".repeat(n);
    expect(parseCarriedDetail(trail(CARRY_STALE_DAYS - 1)).isStale).toBe(false);
    expect(parseCarriedDetail(trail(CARRY_STALE_DAYS)).isStale).toBe(true);
  });

  it("survives a null or empty reason_detail", () => {
    expect(parseCarriedDetail(null)).toMatchObject({ base: null, carriedDays: 0, isCarried: false });
    expect(parseCarriedDetail("")).toMatchObject({ base: null, carriedDays: 0 });
  });

  it("does not mistake ordinary parentheses in a reason for a carry", () => {
    expect(parseCarriedDetail("Promised $1,200.00 by Aug 14 - not received")).toMatchObject({
      base: "Promised $1,200.00 by Aug 14 - not received",
      isCarried: false,
    });
  });
});

describe("buildWorklistItem — carried provenance", () => {
  it("prints the reason without the trail, and carries the trail separately", () => {
    const [item] = buildWorklistItems(
      [
        row({
          id: "r1",
          collection_case_id: "case-1",
          reason_detail: "14 days past due (carried from Sep 01) (carried from Sep 02)",
        }),
      ],
      CTX
    );
    // reasonDetail stays verbatim — it is what the database wrote.
    expect(item.reasonDetail).toBe(
      "14 days past due (carried from Sep 01) (carried from Sep 02)"
    );
    expect(item.reasonDetailBase).toBe("14 days past due");
    expect(item.carriedFrom).toBe("Sep 01");
    expect(item.carriedDays).toBe(2);
    expect(item.isCarried).toBe(true);
    expect(item.isStale).toBe(false);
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

describe("a missed payment plan is not a broken promise", () => {
  // The sweep files `plan_missed` in the broken_promise SECTION — an
  // arrangement going quiet ranks with a broken word — but it is a different
  // event. Nobody promised a payment on a date; a standing arrangement did not
  // happen this month, and calling it a broken promise invites the wrong call.
  const planRow = (over = {}) =>
    row({
      collection_case_id: "case-1",
      reason: REASON_PLAN_MISSED,
      section: "broken_promise",
      reason_detail: "Payment plan - $25.00 expected by Sep 25, $0.00 received",
      ...over,
    });

  it("labels the reason as a missed payment plan", () => {
    expect(REASON_LABELS[REASON_PLAN_MISSED]).toBe("Missed payment plan");
    expect(REASON_LABELS[REASON_PLAN_MISSED]).not.toMatch(/broken/i);
  });

  it("flags the item so the row can say so without reading the section", () => {
    const item = buildWorklistItem(planRow(), CTX);
    expect(item.isPlanMissed).toBe(true);
    expect(item.reasonLabel).toBe("Missed payment plan");
    // The section is still the sweep's — the flag changes the words, not the rank.
    expect(item.section).toBe("broken_promise");
  });

  it("is false on an actual broken promise in the same section", () => {
    const item = buildWorklistItem(
      planRow({ reason: "broken_promise", reason_detail: "Promised $2,400.00 by Aug 14 - not received" }),
      CTX
    );
    expect(item.isPlanMissed).toBe(false);
    expect(item.reasonLabel).toBe("Broken promise");
  });

  it("still resolves the case's unrelated broken promise, for the row to ignore", () => {
    // case-1 has a broken PTP on file. The item carries it, as it always has;
    // suppressing it is the ROW's job, so this stays a fact rather than a lie.
    const item = buildWorklistItem(planRow(), CTX);
    expect(item.brokenPTP).toBe(true);
  });
});
