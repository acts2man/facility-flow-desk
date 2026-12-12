// Svix signature, timestamp tolerance, constant-time compare, and LIKE-escaping, with real HMACs (no network).
import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { escapeLike, isPlainEmail, isStaleUnfinishedClaim, STALE_CLAIM_SECONDS, SVIX_TOLERANCE_SECONDS, timingSafeEqualBytes, verifySvixSignature } from "../resendWebhook";

const KEY_BYTES = Buffer.from("unit-test-signing-key-0123456789abcdef");
const SECRET = "whsec_" + KEY_BYTES.toString("base64");
const NOW = 1_800_000_000;
const sign = (id: string, ts: string | number, body: string, key = KEY_BYTES) =>
  "v1," + createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
const args = (over: Record<string, unknown> = {}) => ({
  secret: SECRET, id: "msg_1", timestamp: String(NOW), signatureHeader: sign("msg_1", NOW, "{}"), rawBody: "{}", nowSeconds: NOW, ...over,
}) as Parameters<typeof verifySvixSignature>[0];

describe("verifySvixSignature", () => {
  it("accepts a correctly signed, fresh request", async () => {
    expect(await verifySvixSignature(args())).toEqual({ ok: true });
  });
  it("accepts when ANY of several space-separated v1 entries matches", async () => {
    const hdr = `v1,${Buffer.from("nope").toString("base64")} ${sign("msg_1", NOW, "{}")}`;
    expect((await verifySvixSignature(args({ signatureHeader: hdr }))).ok).toBe(true);
  });
  it("refuses a body, id or timestamp that was changed after signing", async () => {
    expect(await verifySvixSignature(args({ rawBody: '{"x":1}' }))).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifySvixSignature(args({ id: "msg_2" }))).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("refuses a signature made with a different key", async () => {
    const other = sign("msg_1", NOW, "{}", Buffer.from("another-key-another-key-another-key"));
    expect(await verifySvixSignature(args({ signatureHeader: other }))).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("ignores non-v1 versions, garbage, and a header with no comma", async () => {
    const good = sign("msg_1", NOW, "{}").slice(3);
    for (const hdr of [`v2,${good}`, good, "v1", "v1,", "v1,!!!not base64!!!", ""]) {
      expect((await verifySvixSignature(args({ signatureHeader: hdr }))).ok, hdr).toBe(false);
    }
  });
  it("missing headers", async () => {
    for (const k of ["id", "timestamp", "signatureHeader"]) {
      expect(await verifySvixSignature(args({ [k]: null }))).toEqual({ ok: false, reason: "missing_headers" });
    }
  });
  describe("timestamp tolerance (replay of an old capture)", () => {
    const at = (ts: number) => verifySvixSignature(args({ timestamp: String(ts), signatureHeader: sign("msg_1", ts, "{}") }));
    it("accepts exactly at the edge, both directions", async () => {
      expect((await at(NOW - SVIX_TOLERANCE_SECONDS)).ok).toBe(true);
      expect((await at(NOW + SVIX_TOLERANCE_SECONDS)).ok).toBe(true);
    });
    it("refuses one second past the edge, both directions, even with a VALID signature", async () => {
      expect(await at(NOW - SVIX_TOLERANCE_SECONDS - 1)).toEqual({ ok: false, reason: "stale_timestamp" });
      expect(await at(NOW + SVIX_TOLERANCE_SECONDS + 1)).toEqual({ ok: false, reason: "stale_timestamp" });
    });
    it("refuses a non-numeric or oversized timestamp", async () => {
      for (const ts of ["abc", "1.5", "-1", "", "1e9", "9".repeat(20)]) {
        const r = await verifySvixSignature(args({ timestamp: ts, signatureHeader: sign("msg_1", ts, "{}") }));
        expect(r.ok, ts).toBe(false);
      }
    });
  });
  it("a secret that is not base64 is refused, not thrown", async () => {
    expect(await verifySvixSignature(args({ secret: "whsec_%%%" }))).toEqual({ ok: false, reason: "bad_secret" });
    expect(await verifySvixSignature(args({ secret: "whsec_" }))).toEqual({ ok: false, reason: "bad_secret" });
  });
});

describe("timingSafeEqualBytes", () => {
  it("equal, different, and different-length inputs", () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([]), new Uint8Array([0]))).toBe(false);
    expect(timingSafeEqualBytes(new Uint8Array([]), new Uint8Array([]))).toBe(true);
  });
});

describe("escapeLike / isPlainEmail", () => {
  it("escapes the three ILIKE metacharacters", () => {
    expect(escapeLike("a_b%c\\d@x.org")).toBe("a\\_b\\%c\\\\d@x.org");
    expect(escapeLike("plain@x.org")).toBe("plain@x.org");
  });
  it("accepts ordinary addresses", () => {
    for (const e of ["a@b.co", "first.last+tag@sub.example.org", "o'brien@example.com", "a_b@x.org"]) expect(isPlainEmail(e), e).toBe(true);
  });
  it("rejects filter syntax, whitespace, and malformed values", () => {
    for (const e of ["", "a@b", "a b@c.org", "a@b.org,thread_id.not.is.null", "x),(id.not.is.null@b.org", "a@b.org\n", "(a)@b.org", "a@b.org;c@d.org", "x".repeat(260) + "@b.org"]) {
      expect(isPlainEmail(e), e).toBe(false);
    }
  });
});

describe("wildcards and stale claims", () => {
  it("an address holding `*` (an unescapable PostgREST wildcard) is not a plain email", () => {
    for (const a of ["*@gmail.com", "a*@gmail.com", "a@b*.org"]) expect(isPlainEmail(a), a).toBe(false);
    expect(isPlainEmail("a.b+c@example.org")).toBe(true);
  });
  it("only an UNFINISHED claim older than the threshold is stale", () => {
    const now = 1_800_000_000_000, iso = (ms: number) => new Date(ms).toISOString();
    expect(isStaleUnfinishedClaim({ first_seen_at: iso(now - (STALE_CLAIM_SECONDS + 1) * 1000), completed_at: null }, now)).toBe(true);
    expect(isStaleUnfinishedClaim({ first_seen_at: iso(now - 10 * 1000), completed_at: null }, now)).toBe(false);
    expect(isStaleUnfinishedClaim({ first_seen_at: iso(now - 3600 * 1000), completed_at: iso(now) }, now)).toBe(false);
    expect(isStaleUnfinishedClaim(null, now)).toBe(false);
    expect(isStaleUnfinishedClaim({ first_seen_at: "garbage", completed_at: null }, now)).toBe(false);
  });
});
