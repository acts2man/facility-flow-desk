import { describe, it, expect } from "vitest";
import { ANALYSIS_LIMITS, authorizeAnalysisCaller, boundReceiptPath, interpretClaim } from "../receiptAnalysisAccess";

const ID = "5b1f0c2e-1111-4222-8333-444455556666";
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256" })}.${b64(payload)}.sig`;
const USER = jwt({ role: "authenticated", sub: "u1" });
const ANON = jwt({ role: "anon" });

describe("boundReceiptPath: only this request's own uploads", () => {
  it("accepts the exact path the page uploads to", () => {
    expect(boundReceiptPath(`receipts/${ID}/1765555555555-0.jpg`, ID)).toBe(`receipts/${ID}/1765555555555-0.jpg`);
  });
  it("accepts a percent-encoded name (it came from a public URL) and an upper-case id", () => {
    expect(boundReceiptPath(`receipts/${ID.toUpperCase()}/1765-0%20copy.png`, ID)).toBe(`receipts/${ID.toUpperCase()}/1765-0 copy.png`);
  });
  it("refuses another request's folder", () => {
    expect(boundReceiptPath("receipts/5b1f0c2e-9999-4222-8333-444455556666/1-0.jpg", ID)).toBeNull();
  });
  it("refuses any other folder or bucket content (invoices, statements, resident documents)", () => {
    for (const p of [`invoices/${ID}/1.pdf`, "invoices/INV-1.pdf", "statements/a.pdf", `${ID}/1.jpg`, `Receipts/${ID}/1.jpg`, "a.jpg", ""]) {
      expect(boundReceiptPath(p, ID), p).toBeNull();
    }
  });
  it("refuses traversal, double slashes, backslashes, control characters and encoded traversal", () => {
    for (const p of [
      `receipts/${ID}/../other/1.jpg`, `receipts/${ID}/..%2Fother%2F1.jpg`, `receipts/${ID}//1.jpg`, `receipts/${ID}\\1.jpg`,
      `receipts/${ID}/a\u0000.jpg`, `receipts/${ID}/%2e%2e/x.jpg`, `receipts/${ID}/..`, `receipts/${ID}/.hidden`, `receipts/${ID}/`,
    ]) expect(boundReceiptPath(p, ID), p).toBeNull();
  });
  it("refuses deeper nesting, a prefix match, and a malformed percent escape", () => {
    expect(boundReceiptPath(`receipts/${ID}/sub/1.jpg`, ID)).toBeNull();
    expect(boundReceiptPath(`receipts/${ID}x/1.jpg`, ID)).toBeNull();
    expect(boundReceiptPath(`receipts/${ID}/%E0%A4%A.jpg`, ID)).toBeNull();
  });
  it("refuses double-encoded traversal and an encoded query or fragment (one decode only)", () => {
    for (const p of [
      `receipts/${ID}/%252e%252e%252fother.jpg`, `receipts/${ID}/%252e%252e/x.jpg`, `receipts/${ID}/a%2520b.jpg`,
      `receipts/${ID}/1.jpg%3Fsig=1`, `receipts/${ID}/1.jpg%23frag`, `receipts/${ID}/1.jpg?x=1`, `receipts/${ID}/1.jpg#x`,
    ]) expect(boundReceiptPath(p, ID), p).toBeNull();
  });
  it("refuses when the request id is empty", () => {
    expect(boundReceiptPath(`receipts//1.jpg`, "")).toBeNull();
  });
});

describe("authorizeAnalysisCaller", () => {
  const ok = { getUser: async () => ({ id: "u1" }), isActive: async () => true };
  it("accepts a signed-in, active login", async () => {
    expect(await authorizeAnalysisCaller({ authHeader: `Bearer ${USER}`, ...ok })).toEqual({ ok: true, userId: "u1" });
  });
  it("refuses no header, the anon key, an opaque API key, and a malformed token", async () => {
    for (const h of [null, undefined, "", `Bearer ${ANON}`, "Bearer sb_publishable_abc", "Bearer sb_secret_abc", "Bearer nonsense", USER]) {
      expect((await authorizeAnalysisCaller({ authHeader: h as any, ...ok })).ok, String(h)).toBe(false);
    }
  });
  it("refuses a token the auth server rejects, an inactive profile, and any thrown error", async () => {
    expect((await authorizeAnalysisCaller({ authHeader: `Bearer ${USER}`, getUser: async () => null, isActive: async () => true })).ok).toBe(false);
    expect((await authorizeAnalysisCaller({ authHeader: `Bearer ${USER}`, getUser: async () => ({ id: "u1" }), isActive: async () => false })).ok).toBe(false);
    expect((await authorizeAnalysisCaller({ authHeader: `Bearer ${USER}`, getUser: async () => { throw new Error("x"); }, isActive: async () => true })).ok).toBe(false);
    expect((await authorizeAnalysisCaller({ authHeader: `Bearer ${USER}`, getUser: async () => ({ id: "u1" }), isActive: async () => { throw new Error("x"); } })).ok).toBe(false);
  });
});

describe("interpretClaim fails closed", () => {
  it("only an explicit ok:true allows", () => {
    expect(interpretClaim({ data: { ok: true }, error: null })).toEqual({ allowed: true });
    expect(interpretClaim({ data: { ok: false, reason: "user_limit" }, error: null })).toEqual({ allowed: false, reason: "rate_limited" });
    for (const r of [{ data: null, error: null }, { data: undefined, error: null }, { data: true, error: null }, { data: "ok", error: null },
      { data: { ok: "true" }, error: null }, { data: { ok: true }, error: { message: "boom" } }, { data: {}, error: null }]) {
      expect(interpretClaim(r as any), JSON.stringify(r)).toEqual({ allowed: false, reason: "unavailable" });
    }
  });
  it("the limits are positive integers", () => {
    for (const v of Object.values(ANALYSIS_LIMITS)) expect(Number.isInteger(v) && v > 0).toBe(true);
  });
});
