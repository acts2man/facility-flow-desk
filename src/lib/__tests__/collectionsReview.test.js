import { describe, it, expect } from "vitest";
import {
  reviewBucket, isReviewPastDue, payerGroupOf, minusDays,
  buildCollectionsReview, collectionsReviewCsvRows,
  effortHasNoMatchingPayment, promisePaymentEvidence, promiseLine, planLabel, lastEffortLabel, followUpLabel,
  hasQualifyingRecoveryEffort, recoveredSummary, isResendEffort, noEffortLabel,
  groupAccountsByResident, payerWorkStatus, otherOpenPayers,
  matchEffortPayment, promiseLabel, planStatus, accountTags,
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
  it("r3 (MasterCare) is not recovered: its only effort, 2026-09-01, is older than the 30-day window (strict rule)", () => {
    const lt = m.recovered.find(g => g.key === "mc_long_term");
    expect(lt.accounts.map(a => a.resident_id)).toEqual([]);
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
  it("STRICT RULE: a same-day effort does not count; an effort older than 30 days does not count; one in the window before the payment does", () => {
    // today 2026-10-16 → window 2026-09-16 … 2026-10-16. Latest payment 2026-10-10.
    const run = (effortDate) => buildCollectionsReview({
      invoices: [inv({ id: "s1", resident_id: "rs", payer_alias_id: "pp", due_date: "2026-09-01", balance: 0, status: "paid" })],
      payments: [{ id: "ps1", invoice_id: "s1", resident_id: "rs", amount: 100, payment_date: "2026-10-10", status: "completed" }],
      cases: [{ id: "cs", resident_id: "rs", payer_alias_id: "pp", status: "active" }],
      efforts: [{ id: "es", collection_case_id: "cs", contact_date: effortDate }],
      promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare: false,
    }).recovered[0].accounts.map(a => a.resident_id);
    expect(run("2026-10-10")).toEqual([]);      // same day as the payment
    expect(run("2026-09-15")).toEqual([]);      // 31 days before today: outside the window
    expect(run("2026-09-16")).toEqual(["rs"]);  // first day of the window
    expect(run("2026-10-09")).toEqual(["rs"]);  // day before the payment
    expect(run("2026-10-11")).toEqual([]);      // after the payment
    expect(hasQualifyingRecoveryEffort([{ contact_date: "2026-10-02" }], "2026-10-02", "2026-10-02")).toBe(false);
    expect(hasQualifyingRecoveryEffort([{ contact_date: "2026-07-21" }], "2026-10-02", "2026-10-02")).toBe(false);
  });
  it("Blake Hollins case: only in-window effort is the same day as her 10/2 payment → not recovered", () => {
    const rec = buildCollectionsReview({
      invoices: [inv({ id: "g1", resident_id: "rg", payer_alias_id: "pp", due_date: "2026-07-04", balance: 1173.67 })],
      payments: [{ id: "pg", invoice_id: "g1", resident_id: "rg", amount: 25, payment_date: "2026-10-02", status: "completed" }],
      cases: [{ id: "cg", resident_id: "rg", payer_alias_id: "pp", status: "active" }],
      efforts: [{ id: "eg1", collection_case_id: "cg", contact_date: "2026-07-21" }, { id: "eg2", collection_case_id: "cg", contact_date: "2026-10-02" }],
      promises: [], plans: [], aliasMap, today: "2026-11-01", includeMasterCare: false,
    }).recovered[0].accounts;
    expect(rec).toEqual([]);
  });
  it("recovered summary counts equal the cards in each section, and include MasterCare only when ON", () => {
    const off = build(false);
    expect(recoveredSummary(off)).toEqual([{ key: "non_mc", label: "Non-MasterCare", count: off.recovered[0].accounts.length }]);
    const on = build(true);
    const sum = recoveredSummary(on);
    expect(sum.map(r => r.key)).toEqual(["non_mc", "mc_long_term", "mc_recuperative"]);
    for (const r of sum) expect(r.count).toBe(on.recovered.find(g => g.key === r.key).accounts.length);
  });
  it("a weekly MasterCare report send (resident blank, linked by case) counts as the effort (owner decision, Option A)", () => {
    const weekly = { id: "w1", collection_case_id: "c9", resident_id: null, payer_alias_id: null, contact_date: "2026-10-02",
      contact_method: "email", outcome: "statement_sent",
      notes: "MasterCare weekly outstanding report sent to billing@mastercareplan.com for week of Sep 28 2026." };
    const m2 = buildCollectionsReview({
      invoices: [inv({ id: "p9", resident_id: "r9", payer_alias_id: "lt", due_date: "2026-09-01", balance: 0, status: "paid" })],
      payments: [{ id: "pay11", invoice_id: "p9", resident_id: "r9", amount: 700, payment_date: "2026-10-09", status: "completed" }],
      cases: [{ id: "c9", resident_id: "r9", payer_alias_id: "lt", status: "active" }],
      efforts: [weekly], promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare: true,
    });
    const lt = m2.recovered.find(g => g.key === "mc_long_term");
    expect(lt.accounts.map(a => a.resident_id)).toEqual(["r9"]);
    expect(lt.accounts[0].efforts.map(e => e.id)).toEqual(["w1"]);
    // Same 30-day + strictly-before conditions apply to the weekly send.
    const at = (d) => buildCollectionsReview({
      invoices: [inv({ id: "p9", resident_id: "r9", payer_alias_id: "lt", due_date: "2026-09-01", balance: 0, status: "paid" })],
      payments: [{ id: "pay11", invoice_id: "p9", resident_id: "r9", amount: 700, payment_date: "2026-10-09", status: "completed" }],
      cases: [{ id: "c9", resident_id: "r9", payer_alias_id: "lt", status: "active" }],
      efforts: [{ ...weekly, contact_date: d }], promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare: true,
    }).recovered.find(g => g.key === "mc_long_term").accounts.length;
    expect(at("2026-10-09")).toBe(0); // weekly send the same day as the payment
    expect(at("2026-09-11")).toBe(0); // weekly send older than the window
  });
  // ── Owner decision 2026-11-03: an invoice resend never counts as the effort
  // that recovered an account. A call, text, written email or the weekly
  // MasterCare send still does. Live resends (83, Sep 11 – Oct 29) all carry
  // outcome 'other' and a note starting "Invoice reminder resent"; PR #994
  // adds outcome 'reminder_resent'. Both forms are recognised.
  describe("an invoice resend never counts (owner, 2026-11-03)", () => {
    // today 2026-10-16 → window 2026-09-16 … 2026-10-16; payment 2026-10-10.
    const RESEND = { contact_method: "email", outcome: "other", notes: "Invoice reminder resent: LLC0001-INV-2026-0014." };
    const runWith = (effs, { alias = "pp", mc = false } = {}) => buildCollectionsReview({
      invoices: [inv({ id: "s1", resident_id: "rs", payer_alias_id: alias, due_date: "2026-09-01", balance: 0, status: "paid" })],
      payments: [{ id: "ps1", invoice_id: "s1", resident_id: "rs", amount: 100, payment_date: "2026-10-10", status: "completed" }],
      cases: [{ id: "cs", resident_id: "rs", payer_alias_id: alias, status: "active" }],
      efforts: effs.map((e, i) => ({ id: `es${i}`, collection_case_id: "cs", ...e })),
      promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare: mc,
    }).recovered.flatMap(g => g.accounts.map(a => `${g.key}:${a.resident_id}`));

    it("a resend-only account is excluded (note form, today's live rows)", () => {
      expect(runWith([{ ...RESEND, contact_date: "2026-10-05" }])).toEqual([]);
    });
    it("a resend-only account is excluded (outcome 'reminder_resent', PR #994's marker)", () => {
      expect(runWith([{ contact_method: "email", outcome: "reminder_resent", notes: "anything", contact_date: "2026-10-05" }])).toEqual([]);
    });
    it("a group-batch resend is excluded too", () => {
      expect(runWith([{ ...RESEND, notes: "Invoice reminder resent to a@b.org as part of a recipient batch: X1.", contact_date: "2026-10-05" }])).toEqual([]);
    });
    it("resend plus a call → included", () => {
      expect(runWith([{ ...RESEND, contact_date: "2026-10-05" },
                      { contact_method: "phone", outcome: "no_answer", notes: "left vm", contact_date: "2026-10-06" }])).toEqual(["non_mc:rs"]);
    });
    it("resend plus a written email → included (a hand-logged email, even one about resending, still counts)", () => {
      expect(runWith([{ ...RESEND, contact_date: "2026-10-05" },
                      { contact_method: "email", outcome: "other", notes: "resent invoice usually paid via QB", contact_date: "2026-10-06" }])).toEqual(["non_mc:rs"]);
    });
    it("resend plus a text → included", () => {
      expect(runWith([{ ...RESEND, contact_date: "2026-10-05" },
                      { contact_method: "text", outcome: "other", notes: "texted the daughter", contact_date: "2026-10-06" }])).toEqual(["non_mc:rs"]);
    });
    it("the weekly MasterCare send still counts", () => {
      expect(runWith([{ contact_method: "email", outcome: "statement_sent", resident_id: null, payer_alias_id: null,
        notes: "MasterCare weekly outstanding report sent to billing@mastercareplan.com for week of Oct 05 2026.",
        contact_date: "2026-10-05" }], { alias: "lt", mc: true })).toEqual(["mc_long_term:rs"]);
    });
    it("a same-day effort still does not count, resend or not", () => {
      expect(runWith([{ contact_method: "phone", outcome: "spoke_to_rp", contact_date: "2026-10-10" }])).toEqual([]);
      expect(runWith([{ ...RESEND, contact_date: "2026-10-05" },
                      { contact_method: "phone", outcome: "spoke_to_rp", contact_date: "2026-10-10" }])).toEqual([]);
    });
    it("isResendEffort: exact markers only", () => {
      expect(isResendEffort({ outcome: "reminder_resent" })).toBe(true);
      expect(isResendEffort({ outcome: "other", notes: "Invoice reminder resent: A1." })).toBe(true);
      expect(isResendEffort({ outcome: "other", notes: "  invoice REMINDER resent: A1." })).toBe(true);
      expect(isResendEffort({ outcome: "other", notes: "Resent invoice" })).toBe(false);
      expect(isResendEffort({ outcome: "statement_sent", notes: "MasterCare weekly outstanding report sent" })).toBe(false);
      expect(isResendEffort({ outcome: "other", notes: null })).toBe(false);
      expect(isResendEffort(null)).toBe(false);
    });
    it("only Recently Recovered changes: a resend-only account still shows its resend in the past-due list", () => {
      const m3 = buildCollectionsReview({
        invoices: [inv({ id: "o1", resident_id: "ro", payer_alias_id: "pp", due_date: "2026-09-01", balance: 80 })],
        payments: [], cases: [{ id: "co", resident_id: "ro", payer_alias_id: "pp", status: "active" }],
        efforts: [{ id: "eo", collection_case_id: "co", ...RESEND, contact_date: "2026-10-05" }],
        promises: [], plans: [], aliasMap, today: TODAY, includeMasterCare: false,
      });
      const acc = m3.groups[0].accounts.find(a => a.resident_id === "ro");
      expect(acc.efforts.map(e => e.id)).toEqual(["eo"]);
      expect(acc.noEffort).toBe(false);
      expect(acc.lastEffortDate).toBe("2026-10-05");
    });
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

describe("effort ↔ payment check, arrangements, promise evidence, last effort", () => {
  const pay = (o) => ({ status: "completed", payment_kind: "care", is_soft_deleted: false, ...o });

  it("flags amount_collected with no same-amount received payment within 7 days", () => {
    const e = { contact_date: "2026-08-19", amount_collected: 5750 };
    expect(effortHasNoMatchingPayment(e, [])).toBe(true);
    expect(effortHasNoMatchingPayment(e, [pay({ amount: 5750, payment_date: "2026-08-26" })])).toBe(false); // 7 days: inclusive
    expect(effortHasNoMatchingPayment(e, [pay({ amount: 5750, payment_date: "2026-08-27" })])).toBe(true);  // 8 days
    expect(effortHasNoMatchingPayment(e, [pay({ amount: 5750, payment_date: "2026-08-22", is_soft_deleted: true })])).toBe(true);
    expect(effortHasNoMatchingPayment(e, [pay({ amount: 5750, payment_date: "2026-08-22", status: "returned" })])).toBe(true);
    expect(effortHasNoMatchingPayment(e, [pay({ amount: 5749.99, payment_date: "2026-08-22" })])).toBe(true);
    expect(effortHasNoMatchingPayment({ contact_date: "2026-08-19", amount_collected: 0 }, [])).toBe(false);
  });

  it("promise evidence: received payments from the promise date through 14 days after, any invoice", () => {
    const pr = { promise_date: "2026-09-01", amount: 1950 };
    const ev = promisePaymentEvidence(pr, [
      pay({ id: "a", amount: 650, payment_date: "2026-09-08" }),
      pay({ id: "b", amount: 650, payment_date: "2026-09-08" }),
      pay({ id: "c", amount: 650, payment_date: "2026-09-08" }),
      pay({ id: "d", amount: 99, payment_date: "2026-09-16" }),                       // day 15: out
      pay({ id: "e", amount: 99, payment_date: "2026-08-31" }),                       // before: out
      pay({ id: "f", amount: 99, payment_date: "2026-09-02", payment_kind: "card_surcharge" }), // fee: out
    ]);
    expect(ev.total).toBe(1950);
    expect(ev.payments.map(p => p.id)).toEqual(["a", "b", "c"]);
    expect(promiseLine({ ...pr, status: "broken", evidence: ev }))
      .toContain("Broken (not paid)");
    expect(promiseLine({ ...pr, status: "broken", evidence: { total: 0, payments: [] } })).toContain("nothing paid");
  });

  it("arrangement label keeps every field and the FULL terms note", () => {
    const note = "Do not chase before the 20th; do chase on the 21st. " + "x".repeat(600);
    const label = planLabel({ kind: "pay_down", expected_amount: 50, frequency: "monthly", expected_day: 20,
      starts_on: "2026-09-01", consecutive_misses: 0, last_met_period: null, terms_note: note });
    expect(label).toContain("pay down $50.00 monthly");
    expect(label).toContain("day 20");
    expect(label).toContain("starts 2026-09-01");
    expect(label).toContain("missed in a row 0");
    expect(label).toContain("last met never");
    expect(label.endsWith(note)).toBe(true);
  });

  it("accounts carry active arrangements, all promises with evidence, last effort and follow-up", () => {
    const m = buildCollectionsReview({
      invoices: [inv({ id: "L1", resident_id: "rL", payer_alias_id: "pp", due_date: "2026-06-04", balance: 100 })],
      payments: [pay({ id: "p1", resident_id: "rL", amount: 650, payment_date: "2026-09-08" })],
      cases: [{ id: "cL", resident_id: "rL", payer_alias_id: "pp", status: "active", next_follow_up_date: "2026-07-31" }],
      efforts: [
        { id: "eL1", collection_case_id: "cL", contact_date: "2026-07-21" },
        { id: "eL2", collection_case_id: "cL", contact_date: "2026-07-28", amount_collected: 300 },
      ],
      promises: [
        { id: "pr1", collection_case_id: "cL", resident_id: "rL", amount: 650, promise_date: "2026-07-14", status: "kept_late" },
        { id: "pr2", collection_case_id: "cL", resident_id: "rL", amount: 1950, promise_date: "2026-09-01", status: "broken" },
      ],
      plans: [
        { id: "pl1", collection_case_id: "cL", resident_id: "rL", status: "active", kind: "pay_down", expected_amount: 50 },
        { id: "pl2", collection_case_id: "cL", resident_id: "rL", status: "cancelled", kind: "agreed_date" },
      ],
      aliasMap, today: TODAY, includeMasterCare: false,
    });
    const a = m.groups[0].accounts[0];
    expect(a.plans.map(p => p.id)).toEqual(["pl1"]);
    expect(a.promises.map(p => p.id)).toEqual(["pr2", "pr1"]);
    expect(a.promises[0].evidence.total).toBe(650);
    expect(a.promises[1].evidence.payments).toEqual([]);
    expect(a.lastEffortDate).toBe("2026-07-28");
    expect(a.lastEffortDaysAgo).toBe(80);
    expect(lastEffortLabel(a)).toBe("Last effort: 2026-07-28 (80 days ago)");
    expect(followUpLabel(a)).toBe("Next follow-up: 2026-07-31 OVERDUE");
    expect(a.efforts.find(e => e.id === "eL2").noMatchingPayment).toBe(true);
    expect(a.noMatchingPaymentCount).toBe(1);
    const csv = collectionsReviewCsvRows(m, () => ({ resident: "L", homes: "", llcs: "", payer: "" }));
    expect(csv[0].payment_arrangement).toContain("pay down $50.00");
    expect(csv[0].promises).toContain("Broken (not paid)");
    expect(csv.find(r => r.effort_date === "2026-07-28").effort_flag).toBe("No matching payment found");
  });
});

describe("first contact not due yet (payer contact floor)", () => {
  const slowAlias = { ...aliasMap, ks: { id: "ks", alias: "Kaiser", canonical: "kaiser", collections_track: "program_slow" } };
  const run = (dueDate) => buildCollectionsReview({
    invoices: [inv({ id: "k1", resident_id: "rk", payer_alias_id: "ks", due_date: dueDate, balance: 1000 })],
    payments: [], cases: [{ id: "ck", resident_id: "rk", payer_alias_id: "ks", status: "active" }],
    efforts: [], promises: [], plans: [], aliasMap: slowAlias, today: TODAY,
    contactFloorByTrack: { program_slow: 45, private_pay: 0 },
  }).groups.flatMap(g => g.accounts).find(a => a.resident_id === "rk");

  it("inside the floor: not flagged, shows when first contact is due", () => {
    const a = run("2026-09-23"); // 23 days past due
    expect(a.noEffort).toBe(false);
    expect(a.firstContactDue).toBe("2026-11-07");
    expect(noEffortLabel(a)).toBe("Not worked yet - first contact due 2026-11-07 (45 days past due)");
  });
  it("past the floor with no effort: NO EFFORT LOGGED", () => {
    const a = run("2026-08-01"); // 76 days
    expect(a.noEffort).toBe(true);
    expect(a.firstContactDue).toBe(null);
    expect(noEffortLabel(a)).toBe("NO EFFORT LOGGED");
  });
  it("no floor given: unchanged behaviour", () => {
    const a = build(false).groups.flatMap(g => g.accounts).find(x => x.resident_id === "r2");
    expect(a.noEffort).toBe(true);
    expect(noEffortLabel(a)).toBe("NO EFFORT LOGGED");
  });
});

describe("one card per resident, one row per payer", () => {
  it("gathers a resident's payer balances under one card, oldest-due resident first", () => {
    const accs = [
      { key: "a", resident_id: "r1", payer_alias_id: "ks", total: 1000, oldestDue: "2026-09-01", noEffort: false },
      { key: "b", resident_id: "r2", payer_alias_id: "pp", total: 50, oldestDue: "2026-09-05", noEffort: true },
      { key: "c", resident_id: "r1", payer_alias_id: "pp", total: 200, oldestDue: "2026-10-01", noEffort: true },
    ];
    const g = groupAccountsByResident(accs);
    expect(g.map(r => r.resident_id)).toEqual(["r1", "r2"]);
    expect(g[0].accounts.map(a => a.key)).toEqual(["a", "c"]);
    expect(g[0].total).toBe(1200);
    expect(g[0].oldestDue).toBe("2026-09-01");
    expect(g[0].notWorked).toBe(1);
  });
  it("names each payer's status on its own", () => {
    expect(payerWorkStatus({ noEffort: true }).kind).toBe("not_worked");
    expect(payerWorkStatus({ firstContactDue: "2027-01-06" })).toEqual({ kind: "waiting", label: "Not due for contact yet - first contact 2027-01-06" });
    expect(payerWorkStatus({ lastEffortDate: "2026-10-10", lastEffortDaysAgo: 6 }).label).toBe("Worked - last attempt 2026-10-10 (6 days ago)");
  });
  it("lists the resident's other payers with an open balance, split into not yet due and past due elsewhere", () => {
    const invs = [
      inv({ id: "o1", resident_id: "r1", payer_alias_id: "ks", due_date: "2026-11-01", balance: 900 }),
      inv({ id: "o2", resident_id: "r1", payer_alias_id: "lt", due_date: "2026-10-01", balance: 300 }),
      inv({ id: "o3", resident_id: "r1", payer_alias_id: "pp", due_date: "2026-10-01", balance: 50 }),
      inv({ id: "o4", resident_id: "r1", payer_alias_id: "ks", due_date: "2026-11-01", balance: 0 }),
      inv({ id: "o5", resident_id: "r2", payer_alias_id: "ks", due_date: "2026-11-01", balance: 70 }),
    ];
    const o = otherOpenPayers("r1", invs, ["pp"], TODAY);
    expect(o).toEqual([
      { payer_alias_id: "ks", balance: 900, pastDue: 0, nextDue: "2026-11-01" },
      { payer_alias_id: "lt", balance: 300, pastDue: 300, nextDue: "2026-10-01" },
    ]);
  });
});

describe("meeting fixes (2026-12-16)", () => {
  const P = (o) => ({ status: "completed", is_soft_deleted: false, payment_kind: "care", ...o });

  it("matches an effort to one day's payments plus that day's P&I deposit ($600 + $100 = $700)", () => {
    const effort = { amount_collected: 700, contact_date: "2026-11-17" };
    const pays = [P({ id: "a", amount: 600, payment_date: "2026-11-17" })];
    expect(effortHasNoMatchingPayment(effort, pays)).toBe(true);
    const pni = [{ txn_type: "deposit", amount: 100, transaction_date: "2026-11-17" }];
    expect(matchEffortPayment(effort, pays, pni).kind).toBe("with_pni");
    expect(effortHasNoMatchingPayment(effort, pays, pni)).toBe(false);
    // a voided P&I deposit does not count
    expect(effortHasNoMatchingPayment(effort, pays, [{ ...pni[0], voided_at: "2026-11-18" }])).toBe(true);
  });

  it("matches an effort to the same-day total across several invoices", () => {
    const effort = { amount_collected: 650, contact_date: "2026-11-02" };
    const pays = [P({ id: "a", amount: 50, payment_date: "2026-11-02" }), P({ id: "b", amount: 600, payment_date: "2026-11-02" })];
    expect(matchEffortPayment(effort, pays).kind).toBe("same_day_total");
  });

  it("an effort logged under private pay that was paid on a MasterCare invoice says so", () => {
    const m = buildCollectionsReview({
      invoices: [
        inv({ id: "pp1", resident_id: "rM", payer_alias_id: "pp", due_date: "2026-09-01", balance: 100 }),
        inv({ id: "mc1", resident_id: "rM", payer_alias_id: "lt", due_date: "2026-09-01", balance: 0, status: "paid" }),
      ],
      payments: [P({ id: "x", resident_id: "rM", invoice_id: "mc1", amount: 6351.4, payment_date: "2026-10-10" })],
      cases: [{ id: "cM", resident_id: "rM", payer_alias_id: "pp", status: "active" }],
      efforts: [{ id: "e1", collection_case_id: "cM", payer_alias_id: "pp", contact_date: "2026-10-10", amount_collected: 6351.4 }],
      aliasMap, today: TODAY,
    });
    const e = m.groups[0].accounts[0].efforts[0];
    expect(e.noMatchingPayment).toBe(false);
    expect(e.paidToOtherPayerId).toBe("lt");
  });

  it("a promise named for MasterCare on the private-pay case does not show on private pay, and copies show once", () => {
    const base = {
      invoices: [
        inv({ id: "a", resident_id: "rL", payer_alias_id: "pp", due_date: "2026-09-01", balance: 100 }),
        inv({ id: "b", resident_id: "rL", payer_alias_id: "lt", due_date: "2026-09-01", balance: 100 }),
      ],
      cases: [{ id: "cP", resident_id: "rL", payer_alias_id: "pp", status: "active" }],
      promises: [
        { id: "m1", collection_case_id: "cP", resident_id: "rL", payer_alias_id: "lt", amount: 5518.3, promise_date: "2026-10-06", status: "recorded" },
        ...[1, 2, 3].map(n => ({ id: `d${n}`, collection_case_id: "cP", resident_id: "rL", payer_alias_id: "pp", amount: 1181.7, promise_date: "2026-08-04", status: n === 1 ? "broken" : "kept", created_at: `2026-08-0${n}` })),
      ],
      aliasMap, today: TODAY,
    };
    const m = buildCollectionsReview({ ...base, includeMasterCare: true });
    const pp = m.groups.find(g => g.key === "non_mc").accounts[0];
    const lt = m.groups.find(g => g.key === "mc_long_term").accounts[0];
    expect(pp.promises.map(p => p.id)).toEqual(["d3"]);
    expect(pp.promises[0].copies).toBe(3);
    expect(promiseLine(pp.promises[0])).toContain("saved 3 times");
    expect(promiseLine(pp.promises[0])).toContain("Kept / Broken (not paid)");
    expect(lt.promises.map(p => p.id)).toEqual(["m1"]);
    expect(lt.promises[0].onOtherPayerCaseId).toBe("pp");
  });

  it("an active arrangement shows its own status; promises before it move to older promises", () => {
    const m = buildCollectionsReview({
      invoices: [inv({ id: "g", resident_id: "rG", payer_alias_id: "pp", due_date: "2026-09-01", balance: 100 })],
      cases: [{ id: "cG", resident_id: "rG", payer_alias_id: "pp", status: "active" }],
      promises: [{ id: "old", collection_case_id: "cG", resident_id: "rG", payer_alias_id: "pp", amount: 25, promise_date: "2026-07-05", status: "broken" }],
      plans: [{ id: "pl", resident_id: "rG", status: "active", kind: "pay_down", expected_amount: 25, frequency: "monthly", agreed_on: "2026-09-10", consecutive_misses: 0, last_met_period: "2026-10" }],
      aliasMap, today: TODAY,
    });
    const a = m.groups[0].accounts[0];
    expect(a.promise).toBe(null);
    expect(a.olderPromises.map(p => p.id)).toEqual(["old"]);
    expect(a.planStatus.kind).toBe("met");
    expect(promiseLabel(a)).toContain("On track");
    expect(promiseLabel(a)).not.toContain("Broken");
    expect(planStatus({ consecutive_misses: 2 }, TODAY).label).toBe("Missed - 2 payments in a row");
  });

  it("payments received list: this payer only, last 60 days, marks payments on an old invoice", () => {
    const m = buildCollectionsReview({
      invoices: [
        inv({ id: "o", resident_id: "rP", payer_alias_id: "pp", due_date: "2026-07-01", balance: 50, number: "OLD" }),
        inv({ id: "q", resident_id: "rP", payer_alias_id: "lt", due_date: "2026-07-01", balance: 0, status: "paid" }),
      ],
      payments: [
        P({ id: "1", resident_id: "rP", invoice_id: "o", amount: 200, payment_date: "2026-10-01" }),
        P({ id: "2", resident_id: "rP", invoice_id: "q", amount: 999, payment_date: "2026-10-02" }),
        P({ id: "3", resident_id: "rP", invoice_id: "o", amount: 10, payment_date: "2026-07-01" }),
      ],
      aliasMap, today: TODAY,
    });
    const a = m.groups[0].accounts[0];
    expect(a.recentPayments.map(p => p.id)).toEqual(["1"]);
    expect(a.recentPayments[0].onOldInvoice).toBe(true);
  });

  it("a new past-due invoice with only older attempts is Not worked, and the filter keeps it", () => {
    const run = (notWorkedOnly) => buildCollectionsReview({
      invoices: [
        inv({ id: "s1", resident_id: "rS", payer_alias_id: "pp", due_date: "2026-08-01", balance: 100, number: "AUG" }),
        inv({ id: "s2", resident_id: "rS", payer_alias_id: "pp", due_date: "2026-10-05", balance: 100, number: "OCT" }),
        inv({ id: "t1", resident_id: "rT", payer_alias_id: "pp", due_date: "2026-10-05", balance: 100 }),
      ],
      cases: [{ id: "cS", resident_id: "rS", payer_alias_id: "pp", status: "active" }, { id: "cT", resident_id: "rT", payer_alias_id: "pp", status: "active" }],
      efforts: [
        { id: "es", collection_case_id: "cS", contact_date: "2026-08-10" },
        { id: "et", collection_case_id: "cT", contact_date: "2026-10-10" },
      ],
      aliasMap, today: TODAY, filters: { notWorkedOnly },
    });
    const all = run(false).groups[0];
    const s = all.accounts.find(a => a.resident_id === "rS");
    expect(s.newInvoiceNotWorked).toEqual({ number: "OCT", due: "2026-10-05" });
    expect(payerWorkStatus(s).kind).toBe("not_worked");
    expect(payerWorkStatus(s).label).toContain("newest invoice OCT");
    expect(groupAccountsByResident([s])[0].notWorked).toBe(1);
    expect(run(true).groups[0].shownAccounts.map(a => a.resident_id)).toEqual(["rS"]);
  });

  it("tags CEPS, conservator and trustee; names who pays each account", () => {
    expect(accountTags({ income_payee_service: "ceps" }, [])).toEqual(["ceps"]);
    expect(accountTags({}, [{ billing_contact_name: "CEPS-4 (Last name Letters O-R Minors): POC Ethan" }])).toEqual(["ceps"]);
    expect(accountTags({ responsible_party_relationship: "conservator" }, [])).toEqual(["conservator"]);
    expect(accountTags({}, [{ billing_contact_name: "Conservator/ Public Guardian" }])).toEqual(["conservator"]);
    expect(accountTags({ responsible_party_relationship: "other", responsible_party_relationship_other: "Trustee " }, [])).toEqual(["trustee"]);
    expect(accountTags({ responsible_party_relationship: "daughter" }, [{ billing_contact_name: "Jane" }])).toEqual([]);
    const m = buildCollectionsReview({
      invoices: [inv({ id: "w", resident_id: "rW", payer_alias_id: "pp", due_date: "2026-09-01", balance: 10 })],
      billingProfiles: [{ resident_id: "rW", payer_alias_id: "pp", status: "active", billing_contact_name: "CEPS-1" }],
      residents: [{ id: "rW" }],
      aliasMap, today: TODAY,
    });
    expect(m.groups[0].accounts[0].billingContact).toBe("CEPS-1");
    expect(m.groups[0].accounts[0].tags).toEqual(["ceps"]);
  });
});
