import { describe, it, expect } from "vitest";
import {
  PLAID_HOSTS, plaidEnv, statusForPlaidError, plainPlaidError, toIngestRows, suggestMapping, nextDay, isIsoDate,
  validateMapping, addSummaries,
} from "../plaidBank.ts";

describe("plaidBank helpers", () => {
  it("only two environments, each on Plaid's own host", () => {
    expect(plaidEnv("sandbox")).toBe("sandbox");
    expect(plaidEnv("production")).toBe("production");
    expect(plaidEnv("development")).toBeNull();
    expect(PLAID_HOSTS.production).toBe("https://production.plaid.com");
    expect(PLAID_HOSTS.sandbox).toBe("https://sandbox.plaid.com");
  });

  it("login errors ask for Reconnect; others are errors; messages never echo Plaid text", () => {
    expect(statusForPlaidError("ITEM_LOGIN_REQUIRED")).toBe("login_required");
    expect(statusForPlaidError("INSTITUTION_DOWN")).toBe("error");
    expect(plainPlaidError("ITEM_LOGIN_REQUIRED")).toMatch(/Reconnect/);
    expect(plainPlaidError("INVALID_SECRET")).toMatch(/keys/);
    expect(plainPlaidError(null)).toMatch(/did not answer/);
  });

  it("maps rows to CRM accounts and leaves unmapped accounts out", () => {
    const { rows, unmapped } = toIngestRows([
      { transaction_id: "t1", account_id: "a1", amount: 12.5, date: "2026-12-22", name: "SAFEWAY", original_description: "PURCHASE SAFEWAY CARD 1234", merchant_name: "Safeway" },
      { transaction_id: "t2", account_id: "a2", amount: -40, date: "2026-12-22", name: "DEPOSIT" },
      { transaction_id: "t3", account_id: "a1", amount: 3, date: "2026-12-23", name: "PENDING", pending: true },
    ], { a1: "bank-1" });
    expect(unmapped).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ bank_account_id: "bank-1", description: "PURCHASE SAFEWAY CARD 1234", merchant_name: "Safeway", amount: 12.5, pending: false });
    expect(rows[1].pending).toBe(true);
  });

  it("suggests a CRM account only on a single exact last-four match", () => {
    const crm = [
      { id: "c1", llc_id: "LLC-0001", bank_name: "Wells Fargo", last_four: "2233" },
      { id: "c2", llc_id: "LLC-0013", bank_name: "Chase", last_four: "3809" },
      { id: "c3", llc_id: "LLC-0013", bank_name: "Chase", last_four: "3809", active: false },
    ];
    expect(suggestMapping([{ account_id: "p1", mask: "2233" }, { account_id: "p2", mask: "3817" }, { account_id: "p3", mask: "3809" }, { account_id: "p4" }], crm))
      .toEqual({ p1: "c1", p2: null, p3: "c2", p4: null });
    expect(suggestMapping([{ account_id: "p1", mask: "2233" }], [...crm, { id: "c4", llc_id: "LLC-0002", bank_name: "WF", last_four: "2233" }]))
      .toEqual({ p1: null });
  });

  it("date helpers", () => {
    expect(nextDay("2026-12-21")).toBe("2026-12-22");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2028-02-28")).toBe("2028-02-29");
    expect(isIsoDate("2026-12-22")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("12/22/2026")).toBe(false);
  });

  it("validates the mapping a person sends back", () => {
    expect(validateMapping({ p1: "c1", p2: null }, ["p1", "p2"], ["c1", "c2"])).toEqual({ ok: true, map: { p1: "c1" } });
    expect(validateMapping({ px: "c1" }, ["p1"], ["c1"]).ok).toBe(false);
    expect(validateMapping({ p1: "zzz" }, ["p1"], ["c1"]).ok).toBe(false);
    expect(validateMapping({ p1: "c1", p2: "c1" }, ["p1", "p2"], ["c1"]).ok).toBe(false);
    expect(validateMapping({ p1: null }, ["p1"], ["c1"]).ok).toBe(false);
    expect(validateMapping(null, ["p1"], ["c1"]).ok).toBe(false);
  });

  it("adds summaries", () => {
    expect(addSummaries({ inserted: 2, matched_existing: 1 }, { inserted: 3 })).toMatchObject({ inserted: 5, matched_existing: 1, already_in_crm: 0 });
  });
});
