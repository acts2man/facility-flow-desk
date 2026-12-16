import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { pniPostingWarning, confirmPniPosting } from "../pniPostingCheck.js";

const today = "2026-12-16";
const pastDue = { id: "a", balance: 300, due_date: "2026-11-01", status: "overdue" };
const current = { id: "b", balance: 900, due_date: "2026-12-20", status: "open" };

describe("P&I posting check", () => {
  it("no arrangement and nothing past due: no prompt", () => {
    expect(pniPostingWarning({ residentName: "A B", plans: [], invoices: [current], today })).toBeNull();
    expect(pniPostingWarning({ residentName: "A B", plans: [{ status: "completed" }], invoices: [], today })).toBeNull();
  });
  it("an active arrangement prompts", () => {
    expect(pniPostingWarning({ residentName: "A B", plans: [{ status: "active" }], invoices: [], today }))
      .toMatch(/^A B has a payment arrangement on file\. Confirm/);
  });
  it("a past-due balance prompts, net of what this posting pays", () => {
    expect(pniPostingWarning({ residentName: "A B", invoices: [pastDue, current], today })).toMatch(/still owes \$300\.00 past due/);
    expect(pniPostingWarning({ residentName: "A B", invoices: [pastDue], allocations: { a: 300 }, today })).toBeNull();
    expect(pniPostingWarning({ residentName: "A B", invoices: [{ ...pastDue, is_soft_deleted: true }], today })).toBeNull();
  });
  it("asks once and returns the answer", () => {
    const yes = vi.fn(() => true);
    expect(confirmPniPosting([null, null], yes)).toBe(true);
    expect(yes).not.toHaveBeenCalled();
    const no = vi.fn(() => false);
    expect(confirmPniPosting(["x", "y"], no)).toBe(false);
    expect(no).toHaveBeenCalledTimes(1);
    expect(no.mock.calls[0][0]).toMatch(/x\n\ny\n\nPost it as P&I anyway\?/);
  });
  it("both P&I screens ask before posting", () => {
    const root = path.resolve(__dirname, "../../components/billing");
    const split = fs.readFileSync(path.join(root, "PostPaymentSplitDialog.jsx"), "utf8");
    const pni = fs.readFileSync(path.join(root, "PniTransactionDialog.jsx"), "utf8");
    expect(split).toMatch(/!pniConfirmed\(\)\) return;\s+if \(isDepositMatch\)/);
    expect(pni).toMatch(/if \(!confirmPniPosting\(\[warning\]\)\) return;\s+\}\s+saveMutation\.mutate\(\);/);
  });
});
