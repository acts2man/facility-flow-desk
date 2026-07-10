import { describe, it, expect } from "vitest";
import { LEDGER_COLUMNS, ledgerToCsv, ledgerFilename, ledgerPrintHtml } from "@/lib/bedLeaseLedger";
import { mcByResidentMonth } from "@/lib/bedLeaseMastercare";

// Mirror the pages' monthIndex (timezone-safe year*12+month).
function monthIndex(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}

const sampleRows = [
  {
    home: "Sunrise Villa",
    resident: "Alice Adams",
    serviceMonth: "Mar 2026",
    payoutOwed: 4282.44,
    status: "Paid",
    paidDate: "2026-03-20",
    paymentAmount: 4282.44,
    paymentReference: "Chase txn #55123",
    mcBilled: 6000,
    mcPaidUs: 6000,
  },
  {
    home: "Sunrise Villa",
    resident: "Bob, Jr. \"BJ\" Brown",
    serviceMonth: "Apr 2026",
    payoutOwed: 3000,
    status: "Pending",
    paidDate: "",
    paymentAmount: null,
    paymentReference: "",
    mcBilled: 5000,
    mcPaidUs: 0,
  },
];
const sampleTotals = { totalOwed: 7282.44, totalPaid: 4282.44, balance: 3000 };

describe("mcByResidentMonth", () => {
  it("buckets billed/paid/owes per (resident_id, month) and skips null resident/date", () => {
    const invoices = [
      { resident_id: "r1", period_start: "2026-03-01", total: 4000, amount_paid: 4000, balance: 0 },
      { resident_id: "r1", period_start: "2026-03-20", total: 2000, amount_paid: 0, balance: 2000 },
      { resident_id: "r2", period_start: "2026-03-01", total: 1000, amount_paid: 1000, balance: 0 },
      { resident_id: null, period_start: "2026-03-01", total: 999, amount_paid: 0, balance: 999 },
      { resident_id: "r3", period_start: "bad-date", total: 500, amount_paid: 0, balance: 500 },
    ];
    const buckets = mcByResidentMonth(invoices, monthIndex);
    const mar = 2026 * 12 + 2;
    expect(buckets.get(`r1|${mar}`)).toEqual({ billed: 6000, paid: 4000, owes: 2000 });
    expect(buckets.get(`r2|${mar}`)).toEqual({ billed: 1000, paid: 1000, owes: 0 });
    expect(buckets.has(`r3|${monthIndex("bad-date")}`)).toBe(false);
    expect(buckets.size).toBe(2); // null resident + bad date both skipped
  });
});

describe("ledgerToCsv", () => {
  const csv = ledgerToCsv(sampleRows, sampleTotals);
  const lines = csv.split("\r\n");

  it("emits the header row in the documented column order", () => {
    expect(lines[0]).toBe(LEDGER_COLUMNS.join(","));
  });

  it("formats money to 2dp and leaves an unpaid row's payment amount blank", () => {
    // Row 1 (Alice) — fully paid with a reference.
    expect(lines[1]).toBe(
      'Sunrise Villa,Alice Adams,Mar 2026,4282.44,Paid,2026-03-20,4282.44,Chase txn #55123,6000.00,6000.00',
    );
    // Row 2 (Bob) — pending: blank Paid Date + blank Payment Amount, quoted name.
    expect(lines[2]).toBe(
      'Sunrise Villa,"Bob, Jr. ""BJ"" Brown",Apr 2026,3000.00,Pending,,,,5000.00,0.00',
    );
  });

  it("appends a totals row and an explicit balance line", () => {
    // lines: [header, r1, r2, "", TOTALS, Balance]
    expect(lines[3]).toBe("");
    expect(lines[4]).toBe("TOTALS,,,7282.44,,,4282.44,,,");
    expect(lines[5]).toBe("Balance owed to home,,,3000.00,,,,,,");
  });
});

describe("ledgerFilename", () => {
  it("sanitizes the home name and appends the date", () => {
    expect(ledgerFilename("Sunrise Villa #3", "2026-07-10")).toBe("Sunrise_Villa_3_bedlease_ledger_2026-07-10.csv");
    expect(ledgerFilename("", "2026-07-10")).toBe("home_bedlease_ledger_2026-07-10.csv");
  });
});

describe("ledgerPrintHtml", () => {
  const html = ledgerPrintHtml(sampleRows, sampleTotals, "Sunrise Villa", "2026-07-10");

  it("escapes HTML and renders currency-formatted totals", () => {
    expect(html).toContain("Sunrise Villa — Bed Lease Payout Ledger");
    // esc() only touches & < > — quotes pass through unchanged.
    expect(html).toContain('Bob, Jr. "BJ" Brown');
    expect(html).toContain("$7,282.44"); // total owed
    expect(html).toContain("$3,000.00"); // balance
    expect(html).toContain("Balance owed to home");
  });

  it("angle brackets in data cannot inject markup", () => {
    const evil = ledgerPrintHtml(
      [{ ...sampleRows[0], resident: "<script>x</script>" }],
      sampleTotals,
      "Home",
      "2026-07-10",
    );
    expect(evil).not.toContain("<script>x</script>");
    expect(evil).toContain("&lt;script&gt;x&lt;/script&gt;");
  });
});
