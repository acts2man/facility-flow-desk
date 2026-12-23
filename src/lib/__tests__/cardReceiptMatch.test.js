// Card-charge -> receipt-request loop: the import lookup and the result summary.
// The bug this pins (found 2026-12-23): the screens send a SIGNED amount (debit negative) but
// ingest_bank_transactions stores abs(amount) + direction, so re-finding the row by the signed
// amount never matched a card charge and no receipt email went out for a CSV import.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const calls = [];
let rows = [];
vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: new Proxy({}, { get: (_t, name) => ({
      filter: async (q = {}) => {
        calls.push({ name, q });
        if (name !== "BankTransaction") return [];
        return rows.filter((r) => Object.entries(q).every(([k, v]) => r[k] === v));
      },
      create: async () => ({}), update: async () => ({}),
    }) }),
    functions: { invoke: async () => ({}) },
  },
}));

const mod = await import("@/lib/cardReceiptMatch");

beforeEach(() => { calls.length = 0; rows = []; });

describe("storedAmountAndDirection", () => {
  it("turns a signed screen amount into what the server stores", () => {
    expect(mod.storedAmountAndDirection(-42.5)).toEqual({ amount: 42.5, direction: "debit" });
    expect(mod.storedAmountAndDirection(10)).toEqual({ amount: 10, direction: "credit" });
    expect(mod.storedAmountAndDirection("x")).toEqual({ amount: null, direction: null });
  });
});

describe("findInsertedBankTransaction", () => {
  it("finds the row by import_batch_id when given", async () => {
    rows = [{ id: "a", import_batch_id: "b1", amount: 5, direction: "debit" }];
    const r = await mod.findInsertedBankTransaction({ import_batch_id: "b1", amount: -5 });
    expect(r?.id).toBe("a");
    expect(calls[0].q).toEqual({ import_batch_id: "b1" });
  });

  it("never guesses when a batch id names two rows", async () => {
    rows = [{ id: "a", import_batch_id: "b1" }, { id: "b", import_batch_id: "b1" }];
    expect(await mod.findInsertedBankTransaction({ import_batch_id: "b1" })).toBeNull();
  });

  it("fallback looks up the STORED (positive) amount and direction, not the signed one", async () => {
    rows = [{ id: "c", bank_account_id: "acct", transaction_date: "2026-12-21", amount: 12.34, direction: "debit", description: "PURCHASE CARD 1234" }];
    const r = await mod.findInsertedBankTransaction({
      bank_account_id: "acct", transaction_date: "2026-12-21", amount: -12.34, description: "PURCHASE CARD 1234",
    });
    expect(r?.id).toBe("c");
    expect(calls[0].q).toMatchObject({ amount: 12.34, direction: "debit" });
  });
});

describe("tallyReceiptResult / describeReceiptRun", () => {
  it("counts requests, emails, cards with no contact and unknown cards", () => {
    const run = { requested: 0, emailed: 0, noContact: 0, unmatchedCards: new Set(), failed: 0 };
    mod.tallyReceiptResult(run, { matched: true, notified: 1 });
    mod.tallyReceiptResult(run, { matched: true, notified: 0 });
    mod.tallyReceiptResult(run, { matched: false, reason: "no_card_holder", last4: "9999" });
    mod.tallyReceiptResult(run, { matched: false, reason: "no_card" });
    mod.tallyReceiptResult(run, { matched: false, reason: "already_exists" });
    mod.tallyReceiptResult(run, { matched: false, reason: "row_not_found" });
    expect(run.requested).toBe(2);
    expect(run.emailed).toBe(1);
    expect(run.noContact).toBe(1);
    expect([...run.unmatchedCards]).toEqual(["9999"]);
    expect(run.failed).toBe(1);
    const text = mod.describeReceiptRun({ ...run, unmatchedCards: [...run.unmatchedCards] });
    expect(text).toContain("2 receipt requests opened, 1 emailed");
    expect(text).toContain("ending 9999");
  });
});

describe("call sites pass the batch id", () => {
  for (const f of ["src/pages/BankImport.jsx", "src/components/finance/ManualBankTransactionDialog.jsx"]) {
    it(f, () => {
      const src = fs.readFileSync(path.resolve(f), "utf8");
      expect(src).toMatch(/handleImportedTransactionForReceipt\(\{\s*import_batch_id: data\.import_batch_id,/);
    });
  }
});

describe("email", () => {
  it("says what to do and shows only the last 4", () => {
    const src = fs.readFileSync(path.resolve("supabase/functions/_shared/cardReceiptRules.ts"), "utf8");
    expect(src).toContain("This charge needs to be expense coded");
    expect(src).toContain("attach the receipt");
    expect(src).toContain("Card: ending ${cardLast4}");
  });
});

describe("migration", () => {
  it("adds a unique index so one charge gets one receipt request", () => {
    const sql = fs.readFileSync(path.resolve("supabase/migrations/20261224160300_receipt_pending_one_per_transaction.sql"), "utf8");
    expect(sql).toMatch(/create unique index if not exists receipt_pending_one_per_bank_transaction\s+on public\.receipt_pending \(bank_transaction_id\)\s+where bank_transaction_id is not null/);
    expect(sql).not.toMatch(/\b(drop|delete|truncate)\b/i);
  });
});

describe("batch id given but not found", () => {
  it("does not fall back to an older same-day charge", async () => {
    rows = [{ id: "old", bank_account_id: "acct", transaction_date: "2026-12-21", amount: 5, direction: "debit" }];
    const r = await mod.findInsertedBankTransaction({ import_batch_id: "missing", bank_account_id: "acct", transaction_date: "2026-12-21", amount: -5 });
    expect(r).toBeNull();
  });
});

describe("backfill cutoff", () => {
  it("only offers charges imported on or after the cutoff", async () => {
    const { BACKFILL_IMPORTED_ON_OR_AFTER, importedPacificDate } = mod;
    const findCandidates = (ts) => ts.filter((t) => t.direction === "debit" && (importedPacificDate(t) || "") >= BACKFILL_IMPORTED_ON_OR_AFTER);
    const src = fs.readFileSync(path.resolve("src/components/admin/BackfillCardReceiptsButton.jsx"), "utf8");
    expect(src).toMatch(/if \(!imported \|\| imported < BACKFILL_IMPORTED_ON_OR_AFTER\) return false;/);
    expect(BACKFILL_IMPORTED_ON_OR_AFTER).toBe("2026-12-22");
    expect(src).toMatch(/if \(!dated \|\| dated < RECEIPTS_REQUIRED_FROM\) return false;/);
    const out = findCandidates([
      { id: "old", direction: "debit", card_last_four: "1111", created_at: "2026-12-04T20:00:00Z" },
      { id: "new", direction: "debit", card_last_four: "1111", created_at: "2026-12-22T23:31:00Z" },
      { id: "late-utc", direction: "debit", card_last_four: "1111", created_at: "2026-12-22T05:00:00Z" }, // Dec 21 PT
      { id: "credit", direction: "credit", card_last_four: "1111", created_at: "2026-12-22T23:31:00Z" },
    ]);
    expect(out.map((t) => t.id)).toEqual(["new"]);
  });
});

// Owner rule 2026-12-23: rent, utilities, insurance and recurring bills stay in Expense Coding
// with no receipt email; store and online purchases still go to the card holder.
describe("recurring bills get no receipt request", () => {
  const d = (merchant, kind = "PURCHASE") =>
    `${kind}                                AUTHORIZED ON   12/10 ${merchant}        SACRAMENTO    CA  S586344539104833   CARD 2117`;

  it.each([
    d("PG&E/EZ-PAY", "RECURRING PAYMENT"),
    d("PGANDE WEB ONLINE DEC 26"),
    d("Walmart+ Member 12", "RECURRING PAYMENT"),
    d("SMUD UTILITY BILL"),
    d("CITYOFSAC-UTILITIE"),
    d("FLORIN COUNTY WATER DIST"),
    d("STATE FARM INSURANCE"),
    d("ABC PROPERTY MGMT RENT"),
  ])("exempts %s", (desc) => {
    expect(mod.isRecurringBill({ description: desc })).toBe(true);
  });

  it.each([
    d("WALMART.COM 800-925"), d("AMAZON MARK* 5X1"), d("THE HOME DEPOT"), d("TARGET T-1025"),
    d("DOLLARTREE"), d("COSTCO WHSE #0"), d("CURRENT PARENTS STORE"), d("LYFT   *STANDARD"),
  ])("still emails %s", (desc) => {
    expect(mod.isRecurringBill({ description: desc })).toBe(false);
  });

  it("reads the vendor name too", () => {
    expect(mod.isRecurringBill({ description: d("FLORIN COUNTY WD"), vendor_name: "Florin County Water Dist" })).toBe(true);
  });

  it("stops before any receipt request is opened", async () => {
    const res = await mod.createReceiptRequestForTransaction({
      id: "t1", direction: "debit", amount: 339.29, card_last_four: "2117", description: d("PG&E/EZ-PAY", "RECURRING PAYMENT"),
    });
    expect(res).toMatchObject({ matched: false, reason: "recurring_bill" });
    expect(calls.some((c) => c.name === "ReceiptPending" || c.name === "CardHolder")).toBe(false);
  });

  it("counts them on the import result screen", () => {
    const run = { requested: 0, emailed: 0, noContact: 0, recurringBills: 0, unmatchedCards: new Set(), failed: 0 };
    mod.tallyReceiptResult(run, { matched: false, reason: "recurring_bill" });
    expect(run.recurringBills).toBe(1);
    expect(mod.describeReceiptRun({ ...run, unmatchedCards: [] })).toMatch(/1 recurring bill .* left in Expense Coding/);
  });
});
