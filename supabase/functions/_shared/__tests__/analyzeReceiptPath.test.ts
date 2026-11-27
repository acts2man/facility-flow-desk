// analyze-receipt may read ONE kind of stored file: a single file directly inside the caller's OWN
// receipt_pending folder (receipts/<row id>/<file>) in the private billing-documents bucket. Before
// this, any open submission token could name any object in that bucket. Pure rule first, then the
// real index.ts handler against a fake Supabase, proving no storage read happens for a refused path.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { ownReceiptObjectPath, normalizeObjectPath } from "../receiptPath.ts";

const ID = "3f2b8c1e-9a4d-4e6b-8c2a-1d5e7f9a0b3c";
const OTHER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("ownReceiptObjectPath", () => {
  it("accepts the exact shape the upload writes", () => {
    const k = `receipts/${ID}/1764200000000-0.jpg`;
    expect(ownReceiptObjectPath(k, ID)).toBe(k);
  });
  it("accepts the same file given as a public URL or with a bucket prefix", () => {
    const k = `receipts/${ID}/1764200000000-1.pdf`;
    expect(ownReceiptObjectPath(`https://x.supabase.co/storage/v1/object/public/billing-documents/${k}`, ID)).toBe(k);
    expect(ownReceiptObjectPath(`https://x.supabase.co/storage/v1/object/public/billing-documents/${k}?t=1`, ID)).toBe(k);
    expect(ownReceiptObjectPath(`billing-documents/${k}`, ID)).toBe(k);
    expect(ownReceiptObjectPath(`/${k}`, ID)).toBe(k);
  });
  it("refuses another row's folder", () => {
    expect(ownReceiptObjectPath(`receipts/${OTHER}/1-0.jpg`, ID)).toBeNull();
  });
  it("refuses other folders of the same bucket", () => {
    for (const p of [
      "statements/2026/resident-1.pdf", "receipts/1-0.jpg", "receipts//1-0.jpg", "invoices/inv-1.pdf",
      "pni/anything.png", "", "   ", "receipts", `receipts/${ID}`, `receipts/${ID}/`,
    ]) expect(ownReceiptObjectPath(p, ID), p).toBeNull();
  });
  it("refuses traversal, nesting, encoded slashes and backslashes", () => {
    for (const p of [
      `receipts/${ID}/../${OTHER}/1-0.jpg`, `receipts/${ID}/..`, `receipts/${ID}/sub/1-0.jpg`,
      `receipts/${ID}/..%2f${OTHER}%2f1-0.jpg`, `receipts/${ID}/a%2fb.jpg`, `receipts/${ID}\\1-0.jpg`,
      `receipts/${ID}/1-0.jpg/../../x`, `receipts/${ID}/a b.jpg`, `receipts/${ID}/a\u0000.jpg`,
    ]) expect(ownReceiptObjectPath(p, ID), p).toBeNull();
  });
  it("fails closed when the row id is missing or not a uuid", () => {
    for (const id of [null, undefined, "", "receipts", 42, "../x", "3f2b8c1e"]) {
      expect(ownReceiptObjectPath(`receipts/${String(id)}/1-0.jpg`, id), String(id)).toBeNull();
    }
  });
  it("normalizeObjectPath still strips URL, bucket prefix, query and leading slash", () => {
    expect(normalizeObjectPath("https://h/storage/v1/object/public/billing-documents/receipts/a/b.png?x=1#y")).toBe("receipts/a/b.png");
  });
});

// ── The real handler ────────────────────────────────────────────────────────────

const log = { downloads: [] as string[], anthropic: 0, reads: [] as string[] };
const ROWS: Record<string, any> = {
  "tok-open": { id: ID, submission_token: "tok-open", status: "pending", amount: 25, vendor_name: "Store", transaction_date: "2026-11-20" },
  "tok-closed": { id: OTHER, submission_token: "tok-closed", status: "approved", amount: 5, vendor_name: "X", transaction_date: "2026-11-01" },
};

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => ({
    from: (table: string) => {
      const f: Record<string, unknown> = {};
      const q: any = {
        select() { return q; },
        eq(k: string, v: unknown) { f[k] = v; return q; },
        maybeSingle: async () => { log.reads.push(table); return { data: table === "receipt_pending" ? (ROWS[f.submission_token as string] ?? null) : null, error: null }; },
        then(res: any, rej: any) {
          log.reads.push(table);
          const data = table === "expense_category" ? [{ code: "100", name: "Food", description: "", active: true }]
            : table === "facility" ? [{ id: "f1", name: "Home", address: "1 A St", city: "Sac", is_active: true }] : [];
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    },
    storage: { from: () => ({ download: async (p: string) => { log.downloads.push(p); return { data: new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), error: null }; } }) },
  }),
}));

let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", ANTHROPIC_API_KEY: "k" };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).fetch = async () => { log.anthropic++; return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ merchant: "Store", receipt_total: 25, suggested_lines: [{ gl_code: "100", amount: 25, rationale: "food" }], confidence: "high" }) }] }), { status: 200 }); };
  await import("../../analyze-receipt/index.ts");
});
beforeEach(() => { log.downloads.length = 0; log.anthropic = 0; log.reads.length = 0; });

const call = (body: unknown) => handler(new Request("https://x/functions/v1/analyze-receipt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

describe("analyze-receipt handler: receipt_path", () => {
  it("another row's file, another folder or a traversal → 403, no storage read, no model call", async () => {
    for (const receipt_path of [`receipts/${OTHER}/1-0.jpg`, "statements/2026/resident-1.pdf", `receipts/${ID}/../${OTHER}/1-0.jpg`, `receipts/${ID}/sub/x.jpg`]) {
      const res = await call({ submission_token: "tok-open", receipt_path });
      expect(res.status, receipt_path).toBe(403);
      expect(await res.json()).toEqual({ ok: false, reason: "invalid_receipt_path" });
    }
    expect(log.downloads).toEqual([]);
    expect(log.anthropic).toBe(0);
  });
  it("its own file is read from the bucket under the canonical key and analyzed", async () => {
    const k = `receipts/${ID}/1764200000000-0.jpg`;
    const res = await call({ submission_token: "tok-open", receipt_path: `https://x.supabase.co/storage/v1/object/public/billing-documents/${k}` });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(log.downloads).toEqual([k]);
    expect(log.anthropic).toBe(1);
  });
  it("an unknown or closed token is still 401 before any path is looked at", async () => {
    for (const t of ["nope", "tok-closed"]) {
      const res = await call({ submission_token: t, receipt_path: `receipts/${ID}/1-0.jpg` });
      expect(res.status).toBe(401);
    }
    expect(log.downloads).toEqual([]);
  });
  it("the page's own call (base64 bytes, no path) is unchanged", async () => {
    const res = await call({ submission_token: "tok-open", receipt_base64: "AQID", media_type: "image/jpeg" });
    expect(res.status).toBe(200);
    expect(log.downloads).toEqual([]);
    expect(log.anthropic).toBe(1);
  });
});
