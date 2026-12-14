import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { splitCards, receiptPath, receiptProblem, canCheckIn, explainCheckoutError } from "../cardCheckout";

const cards = [
  { id: "a", active: true },
  { id: "b", active: true },
  { id: "c", active: false },
];

describe("card checkout rules", () => {
  it("derives on hand = active with no open checkout", () => {
    const { onHand, checkedOut } = splitCards(cards, [
      { id: "1", card_id: "b", checked_in_at: null },
      { id: "2", card_id: "a", checked_in_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(onHand.map((c) => c.id)).toEqual(["a"]);
    expect(checkedOut.map((r) => r.card.id)).toEqual(["b"]);
  });

  it("check-in needs at least one valid receipt", () => {
    const pdf = { type: "application/pdf", size: 10 };
    expect(canCheckIn([])).toBe(false);
    expect(canCheckIn([{ type: "text/plain", size: 1 }])).toBe(false);
    expect(canCheckIn([{ type: "image/png", size: 11 * 1024 * 1024 }])).toBe(false);
    expect(canCheckIn([pdf])).toBe(true);
    expect(receiptProblem(null)).toBeTruthy();
  });

  it("builds a receipt path under the checkout folder", () => {
    expect(receiptPath("co", "f", "image/jpeg")).toBe("co/f.jpg");
    expect(receiptPath("co", "f", "text/plain")).toBeNull();
  });

  it("explains errors in plain words", () => {
    expect(explainCheckoutError({ code: "42501" })).toMatch(/not allowed/);
    expect(explainCheckoutError({ code: "23505" })).toMatch(/already checked out/);
  });
});

describe("card checkout migration", () => {
  const dir = new URL("../../../supabase/migrations/", import.meta.url);
  const file = readdirSync(dir).find((f) => f.endsWith("_card_checkout_log.sql"));
  const sql = readFileSync(new URL(file, dir), "utf8");

  it("locks everything at creation", () => {
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on public\.card_checkout from public, anon, authenticated/);
    expect(sql).not.toMatch(/authenticated_all|using \(true\)/i);
    expect(sql).toMatch(/revoke all on function public\.card_checkout_start\(uuid, text, uuid\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.card_checkout_return\(uuid, text\[\]\)\s+from public, anon/);
    expect(sql).toMatch(/'card-receipts', 'card-receipts', false/);
  });

  it("allows one open checkout per card and touches no billing object", () => {
    expect(sql).toMatch(/create unique index[^;]+\(card_id\) where checked_in_at is null/);
    expect(sql).not.toMatch(/accounting_invoice|accounting_payment|billing_profile|payer_alias|intercompany_transfer/);
    expect(sql).not.toMatch(/\bdrop (table|column)|\btruncate|\bdelete from/i);
  });
});

describe("card checkout page wiring", () => {
  it("never writes the table directly from the client", () => {
    const api = readFileSync(new URL("../cardCheckoutApi.js", import.meta.url), "utf8");
    expect(api).not.toMatch(/from\("card_checkout"\)\s*\.(insert|update|delete|upsert)/);
    expect(api).toMatch(/rpc\("card_checkout_start"/);
    expect(api).toMatch(/rpc\("card_checkout_return"/);
  });
});
