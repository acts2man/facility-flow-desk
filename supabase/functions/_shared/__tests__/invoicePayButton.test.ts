import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveInvoicePayUrl } from "../invoicePayButton.ts";

// A fake supabase client: answers the one llc lookup and records every table
// touched, so a test can prove nothing was written to accounting_invoice.
function fakeSupa(llcResult: { data: any; error?: any } | (() => never)) {
  const tables: string[] = [];
  const supa = {
    tables,
    from(table: string) {
      tables.push(table);
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        update: () => { throw new Error(`unexpected write to ${table}`); },
        insert: () => { throw new Error(`unexpected write to ${table}`); },
        maybeSingle: async () => {
          if (typeof llcResult === "function") return llcResult();
          return { data: llcResult.data, error: llcResult.error ?? null };
        },
      };
      return chain;
    },
  };
  return supa;
}

const INV = {
  id: "inv-1",
  number: "LLC0001-INV-2026-0181",
  llc_id: "LLC-0001",
  balance: 4500,
  // A legacy link already on the row must NOT be reused when the flag is off.
  stripe_payment_url: "https://buy.stripe.com/test_legacy",
  stripe_link_amount: 4500,
};
const BASE = "https://sacseniorcarecrm.com";

describe("resolveInvoicePayUrl — hosted_checkout_enabled is the only switch", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchSpy = vi.fn(async () => { throw new Error("fetch must not be called"); });
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("flag false → no link, no Stripe call, no token, no invoice write", async () => {
    const supa = fakeSupa({ data: { hosted_checkout_enabled: false } });
    const issueToken = vi.fn(async () => "tok");
    const url = await resolveInvoicePayUrl(supa, INV, issueToken, BASE);
    expect(url).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(issueToken).not.toHaveBeenCalled();
    expect(supa.tables).toEqual(["llc"]);
  });

  it.each([
    ["flag null", { data: { hosted_checkout_enabled: null } }],
    ["no llc row", { data: null }],
    ["lookup error", { data: null, error: { message: "boom" } }],
  ])("%s → no link, no Stripe call", async (_label, res) => {
    const supa = fakeSupa(res as any);
    const issueToken = vi.fn(async () => "tok");
    expect(await resolveInvoicePayUrl(supa, INV, issueToken, BASE)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(issueToken).not.toHaveBeenCalled();
  });

  it("lookup throws → no link (fails closed, does not throw)", async () => {
    const supa = fakeSupa(() => { throw new Error("network"); });
    expect(await resolveInvoicePayUrl(supa, INV, vi.fn(), BASE)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("invoice with no llc_id → no link, no lookup", async () => {
    const supa = fakeSupa({ data: { hosted_checkout_enabled: true } });
    expect(await resolveInvoicePayUrl(supa, { ...INV, llc_id: null }, vi.fn(), BASE)).toBeNull();
    expect(supa.tables).toEqual([]);
  });

  it("flag true → hosted /pay/<token> link, still no Stripe call", async () => {
    const supa = fakeSupa({ data: { hosted_checkout_enabled: true } });
    const issueToken = vi.fn(async () => "abc123");
    const url = await resolveInvoicePayUrl(supa, INV, issueToken, BASE);
    expect(url).toBe(`${BASE}/pay/abc123`);
    expect(url).not.toMatch(/stripe\.com/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("flag true but token mint fails → no link (no legacy fallback)", async () => {
    const supa = fakeSupa({ data: { hosted_checkout_enabled: true } });
    expect(await resolveInvoicePayUrl(supa, INV, vi.fn(async () => null), BASE)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("send-invoices source — the legacy Payment Link rail is gone", () => {
  const src = readFileSync(
    path.resolve(process.cwd(), "supabase/functions/send-invoices/index.ts"),
    "utf8",
  );
  // Comments may mention buy.stripe.com history; check code only.
  const code = src
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

  it("never calls the Stripe API", () => {
    expect(code).not.toMatch(/api\.stripe\.com/);
    expect(code).not.toMatch(/resolveStripeKey/);
  });

  it("never reads or writes the legacy stripe_payment_url / link fields", () => {
    expect(code).not.toMatch(/stripe_payment_url/);
    expect(code).not.toMatch(/stripe_payment_link_id/);
    expect(code).not.toMatch(/stripe_link_amount/);
  });

  it("gets its pay URL only from resolveInvoicePayUrl", () => {
    expect(code).toMatch(/const payUrl = await resolveInvoicePayUrl\(/);
    expect(code.match(/payUrl\s*=/g)).toHaveLength(1);
  });
});
