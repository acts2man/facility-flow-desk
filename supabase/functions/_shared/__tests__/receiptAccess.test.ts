// Who may get a payment receipt (render-payment-receipt), asserted without a deploy: the pure gate, the email
// decision, and a source-order check that the service-role client is created only after the gate.
// The real handler, end to end, is in renderPaymentReceipt.handler.test.ts.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  authorizeReceiptCaller, emailDeliveryDecision, LIVE_EMAIL_APPROVED_IN_WRITING,
  NOT_ALLOWED_BODY, EMAIL_NOT_ENABLED_BODY, RECEIPT_ACCESS_RPC, type UserClient,
} from "../receiptAccess.ts";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
const ANON = jwt({ role: "anon", iss: "supabase" });
const USER = (sub: string) => jwt({ role: "authenticated", sub });

type Spec = {
  user?: { id: string } | null; getUserError?: unknown; getUserThrows?: boolean;
  profile?: { id: string; is_active: unknown } | null; profileError?: unknown; profileThrows?: boolean;
  rpc?: unknown; rpcError?: unknown; rpcThrows?: boolean;
};
function client(spec: Spec, calls: string[] = []): UserClient {
  return {
    auth: {
      getUser: async () => {
        calls.push("getUser");
        if (spec.getUserThrows) throw new Error("auth down");
        return { data: { user: spec.user === undefined ? { id: "u1" } : spec.user }, error: spec.getUserError ?? null };
      },
    },
    from: (table: string) => {
      calls.push(`from:${table}`);
      const q: any = {
        select: () => q, eq: () => q,
        maybeSingle: async () => {
          if (spec.profileThrows) throw new Error("db down");
          return { data: spec.profile === undefined ? { id: "u1", is_active: true } : spec.profile, error: spec.profileError ?? null };
        },
      };
      return q;
    },
    rpc: async (fn: string) => {
      calls.push(`rpc:${fn}`);
      if (spec.rpcThrows) throw new Error("rpc down");
      return { data: spec.rpc === undefined ? true : spec.rpc, error: spec.rpcError ?? null };
    },
  };
}
const run = (header: string | null, spec: Spec = {}, calls: string[] = []) =>
  authorizeReceiptCaller({ authHeader: header, userClientFor: () => client(spec, calls) });
const GOOD = `Bearer ${USER("u1")}`;

describe("authorizeReceiptCaller: the token", () => {
  it("no header, the anon key, publishable / secret keys and junk are refused before any client is built", async () => {
    let built = 0;
    for (const h of [null, undefined, "", "Basic abc", `Bearer ${ANON}`, "Bearer sb_publishable_abc123", "Bearer sb_secret_abc", "Bearer not-a-jwt", "Bearer"]) {
      const r = await authorizeReceiptCaller({ authHeader: h as any, userClientFor: () => { built++; return client({}); } });
      expect(r, String(h)).toEqual({ ok: false });
    }
    expect(built).toBe(0);
  });
  it("a client that cannot be built (anon key env var missing) is a refusal", async () => {
    expect(await authorizeReceiptCaller({ authHeader: GOOD, userClientFor: () => { throw new Error("no anon key"); } })).toEqual({ ok: false });
  });
  it("a forged or expired user JWT (the auth server says no) is refused, however the auth server fails", async () => {
    expect(await run(GOOD, { user: null })).toEqual({ ok: false });
    expect(await run(GOOD, { user: { id: "u1" }, getUserError: { message: "expired" } })).toEqual({ ok: false });
    expect(await run(GOOD, { getUserThrows: true })).toEqual({ ok: false });
  });
});

describe("authorizeReceiptCaller: the login", () => {
  it("a login with no user_profile row is refused, and the money check is never reached", async () => {
    const calls: string[] = [];
    expect(await run(GOOD, { profile: null }, calls)).toEqual({ ok: false });
    expect(calls).not.toContain(`rpc:${RECEIPT_ACCESS_RPC}`);
  });
  it("an inactive login is refused (false, null, or a non-boolean) even if the money check would say yes", async () => {
    for (const v of [false, null, undefined, "true", 1]) {
      const calls: string[] = [];
      expect(await run(GOOD, { profile: { id: "u1", is_active: v }, rpc: true }, calls), String(v)).toEqual({ ok: false });
      expect(calls).not.toContain(`rpc:${RECEIPT_ACCESS_RPC}`);
    }
  });
  it("a profile lookup that errors or throws is refused", async () => {
    expect(await run(GOOD, { profileError: { message: "boom" } })).toEqual({ ok: false });
    expect(await run(GOOD, { profileThrows: true })).toEqual({ ok: false });
  });
});

describe("authorizeReceiptCaller: the money-table predicate", () => {
  it("only an exact true passes: false (placement agent), null, an error, a throw, a string and a number are all refused", async () => {
    for (const v of [false, null, "true", 1, "t", {}]) expect(await run(GOOD, { rpc: v }), String(v)).toEqual({ ok: false });
    expect(await run(GOOD, { rpcError: { message: "permission denied" }, rpc: true })).toEqual({ ok: false });
    expect(await run(GOOD, { rpcThrows: true })).toEqual({ ok: false });
  });
  it("a finance seat passes, and the checks run in order: token lookup, profile, then the predicate - on the caller's client", async () => {
    const calls: string[] = [];
    expect(await run(GOOD, { rpc: true }, calls)).toEqual({ ok: true, userId: "u1" });
    expect(calls).toEqual(["getUser", "from:user_profile", `rpc:${RECEIPT_ACCESS_RPC}`]);
  });
  it("asks the database for the agreed predicate and nothing else", () => {
    expect(RECEIPT_ACCESS_RPC).toBe("can_use_billing_money_tables");
  });
});

describe("refusal bodies", () => {
  it("are exactly the owner-specified shape (HTTP 200 + ok flag is applied by the handler)", () => {
    expect(NOT_ALLOWED_BODY).toEqual({ ok: false, error: "not allowed" });
    expect(EMAIL_NOT_ENABLED_BODY).toEqual({ ok: false, error: "email delivery is not enabled" });
  });
});

describe("emailDeliveryDecision (owner decision 2026-11-29)", () => {
  it("live sending IS approved (owner decision 2026-12-14, TKT-01080)", () => {
    expect(LIVE_EMAIL_APPROVED_IN_WRITING).toBe(true);
  });
  it("with the approval, the live reading (sandbox off) is allowed", () => {
    expect(emailDeliveryDecision("off")).toEqual({ allowed: true, sandbox: false });
  });
  it("sandbox ON (any value but 'off', or no row at all) is allowed and flagged as sandbox", () => {
    for (const v of ["on", "ON", "", "true", null, undefined]) expect(emailDeliveryDecision(v), String(v)).toEqual({ allowed: true, sandbox: true });
  });
  it("sandbox OFF is refused unless approved in writing", () => {
    expect(emailDeliveryDecision("off", false)).toEqual({ allowed: false, sandbox: false });
    expect(emailDeliveryDecision("off", true)).toEqual({ allowed: true, sandbox: false });
  });
});

describe("render-payment-receipt/index.ts wiring (source order)", () => {
  const src = readFileSync(resolve(process.cwd(), "supabase/functions/render-payment-receipt/index.ts"), "utf8");
  const at = (s: string) => src.indexOf(s);
  it("the caller check comes before the body is read and before the service-role client exists", () => {
    expect(at("authorizeReceiptCaller({")).toBeGreaterThan(-1);
    expect(at("authorizeReceiptCaller({")).toBeLessThan(at("req.json()"));
    expect(at("authorizeReceiptCaller({")).toBeLessThan(at("SUPABASE_SERVICE_ROLE_KEY"));
  });
  it("the service-role key is read exactly once, and the email preflight reads config before any payment", () => {
    expect(src.match(/SUPABASE_SERVICE_ROLE_KEY/g)?.length).toBe(1);
    expect(at("emailDeliveryDecision(cfg?.value)")).toBeLessThan(at('.from("accounting_payment")'));
  });
  it("the answer convention is unchanged: one json() helper, always HTTP 200", () => {
    expect(src).toMatch(/new Response\(JSON\.stringify\(b\), \{ status: 200,/);
    expect(src).not.toMatch(/status:\s*(401|403)/);
  });
  it("the shared access module imports nothing from the network", () => {
    const mod = readFileSync(resolve(process.cwd(), "supabase/functions/_shared/receiptAccess.ts"), "utf8");
    expect(mod).not.toMatch(/from "https?:/);
  });
});
