import { describe, it, expect, vi, afterEach } from "vitest";
import { buildPniStatementPdf, pniStatementDateText } from "@/lib/pniStatement";

// The PNI Reimbursement Statement had the same two defects the ledger had before
// PR #1039: the date printed one day early (new Date("2026-11-13") is midnight
// UTC = 11/12 in Pacific) and the old facility + bookkeeping emails in header
// and footer. It now matches the ledger.
const build = (extra = {}) =>
  buildPniStatementPdf({
    resident: { first_name: "Test", last_name: "Resident" },
    facility: { name: "#12 Test Home", address: "1 Main St", email: "home@example.com" },
    owed: 37.12,
    cyclePurchases: [{ transaction_date: "2026-11-01", description: "Walmart", amount: "37.12" }],
    recipientName: "Payer",
    recipientEmail: "payer@example.com",
    ...extra,
  });

describe("PNI reimbursement statement PDF", () => {
  afterEach(() => vi.useRealTimers());

  it("Statement Date is the passed calendar date, not a day early", async () => {
    const raw = (await build({ statementDate: "2026-11-13" })).doc.output();
    expect(raw).toContain("Statement Date: 11/13/2026");
    expect(raw).not.toContain("11/12/2026");
  });

  it("with no date, Statement Date is today in Pacific time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-14T03:30:00Z")); // 7:30 PM Pacific on 11/13
    expect((await build()).doc.output()).toContain("Statement Date: 11/13/2026");
  });

  it("billing email appears exactly once, in the header; old emails gone", async () => {
    const raw = (await build({ statementDate: "2026-11-13" })).doc.output();
    expect(raw.split("billing@sacseniorcarecrm.com")).toHaveLength(2);
    expect(raw.split("Questions:")).toHaveLength(2);
    expect(raw.indexOf("Questions:")).toBeLessThan(raw.indexOf("PNI Reimbursement Statement"));
    expect(raw).not.toContain("home@example.com");
    expect(raw).not.toContain("contact@facility.com");
    expect(raw).not.toContain("bookkeeping.department02@gmail.com");
    expect(raw).toContain("$37.12");
  });

  it("pniStatementDateText handles date strings and timestamps in Pacific", () => {
    expect(pniStatementDateText("2026-11-13")).toBe("11/13/2026");
    expect(pniStatementDateText("2026-11-14T03:30:00Z")).toBe("11/13/2026");
  });
});
