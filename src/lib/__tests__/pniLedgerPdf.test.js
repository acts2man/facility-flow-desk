import { describe, it, expect, vi, afterEach } from "vitest";
import { buildPniLedgerPdf, computePniTotals, pniBalanceTone } from "@/lib/pniStatement";

// Yael Larkspur's live rows (read 2026-11-13). The $250.16 deposit (ref 1430940)
// was soft-deleted 2026-09-11 and must not reach the ledger PDF.
const row = (o) => ({ voided_at: null, deleted_at: null, reimbursable: true, ...o });
const WALTER = [
  row({ txn_type: "purchase", amount: "17.80", reimbursable: false, transaction_date: "2026-02-17", description: "Cigarettes" }),
  row({ txn_type: "purchase", amount: "37.12", transaction_date: "2026-03-12", description: "PNI-Walmart" }),
  row({ txn_type: "purchase", amount: "20.73", reimbursable: false, transaction_date: "2026-05-18", description: "Cigarettes" }),
  row({ txn_type: "deposit", amount: "54.92", transaction_date: "2026-06-12", description: "PNI", source_name: "Payee", reference_number: "1421379" }),
  row({ txn_type: "purchase", amount: "20.73", reimbursable: false, transaction_date: "2026-07-30", description: "Cigarettes" }),
  row({ txn_type: "deposit", amount: "41.46", transaction_date: "2026-08-06", description: "PNI", source_name: "CEPS Payee", reference_number: "1427681" }),
  row({ txn_type: "deposit", amount: "250.16", transaction_date: "2026-09-03", description: "PNI", source_name: "CEPS", reference_number: "1430940", deleted_at: "2026-09-11T18:34:22Z" }),
  row({ txn_type: "deposit", amount: "128.00", transaction_date: "2026-10-01", description: "PNI", source_name: "CEPS", reference_number: "1433567" }),
  row({ txn_type: "purchase", amount: "23.10", reimbursable: false, transaction_date: "2026-11-09", description: "Cigarettes" }),
];

describe("PNI ledger PDF", () => {
  it("totals exclude soft-deleted rows (Yael Larkspur)", () => {
    const t = computePniTotals(WALTER);
    expect(t.totalDeposited.toFixed(2)).toBe("224.38");
    expect(t.totalSpent.toFixed(2)).toBe("37.12");
    expect(t.balance.toFixed(2)).toBe("187.26");
  });

  const build = (extra = {}) =>
    buildPniLedgerPdf({
      resident: { first_name: "Walter", last_name: "Res234" },
      facility: { name: "#12 Test Home", address: "1 Main St", email: "home@example.com" },
      transactions: WALTER,
      ...extra,
    });

  afterEach(() => vi.useRealTimers());

  it("PDF shows the same totals and omits the deleted deposit", async () => {
    const raw = (await build({ statementDate: "2026-11-13" })).doc.output();
    expect(raw).toContain("$224.38");
    expect(raw).toContain("$37.12");
    expect(raw).toContain("$187.26");
    expect(raw).not.toContain("1430940");
    expect(raw).not.toContain("437.42");
  });

  it("header keeps name + address, has one Questions line, and the billing email appears exactly once", async () => {
    const raw = (await build({ statementDate: "2026-11-13" })).doc.output();
    expect(raw).toContain("Test Home");
    expect(raw).toContain("1 Main St");
    expect(raw.split("billing@sacseniorcarecrm.com")).toHaveLength(2); // exactly one occurrence
    expect(raw.split("Questions:")).toHaveLength(2);
    expect(raw).toContain("Questions: contact billing@sacseniorcarecrm.com");
    expect(raw).not.toContain("home@example.com");
    expect(raw).not.toContain("contact@facility.com");
    expect(raw).not.toContain("bookkeeping.department02@gmail.com");
    // The Questions line is in the header (above the title), not the footer.
    expect(raw.indexOf("Questions:")).toBeLessThan(raw.indexOf("PNI Account Ledger"));
  });

  it("Statement Date is the passed calendar date, not shifted a day (TZ-independent parse)", async () => {
    const raw = (await build({ statementDate: "2026-11-13" })).doc.output();
    expect(raw).toContain("Statement Date: 11/13/2026");
  });

  it("with no date given, Statement Date is today in Pacific time", async () => {
    // 12:13 PM Pacific on 2026-11-13 (20:13 UTC) -> 11/13/2026
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-13T20:13:00Z"));
    expect((await build()).doc.output()).toContain("Statement Date: 11/13/2026");
    // 7:30 PM Pacific on 11/13 is already 11/14 in UTC -> must still be 11/13
    vi.setSystemTime(new Date("2026-11-14T03:30:00Z"));
    expect((await build()).doc.output()).toContain("Statement Date: 11/13/2026");
  });
});

// Troy, 2026-11-15: "make the amount green when a credit and red when owing,
// I'm always confused whether they have money or owe money."
describe("PNI balance color and label", () => {
  it("pniBalanceTone: credit is green, owed is red, zero is neither", () => {
    expect(pniBalanceTone(187.26)).toMatchObject({ tone: "credit", label: "Credit on account", rgb: [5, 150, 105] });
    expect(pniBalanceTone(-37.12)).toMatchObject({ tone: "owed", label: "Amount owed", rgb: [225, 29, 72] });
    expect(pniBalanceTone(0)).toMatchObject({ tone: "zero", label: "" });
    expect(pniBalanceTone(-0.004)).toMatchObject({ tone: "zero", label: "" });
    expect(pniBalanceTone("12.50").tone).toBe("credit");
  });

  const ledger = (transactions) =>
    buildPniLedgerPdf({ resident: { first_name: "A", last_name: "B" }, facility: {}, transactions, statementDate: "2026-11-13" });

  it("Walter's ledger: Current Balance $187.26 is green with 'Credit on account'", async () => {
    const raw = (await ledger(WALTER)).doc.output();
    expect(raw).toContain("Credit on account");
    expect(raw).not.toContain("Amount owed");
    // jsPDF writes the fill color for text as "r g b rg" right before it.
    const at = raw.indexOf("(Credit on account)");
    expect(raw.slice(Math.max(0, at - 400), at)).toMatch(/0\.02\d* 0\.58\d* 0\.41\d* rg/);
  });

  it("a negative balance is red with 'Amount owed'", async () => {
    const raw = (await ledger([row({ txn_type: "purchase", amount: "40.00", transaction_date: "2026-11-01" })])).doc.output();
    expect(raw).toContain("Amount owed");
    expect(raw).toContain("$-40.00");
    const at = raw.indexOf("(Amount owed)");
    expect(raw.slice(Math.max(0, at - 400), at)).toMatch(/0\.88\d* 0\.11\d* 0\.28\d* rg/);
  });

  it("a zero balance has no label", async () => {
    const raw = (await ledger([
      row({ txn_type: "deposit", amount: "10.00", transaction_date: "2026-11-01" }),
      row({ txn_type: "purchase", amount: "10.00", transaction_date: "2026-11-02" }),
    ])).doc.output();
    expect(raw).not.toContain("Credit on account");
    expect(raw).not.toContain("Amount owed");
  });
});
