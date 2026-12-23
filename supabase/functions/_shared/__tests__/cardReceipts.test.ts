import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { classifyRow, openPlaidCardReceipts, parseSwitch, PLAID_RECEIPTS_SWITCH_KEY } from "../cardReceipts.ts";

// A tiny stand-in for the Supabase client: tables are arrays, filters are eq/in.
function fakeSvc(tables: Record<string, Record<string, unknown>[]>) {
  const inserts: { table: string; row: Record<string, unknown> }[] = [];
  const updates: { table: string; patch: Record<string, unknown> }[] = [];
  const from = (table: string) => {
    const f: { eq: [string, unknown][]; in: [string, unknown[]][] } = { eq: [], in: [] };
    let mode: "select" | "insert" | "update" = "select";
    let payload: Record<string, unknown> | null = null;
    const rows = () => (tables[table] ?? []).filter((r) =>
      f.eq.every(([k, v]) => r[k] === v) && f.in.every(([k, vs]) => vs.includes(r[k])));
    const q: Record<string, unknown> = {
      select: () => q, eq: (k: string, v: unknown) => { f.eq.push([k, v]); return run(); },
      in: (k: string, vs: unknown[]) => { f.in.push([k, vs]); return run(); },
      limit: () => run(), maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      insert: (row: Record<string, unknown>) => {
        mode = "insert"; payload = row;
        if (table === "receipt_pending" && (tables.receipt_pending ?? []).some((r) => r.bank_transaction_id === row.bank_transaction_id)) {
          return { select: () => ({ single: async () => ({ data: null, error: { code: "23505" } }) }) };
        }
        const withId = { id: `rp-${inserts.length + 1}`, ...row };
        (tables[table] ??= []).push(withId); inserts.push({ table, row: withId });
        return { select: () => ({ single: async () => ({ data: withId, error: null }) }) };
      },
      update: (patch: Record<string, unknown>) => { mode = "update"; payload = patch; return q; },
    };
    function run() {
      const p = Promise.resolve().then(() => {
        if (mode === "update") { updates.push({ table, patch: payload! }); return { data: null, error: null }; }
        return { data: rows(), error: null };
      });
      return Object.assign(p, q);
    }
    return q;
  };
  return { svc: { from } as never, inserts, updates };
}

const base = () => ({
  app_config: [{ key: PLAID_RECEIPTS_SWITCH_KEY, value: "2026-12-24" }],
  bank_transaction: [
    { id: "b1", source: "plaid", plaid_transaction_id: "p1", direction: "debit", pending: false, amount: 12.5, description: "PURCHASE AUTHORIZED ON 12/24 WALMART CARD 9662", vendor_name: null, card_last_four: null, llc_id: "LLC-0012", facility_id: null, transaction_date: "2026-12-24" },
    { id: "b2", source: "plaid", plaid_transaction_id: "p2", direction: "debit", pending: false, amount: 300, description: "RECURRING PAYMENT AUTHORIZED ON 12/24 PGANDE CARD 9662", vendor_name: null, card_last_four: null, llc_id: "LLC-0012", facility_id: null, transaction_date: "2026-12-24" },
    { id: "b3", source: "plaid", plaid_transaction_id: "p3", direction: "debit", pending: false, amount: 9, description: "PURCHASE AUTHORIZED ON 12/20 TARGET CARD 9662", vendor_name: null, card_last_four: null, llc_id: "LLC-0012", facility_id: null, transaction_date: "2026-12-20" },
    { id: "b4", source: "plaid", plaid_transaction_id: "p4", direction: "debit", pending: true, amount: 9, description: "PURCHASE CARD 9662", vendor_name: null, card_last_four: null, llc_id: "LLC-0012", facility_id: null, transaction_date: "2026-12-24" },
    { id: "b5", source: "csv", plaid_transaction_id: "p5", direction: "debit", pending: false, amount: 9, description: "PURCHASE CARD 9662", vendor_name: null, card_last_four: null, llc_id: "LLC-0012", facility_id: null, transaction_date: "2026-12-24" },
  ],
  card_holder: [{ id: "c1", card_last_four: "9662", llc_id: "LLC-0012", facility_ids: [], active: true }],
  cardholder_contact: [
    { id: "k1", cardholder_id: "c1", name: "A", email: "a@example.test", notification_email: true, active: true },
    { id: "k2", cardholder_id: "c1", name: "B", email: "b@example.test", notification_email: true, active: true },
    { id: "k3", cardholder_id: "c1", name: "Office", email: "o@example.test", notification_email: true, active: false },
  ],
  receipt_pending: [] as Record<string, unknown>[],
  llc: [{ llc_id: "LLC-0012", name: "Some Care LLC" }],
});

describe("Plaid card receipts", () => {
  it("is off unless the switch holds a date", async () => {
    expect(parseSwitch(null)).toBeNull();
    expect(parseSwitch("yes")).toBeNull();
    expect(parseSwitch('"2026-12-24"')).toBe("2026-12-24");
    const t = base(); t.app_config = [];
    const { svc, inserts } = fakeSvc(t);
    const sent: unknown[] = [];
    const r = await openPlaidCardReceipts(svc, ["p1"], { send: async (b) => { sent.push(b); return { error: null }; } });
    expect(r.enabled).toBe(false);
    expect(inserts).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("opens one request for a store charge and emails each active contact; skips bills, old, pending and non-Plaid rows", async () => {
    const t = base();
    const { svc } = fakeSvc(t);
    const sent: Record<string, unknown>[] = [];
    const r = await openPlaidCardReceipts(svc, ["p1", "p2", "p3", "p4", "p5"], { send: async (b) => { sent.push(b); return { error: null }; } });
    expect(r).toMatchObject({ enabled: true, opened: 1, emailed: 2, recurring: 1 });
    expect(t.receipt_pending).toHaveLength(1);
    expect(t.receipt_pending[0]).toMatchObject({ bank_transaction_id: "b1", cardholder_id: "c1", status: "pending", amount: 12.5 });
    expect(sent.map((s) => s.to_email).sort()).toEqual(["a@example.test", "b@example.test"]);
    expect(String(sent[0].subject)).toContain("$12.50");
    expect(String(sent[0].text)).toContain("/submit-receipt/");
    expect(sent[0].from_display_name).toBe("Some Care LLC");
  });

  it("never sends twice for the same charge", async () => {
    const t = base();
    const { svc } = fakeSvc(t);
    const sent: unknown[] = [];
    const send = async (b: Record<string, unknown>) => { sent.push(b); return { error: null }; };
    await openPlaidCardReceipts(svc, ["p1"], { send });
    const again = await openPlaidCardReceipts(svc, ["p1"], { send });
    expect(again.opened).toBe(0);
    expect(again.already).toBe(1);
    expect(sent).toHaveLength(2);
    expect(t.receipt_pending).toHaveLength(1);
  });

  it("classifies before any lookup", () => {
    const row = { id: "x", amount: 1, direction: "debit", description: "PURCHASE CARD 1234", vendor_name: null, card_last_four: null, llc_id: null, facility_id: null, transaction_date: "2026-12-24", pending: false };
    expect(classifyRow(row, "2026-12-24")).toEqual({ last4: "1234" });
    expect(classifyRow({ ...row, direction: "credit" }, "2026-12-24")).toEqual({ skip: "not_outflow" });
    expect(classifyRow({ ...row, description: "PURCHASE" }, "2026-12-24")).toEqual({ skip: "no_card" });
  });

  it("uses the same skip list and email as the CSV import", () => {
    const src = fs.readFileSync(path.resolve("src/lib/cardReceiptMatch.js"), "utf8");
    expect(src).toContain('from "../../supabase/functions/_shared/cardReceiptRules.ts"');
    expect(src).not.toMatch(/RECURRING_BILL_PATTERNS = \[/);
  });

  it("plaid-bank calls it only after a real ingest", () => {
    const src = fs.readFileSync(path.resolve("supabase/functions/plaid-bank/index.ts"), "utf8");
    expect(src).toMatch(/opts\.dryRun \? null : await openPlaidCardReceipts\(/);
  });
});
