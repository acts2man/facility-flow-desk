import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { WRAP_PACKET_SEND_ROLES } from "@/lib/wrapPacketSendAccess";

const read = (p) => fs.readFileSync(p, "utf8");
const mig = read("supabase/migrations/20261229044500_esign_request.sql");

describe("send for signature wiring", () => {
  it("declares both functions: send needs a login, the webhook is signature-protected", () => {
    const cfg = read("supabase/config.toml");
    expect(cfg).toMatch(/\[functions\.pandadoc-send\]\s*\nverify_jwt = true/);
    expect(cfg).toMatch(/\[functions\.pandadoc-webhook\]\s*\nverify_jwt = false/);
    expect(read(".github/public-edge-functions.txt")).toMatch(/^pandadoc-webhook:/m);
  });
  it("the webhook refuses a bad signature before reading anything", () => {
    const src = read("supabase/functions/pandadoc-webhook/index.ts");
    expect(src.indexOf("verifyWebhookSignature")).toBeLessThan(src.indexOf("JSON.parse"));
    expect(src).toMatch(/403/);
  });
  it("the send function checks the caller before reading the body", () => {
    const src = read("supabase/functions/pandadoc-send/index.ts");
    expect(src.indexOf("authorizeWrapPacketCaller")).toBeLessThan(src.indexOf("req.json()"));
  });
  it("no secret or key appears in the sources", () => {
    for (const f of ["supabase/functions/pandadoc-send/index.ts", "supabase/functions/pandadoc-webhook/index.ts", "src/lib/esignApi.js"]) {
      expect(read(f)).not.toMatch(/API-Key [A-Za-z0-9]{20,}/);
    }
  });
  it("client route exists", () => {
    expect(read("src/api/base44Client.js")).toMatch(/pandadocSend:\s*\{\s*edge:\s*"pandadoc-send"/);
  });
  it("SQL role list matches the client send roles", () => {
    for (const r of WRAP_PACKET_SEND_ROLES) expect(mig).toContain(`'${r}'`);
  });
  it("the table is locked: RLS on, no client grant, definer functions revoked from anon", () => {
    expect(mig).toMatch(/enable row level security/i);
    expect(mig).toMatch(/revoke all on table public\.esign_request from public, anon, authenticated/i);
    expect(mig).toMatch(/revoke all on function public\.can_use_esign\(\) from public, anon/i);
    expect(mig).toMatch(/revoke all on function public\.esign_request_list\(uuid, uuid\) from public, anon/i);
    expect(mig).toMatch(/search_path = public, pg_temp/);
  });
  it("signed copies can be fetched without a webhook (sync action in the send function)", () => {
    const src = read("supabase/functions/pandadoc-send/index.ts");
    expect(src).toMatch(/action === "sync"/);
    expect(src).toMatch(/download-protected/);
    expect(read("src/lib/esignApi.js")).toMatch(/action: "sync"/);
  });
});

describe("send as picker wiring", () => {
  it("the dialog sends the chosen sender and the function reads it", async () => {
    const fs = await import("node:fs");
    const dlg = fs.readFileSync("src/components/documents/SendForSignatureDialog.jsx", "utf8");
    const fn = fs.readFileSync("supabase/functions/pandadoc-send/index.ts", "utf8");
    expect(dlg).toContain("recipients, resend, sender");
    expect(fn).toContain("payload?.sender");
    expect(fn).toContain("suggested_sender");
  });
});
