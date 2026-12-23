import { describe, it, expect, vi } from "vitest";
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
import { isMissingReceipt, RECEIPTS_REQUIRED_FROM, RECEIPT_DATE_FILTER } from "@/lib/receiptRequired";

const coded = (over = {}) => ({ status: "coded", receipt_url: null, transaction_date: "2026-12-22", description: "PURCHASE AUTHORIZED ON 12/21 WALMART", ...over });

describe("missing receipts start on 2026-12-22", () => {
  it("counts a coded store charge from the start date with no receipt", () => {
    expect(RECEIPTS_REQUIRED_FROM).toBe("2026-12-22");
    expect(isMissingReceipt(coded())).toBe(true);
    expect(isMissingReceipt(coded({ transaction_date: "2026-12-30T00:00:00" }))).toBe(true);
  });
  it("no longer counts anything before the start date", () => {
    expect(isMissingReceipt(coded({ transaction_date: "2026-12-21" }))).toBe(false);
    expect(isMissingReceipt(coded({ transaction_date: "2026-04-23" }))).toBe(false);
    expect(isMissingReceipt(coded({ transaction_date: null }))).toBe(false);
  });
  it("skips recurring bills, uncoded rows and rows with a receipt", () => {
    expect(isMissingReceipt(coded({ description: "SMUD WEB_PAY DEC 26" }))).toBe(false);
    expect(isMissingReceipt(coded({ status: "pending_coding" }))).toBe(false);
    expect(isMissingReceipt(coded({ receipt_url: "https://x/r.pdf" }))).toBe(false);
  });
  it("gives the server a date filter for the same start date", () => {
    expect(RECEIPT_DATE_FILTER).toEqual({ transaction_date: { $gte: "2026-12-22" } });
  });
});
