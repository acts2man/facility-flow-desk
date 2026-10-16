import { describe, it, expect } from "vitest";
import {
  reviewBucket, isReviewPastDue, payerGroupOf, minusDays,
  buildCollectionsReview, collectionsReviewCsvRows,
} from "@/lib/collectionsReview";

const TODAY = "2026-10-16";

const aliasMap = {
  pp:  { id: "pp",  alias: "Private Pay", canonical: "private_pay", collections_track: "private_pay" },
  lt:  { id: "lt",  alias: "MasterCare Long-Term", canonical: "mastercare_long_term", collections_track: "mastercare" },
  rec: { id: "rec", alias: "MasterCare Recuperative", canonical: "mastercare_recuperative", collections_track: "mastercare" },
};

const inv = (o) => ({ status: "open", invoice_type: "standard", is_soft_deleted: false, llc_id: "LLC-0001", facility_id: "f1", ...o });

const invoices = [
  inv({ id: "i1", resident_id: "r1", payer_alias_id: "pp",  due_date: "2026-10-15", balance: 100, number: "A1" }), // 1 day  -> 1-30
  inv({ id: "i2", resident_id: "r1", payer_alias_id: "pp",  due_date: "2026-07-18", balance: 50,  number: "A2" }), // 90 days -> 31-90
  inv({ id: "i3", resident_id: "r2", payer_alias_id: "pp",  due_date: "2026-04-19", balance: 25,  number: "B1" }), // 180 -> 91-180
  inv({ id: "i4", resident_id: "r3", payer_alias_id: "lt",  due_date: "2026-01-01", balance: 400, number: "C1" }), // 181+
  inv({ id: "i5", resident_id: "r4", payer_alias_id: "rec", due_date: "2026-10-01", balance: 300, number: "D1" }),
  // excluded
  inv({ id: "x1", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-10-16", balance: 10 }),            // due today
  inv({ id: "x2", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-09-01", balance: 10, status: "void" }),
  inv({ id: "x3", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-09-01", balance: 10, status: "write_off" }),
  inv({ id: "x4", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-09-01", balance: 10, invoice_type: "credit_memo" }),
  inv({ id: "x5", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-09-01", balance: 10, is_soft_deleted: true }),
  inv({ id: "x6", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0 }),
  inv({ id: "x7", resident_id: "r1", payer_alias_id: "pp", due_date: null, balance: 10 }),
  // paid invoices for recovery
  inv({ id: "p1", resident_id: "r5", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0, status: "paid", number: "E1" }),
  inv({ id: "p2", resident_id: "r3", payer_alias_id: "lt", due_date: "2026-09-01", balance: 0, status: "paid", number: "C0" }),
  inv({ id: "p6", resident_id: "r6", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0, status: "paid", number: "F1" }),
  inv({ id: "p7", resident_id: "r7", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0, status: "paid", number: "G1" }),
  inv({ id: "p8", resident_id: "r8", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0, status: "paid", number: "H1" }),
];

const cases = [
  { id: "c1", resident_id: "r1", payer_alias_id: "pp", status: "active" },
  { id: "c2", resident_id: "r2", payer_alias_id: "pp", status: "closed" },
  { id: "c3", resident_id: "r3", payer_alias_id: null, status: "active" },
  { id: "c4", resident_id: "r4", payer_alias_id: "pp", status: "active" },   // r4's past due is MasterCare Recuperative
  { id: "c5", resident_id: "r5", payer_alias_id: "pp", status: "closed" },
  { id: "c6", resident_id: "r6", payer_alias_id: "pp", status: "active" },
  { id: "c7", resident_id: "r7", payer_alias_id: "lt", status: "active" },   // r7 paid Private Pay; effort only under MasterCare
  { id: "c8", resident_id: "r8", payer_alias_id: "pp", status: "active" },
];

const LONG = "x".repeat(1065);
const efforts = [
  // resident/payer blank -> inherited from case c1
  { id: "e1", collection_case_id: "c1", resident_id: null, payer_alias_id: null, contact_date: "2026-10-01", notes: "older", created_at: "2026-10-01T10:00:00Z" },
  { id: "e2", collection_case_id: "c1", resident_id: null, payer_alias_id: null, contact_date: "2026-10-10", notes: LONG, created_at: "2026-10-10T10:00:00Z" },
  // case c3 has no payer -> shown under every r3 account, flagged
  { id: "e3", collection_case_id: "c3", resident_id: null, payer_alias_id: null, contact_date: "2026-09-01", notes: "mc note" },
  // under ANOTHER payer than r4's past-due MasterCare account
  { id: "e4", collection_case_id: "c4", resident_id: "r4", payer_alias_id: null, contact_date: "2026-09-20", notes: "private pay call" },
  // r5: effort before its payment -> recovered
  { id: "e5", collection_case_id: "c5", contact_date: "2026-10-04", notes: "r5 call" },
  // r6: only effort is AFTER its payment -> not recovered
  { id: "e6", collection_case_id: "c6", contact_date: "2026-10-12", notes: "r6 late call" },
  // r7: effort under another payer only -> not recovered
  { id: "e7", collection_case_id: "c7", contact_date: "2026-09-01", notes: "r7 mc call" },
  // r8: only effort is the SAME DAY as its payment -> not recovered (strictly before)
  { id: "e8", collection_case_id: "c8", contact_date: "2026-10-10", notes: "r8 payment logged" },
];

const payments = [
  { id: "pay1", invoice_id: "p1", resident_id: "r5", amount: 200, payment_date: "2026-10-05", status: "completed" },      // recovered, paid in full
  { id: "pay2", invoice_id: "i2", resident_id: "r1", amount: 20,  payment_date: "2026-10-02", status: "completed" },      // partial
  { id: "pay3", invoice_id: "p2", resident_id: "r3", amount: 999, payment_date: "2026-10-03", status: "completed" },      // MasterCare
  { id: "pay4", invoice_id: "i2", resident_id: "r1", amount: 5,   payment_date: "2026-10-02", status: "returned" },       // not counted
  { id: "pay5", invoice_id: "i2", resident_id: "r1", amount: 5,   payment_date: "2026-10-02", status: "completed", is_soft_deleted: true },
  { id: "pay6", invoice_id: "i1", resident_id: "r1", amount: 5,   payment_date: "2026-10-14", status: "completed" },      // not yet past due when paid
  { id: "pay7", invoice_id: "i2", resident_id: "r1", amount: 5,   payment_date: "2026-09-01", status: "completed" },      // > 30 days ago
  { id: "pay8", invoice_id: "p6", resident_id: "r6", amount: 50,  payment_date: "2026-10-10", status: "completed" },      // effort only after -> excluded
  { id: "pay9", invoice_id: "p7", resident_id: "r7", amount: 50,  payment_date: "2026-10-10", status: "completed" },      // effort other payer -> excluded
  { id: "pay10", invoice_id: "p8", resident_id: "r8", amount: 50, payment_date: "2026-10-10", status: "completed" },      // effort same day -> excluded
];

const build = (includeMasterCare, filters = {}) => buildCollectionsReview({
  invoices, payments, cases, efforts, promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare, filters,
});

describe("buckets and past-due predicate", () => {
  it("buckets by days past due_date", () => {
    expect(reviewBucket("2026-10-16", TODAY)).toBe(null);
    expect(reviewBucket("2026-10-15", TODAY)).toBe("1-30");
    expect(reviewBucket("2026-09-16", TODAY)).toBe("1-30");   // 30
    expect(reviewBucket("2026-09-15", TODAY)).toBe("31-90");  // 31
    expect(reviewBucket("2026-07-18", TODAY)).toBe("31-90");  // 90
    expect(reviewBucket("2026-07-17", TODAY)).toBe("91-180"); // 91
    expect(reviewBucket("2026-04-19", TODAY)).toBe("91-180"); // 180
    expect(reviewBucket("2026-04-18", TODAY)).toBe("181+");   // 181
  });
  it("excludes due-today, void, write-off, credit memo, soft-deleted, zero balance, no due date", () => {
    for (const id of ["x1", "x2", "x3", "x4", "x5", "x6", "x7"]) {
      expect(isReviewPastDue(invoices.find(i => i.id === id), TODAY)).toBe(false);
    }
    expect(isReviewPastDue(invoices.find(i => i.id === "i1"), TODAY)).toBe(true);
  });
  it("splits MasterCare by canonical", () => {
    expect(payerGroupOf(aliasMap.pp)).toBe("non_mc");
    expect(payerGroupOf(aliasMap.lt)).toBe("mc_long_term");
    expect(payerGroupOf(aliasMap.rec)).toBe("mc_recuperative");
    expect(payerGroupOf(undefined)).toBe("non_mc");
  });
  it("minusDays crosses month boundaries", () => {
    expect(minusDays(TODAY, 30)).toBe("2026-09-16");
    expect(minusDays("2026-03-01", 1)).toBe("2026-02-28");
  });
});

describe("toggle OFF — no MasterCare anywhere", () => {
  const m = build(false);
  it("has only the non-MasterCare group with correct totals", () => {
    expect(m.groups.map(g => g.key)).toEqual(["non_mc"]);
    const g = m.groups[0];
    expect(g.total).toBe(175);
    expect(g.invoiceCount).toBe(3);
    expect(g.residentCount).toBe(2);
    expect(g.buckets["1-30"].total).toBe(100);
    expect(g.buckets["31-90"].total).toBe(50);
    expect(g.buckets["91-180"].total).toBe(25);
    expect(g.buckets["181+"].total).toBe(0);
  });
  it("recently recovered has no MasterCare account", () => {
    expect(m.recovered.map(g => g.key)).toEqual(["non_mc"]);
    const ids = m.recovered[0].accounts.map(a => a.resident_id);
    expect(ids).not.toContain("r3");
  });
  it("CSV has no MasterCare rows", () => {
    const rows = collectionsReviewCsvRows(m, a => ({ resident: a.resident_id, homes: "", llcs: "", payer: aliasMap[a.payer_alias_id].alias }));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some(r => /MasterCare/.test(r.payer) || /MasterCare/.test(r.section) && !/Non-MasterCare/.test(r.section))).toBe(false);
  });
});

describe("toggle ON — separate MasterCare sections, never blended", () => {
  const m = build(true);
  it("splits Long-Term and Recuperative with their own totals", () => {
    expect(m.groups.map(g => g.key)).toEqual(["non_mc", "mc_long_term", "mc_recuperative"]);
    expect(m.groups[0].total).toBe(175);
    expect(m.groups[1].total).toBe(400);
    expect(m.groups[1].buckets["181+"].total).toBe(400);
    expect(m.groups[2].total).toBe(300);
  });
  it("MasterCare recoveries land in the MasterCare recovered section", () => {
    const lt = m.recovered.find(g => g.key === "mc_long_term");
    expect(lt.accounts.map(a => a.resident_id)).toEqual(["r3"]);
    expect(m.recovered.find(g => g.key === "non_mc").accounts.map(a => a.resident_id)).not.toContain("r3");
  });
});

describe("accounts", () => {
  const m = build(true);
  const acc = (rid) => m.groups.flatMap(g => g.accounts).find(a => a.resident_id === rid);
  it("one row per resident+payer with oldest due and its bucket", () => {
    const a = acc("r1");
    expect(a.total).toBe(150);
    expect(a.oldestDue).toBe("2026-07-18");
    expect(a.bucket).toBe("31-90");
    expect(a.invoices.map(i => i.id)).toEqual(["i2", "i1"]);
  });
  it("efforts inherit resident/payer from the case, newest first, notes untouched", () => {
    const a = acc("r1");
    expect(a.efforts.map(e => e.id)).toEqual(["e2", "e1"]);
    expect(a.efforts[0].notes.length).toBe(1065);
    expect(a.noEffort).toBe(false);
  });
  it("flags NO EFFORT LOGGED and closed-only / missing cases", () => {
    expect(acc("r2").noEffort).toBe(true);
    expect(acc("r2").caseFlag).toBe("CASES CLOSED ONLY");
    expect(acc("r4").caseFlag).toBe("NO COLLECTION CASE");
    expect(acc("r1").caseFlag).toBe(null);
  });
  it("efforts under another payer are shown separately, never counted as effort", () => {
    const a = acc("r4");
    expect(a.noEffort).toBe(true);
    expect(a.otherPayerEfforts.map(e => e.id)).toEqual(["e4"]);
    expect(a.otherPayerEfforts[0].otherPayerId).toBe("pp");
    expect(acc("r1").otherPayerEfforts).toEqual([]);
  });
  it("an effort on a payer-less case shows under the resident's account, marked", () => {
    expect(acc("r3").efforts.map(e => e.id)).toEqual(["e3"]);
    expect(acc("r3").efforts[0].payerUnknown).toBe(true);
  });
});

describe("recently recovered", () => {
  const m = build(false);
  const rec = m.recovered[0].accounts;
  it("counts only completed, non-deleted payments in 30 days on invoices already past due", () => {
    const r1 = rec.find(a => a.resident_id === "r1");
    expect(r1.payments.map(p => p.id)).toEqual(["pay2"]);
    expect(r1.paidTotal).toBe(20);
  });
  it("requires an effort (same payer or blank) dated strictly before the payment date", () => {
    const ids = rec.map(a => a.resident_id);
    expect(ids).not.toContain("r8"); // only effort is the same day as the payment
    expect(ids).not.toContain("r6"); // only effort is after the payment
    expect(ids).not.toContain("r7"); // only effort is under another payer
    expect(ids).toEqual(expect.arrayContaining(["r1", "r5"]));
  });
  it("PARTIAL when past-due balance remains, PAID IN FULL when none", () => {
    expect(rec.find(a => a.resident_id === "r1").recoveryStatus).toBe("PARTIAL");
    expect(rec.find(a => a.resident_id === "r1").remaining).toBe(150);
    const r5 = rec.find(a => a.resident_id === "r5");
    expect(r5.recoveryStatus).toBe("PAID IN FULL");
    expect(r5.remaining).toBe(0);
  });
});

describe("filters", () => {
  it("bucket filter narrows accounts but not totals", () => {
    const m = build(false, { bucket: "91-180" });
    expect(m.groups[0].shownAccounts.map(a => a.resident_id)).toEqual(["r2"]);
    expect(m.groups[0].total).toBe(175);
  });
  it("home and LLC filters apply to totals and recovered", () => {
    expect(build(false, { facilityId: "nope" }).groups[0].total).toBe(0);
    expect(build(false, { llcCode: "LLC-9999" }).recovered[0].accounts).toEqual([]);
    expect(build(false, { llcCodes: new Set(["LLC-0001"]) }).groups[0].total).toBe(175);
  });
});

describe("CSV", () => {
  it("one row per effort with the full note; NO EFFORT LOGGED row otherwise; consistent columns", () => {
    const m = build(false);
    const rows = collectionsReviewCsvRows(m, a => ({ resident: a.resident_id, homes: "h", llcs: "l", payer: "p" }));
    const r1 = rows.filter(r => r.resident === "r1" && r.section.startsWith("Past due"));
    expect(r1).toHaveLength(2);
    expect(r1[0].notes).toBe(LONG);
    expect(rows.find(r => r.resident === "r2").outcome).toBe("NO EFFORT LOGGED");
    expect(rows.every(r => r.effort_under_other_payer === "")).toBe(true); // toggle OFF: r4 is MasterCare
    const on = collectionsReviewCsvRows(build(true), a => ({ resident: a.resident_id, homes: "", llcs: "", payer: "" }), id => aliasMap[id].alias);
    const r4 = on.filter(r => r.resident === "r4");
    expect(r4.map(r => r.outcome)).toEqual(["NO EFFORT LOGGED", ""]);
    expect(r4[1].effort_under_other_payer).toBe("Private Pay");
    expect(r4[1].notes).toBe("private pay call");
    const keys = JSON.stringify(Object.keys(rows[0]));
    expect(rows.every(r => JSON.stringify(Object.keys(r)) === keys)).toBe(true);
  });
});
