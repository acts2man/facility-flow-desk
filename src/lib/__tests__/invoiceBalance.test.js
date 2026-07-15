import { describe, it, expect } from "vitest";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";

describe("recomputeInvoiceBalance — canonical balance + status", () => {
  it("recomputes from scratch, never delta-patching (paid-in-full invoice edited down)", () => {
    // Edward Harrison: $4,500 total / $4,500 paid, then total edited to $4,000.
    // Delta-patching gave a bogus ~$5. Canonical gives a -$500 credit, status paid.
    const r = recomputeInvoiceBalance({ total: 4000, amount_paid: 4500, balance: 0, status: "paid" });
    expect(r.balance).toBe(-500);
    expect(r.status).toBe("paid");
    expect(r.balance).not.toBe(5);
  });

  it("does not strand credits when total is edited down (no bogus -$34,040)", () => {
    // Bradshaw family: credits_applied stranded under delta-patching.
    const r = recomputeInvoiceBalance({ total: 5000, amount_paid: 0, credits_applied: 5000, status: "open" });
    // Canonical: 5000 - 0 - 5000 = 0 → fully settled via credit, never a wild negative.
    expect(r.balance).toBe(0);
    expect(r.status).toBe("paid");
  });

  it("open invoice with a partial payment → balance = total - paid, non-terminal status", () => {
    const r = recomputeInvoiceBalance({ total: 200, amount_paid: 50, status: "open" });
    expect(r.balance).toBe(150);
    // Stored within the open/overdue vocabulary; the display layer surfaces "Partial".
    expect(r.status).toBe("open");
  });

  it("full payment → balance 0, status paid", () => {
    const r = recomputeInvoiceBalance({ total: 200, amount_paid: 200, status: "open" });
    expect(r.balance).toBe(0);
    expect(r.status).toBe("paid");
  });

  it("write_off is terminal → balance forced to $0, status kept", () => {
    const r = recomputeInvoiceBalance({ total: 3000, amount_paid: 0, write_offs_applied: 3000, status: "write_off" });
    expect(r.balance).toBe(0);
    expect(r.status).toBe("write_off");
  });

  it("void is terminal → balance forced to $0, status kept", () => {
    const r = recomputeInvoiceBalance({ total: 1200, amount_paid: 300, balance: 900, status: "void" });
    expect(r.balance).toBe(0);
    expect(r.status).toBe("void");
  });

  it("preserves an existing 'overdue' marker while a balance remains", () => {
    const r = recomputeInvoiceBalance({ total: 500, amount_paid: 100, status: "overdue" });
    expect(r.balance).toBe(400);
    expect(r.status).toBe("overdue");
  });

  it("reopens a previously-paid invoice when the total is edited up", () => {
    const r = recomputeInvoiceBalance({ total: 5000, amount_paid: 4500, status: "paid" });
    expect(r.balance).toBe(500);
    expect(r.status).toBe("open");
  });

  it("subtracts all four applied buckets and rounds to cents", () => {
    const r = recomputeInvoiceBalance({
      total: 1000.5,
      amount_paid: 200.25,
      credits_applied: 100.1,
      write_offs_applied: 50.05,
      status: "open",
    });
    expect(r.balance).toBe(650.1);
    expect(r.status).toBe("open");
  });

  it("treats missing/non-numeric fields as zero", () => {
    const r = recomputeInvoiceBalance({ total: "300", status: "open" });
    expect(r.balance).toBe(300);
    expect(r.status).toBe("open");
  });
});
