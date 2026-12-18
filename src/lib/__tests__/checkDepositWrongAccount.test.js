import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { transferByDeposit, transferIsOpen, transferLine, problemOutcome } from "@/lib/checkDeposits";

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261218144100_check_deposit_wrong_account_transfer.sql"),
  "utf8",
);
const ICT_LIB = fs.readFileSync(path.resolve(__dirname, "../intercompanyTransfer.js"), "utf8");

describe("transferByDeposit", () => {
  it("prefers a live transfer over a canceled one, else the newest", () => {
    const map = transferByDeposit([
      { deposit_id: "d1", status: "canceled", created_at: "2026-12-18T02" },
      { deposit_id: "d1", status: "pending", created_at: "2026-12-18T01" },
      { deposit_id: "d2", status: "canceled", created_at: "2026-12-18T01" },
      { deposit_id: "d2", status: "canceled", created_at: "2026-12-18T03" },
      { status: "pending" },
    ]);
    expect(map.d1.status).toBe("pending");
    expect(map.d2.created_at).toBe("2026-12-18T03");
    expect(Object.keys(map)).toEqual(["d1", "d2"]);
  });
  it("handles nothing", () => expect(transferByDeposit(null)).toEqual({}));
});

describe("transferIsOpen", () => {
  it("is open only while pending or in transit", () => {
    expect(transferIsOpen({ status: "pending" })).toBe(true);
    expect(transferIsOpen({ status: "in_transit" })).toBe(true);
    expect(transferIsOpen({ status: "confirmed" })).toBe(false);
    expect(transferIsOpen({ status: "canceled" })).toBe(false);
    expect(transferIsOpen(undefined)).toBe(false);
  });
});

describe("transferLine", () => {
  it("names both accounts and the status", () => {
    const line = transferLine({
      amount: 2172.5, status: "in_transit", expected_by: "2026-12-20",
      from_name: "Vita Bella", from_last4: "7959", to_name: "Legacy Lane", to_last4: "9090",
    });
    expect(line).toContain("Vita Bella ...7959");
    expect(line).toContain("Legacy Lane ...9090");
    expect(line).toContain("in transit (expected 2026-12-20)");
  });
  it("is empty with no transfer", () => expect(transferLine(null)).toBe(""));
});

describe("problemOutcome", () => {
  it("says a transfer was drafted", () => {
    expect(problemOutcome({ transfers: [{ drafted: true }] }).title).toMatch(/Transfer drafted/);
  });
  it("explains why nothing was drafted", () => {
    expect(problemOutcome({ transfers: [{ drafted: false, reason: "unknown_account" }] }).description)
      .toMatch(/not one of our companies' accounts/);
    expect(problemOutcome({}).description).toBeUndefined();
  });
});

describe("migration safety properties", () => {
  it("never blocks and keeps the drafting function off the browser", () => {
    expect(MIGRATION).toMatch(/revoke all on function public\.check_deposit_draft_transfer\(uuid, uuid\) from public, anon, authenticated/i);
    expect(MIGRATION).toMatch(/set search_path = public, pg_temp/);
  });
  it("allows one live transfer per deposit", () => {
    expect(MIGRATION).toMatch(/uq_intercompany_transfer_check_deposit_live/);
  });
  it("finds the sender by the operations token, never by name", () => {
    expect(MIGRATION).toMatch(/'operations'/);
    expect(MIGRATION).not.toMatch(/Nina|Troy|Desiree/i);
  });
});

describe("confirm with no invoice", () => {
  it("posts no payment for a cash-only transfer", () => {
    const branch = ICT_LIB.slice(ICT_LIB.indexOf("if (!fresh.invoice_id)"), ICT_LIB.indexOf("const invoice = await fetchOne"));
    expect(branch).toContain('status: "confirmed"');
    expect(branch).not.toContain("AccountingPayment");
  });
});
