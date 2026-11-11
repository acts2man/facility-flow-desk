// Round 5, Item 3(c)/(d): the resendInvoice front-end port.
//   - Send Now (sendNow) NEVER passes confirm_resend.
//   - A deliberate Resend (confirmResend) DOES pass confirm_resend.
//   - A 409 { code:"already_sent" } is surfaced as a structured, non-throwing
//     result the callers show as a plain "already emailed" message.
//   - An OLD function with no guard (plain success, no 409) still works.
import { describe, it, expect, vi, beforeEach } from "vitest";

// Capture every send-invoices invocation body.
const invokeSpy = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { functions: { invoke: (...a) => invokeSpy(...a) } },
}));
// app-params.js reads window.location at module load; stub it (node env).
vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, fromUrl: "", functionsVersion: "", appBaseUrl: "" },
  getAppParams: () => ({ appId: "test" }),
}));

import { base44 } from "@/api/base44Client";

const bodyOf = (call) => call[1].body;

beforeEach(() => { invokeSpy.mockReset(); });

describe("resendInvoice confirm_resend wiring", () => {
  it("Send Now (sendNow) never sends confirm_resend", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", sendNow: true });
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    const body = bodyOf(invokeSpy.mock.calls[0]);
    expect(body.force_real).toBe(true);
    expect("confirm_resend" in body).toBe(false);
  });

  it("a deliberate resend (confirmResend) sends confirm_resend:true", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_2" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", resend: true, confirmResend: true });
    const body = bodyOf(invokeSpy.mock.calls[0]);
    expect(body.confirm_resend).toBe(true);
    expect(body.require_prior_send).toBe(true);
  });

  it("a plain resend (no confirmResend) does NOT send confirm_resend", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", resend: true });
    const body = bodyOf(invokeSpy.mock.calls[0]);
    expect("confirm_resend" in body).toBe(false);
  });

  it("a 409 already_sent is surfaced as a structured result, not thrown", async () => {
    invokeSpy.mockResolvedValue({
      data: null,
      error: { context: { json: async () => ({ ok: false, code: "already_sent", sent_at: "2026-11-02T10:00:00.000Z" }) } },
    });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", resend: true });
    expect(res.data.success).toBe(false);
    expect(res.data.code).toBe("already_sent");
    expect(res.data.sent_at).toBe("2026-11-02T10:00:00.000Z");
    expect(String(res.data.error)).toMatch(/already emailed/i);
  });

  it("a 409 possibly_sent is surfaced with the server's message and code", async () => {
    invokeSpy.mockResolvedValue({
      data: null,
      error: { context: { json: async () => ({ ok: false, code: "possibly_sent", sent_at: "2026-11-10T00:00:00.000Z", error: "A previous send may have gone out. Check Resend, then confirm to send again" }) } },
    });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", sendNow: true });
    expect(res.data.success).toBe(false);
    expect(res.data.code).toBe("possibly_sent");
    expect(res.data.alreadySent).toBe(false);
    expect(String(res.data.error)).toMatch(/previous send may have gone out/i);
  });

  it("tolerates an OLD function with no guard (plain success, no 409)", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_old" }] }, error: null });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", sendNow: true });
    expect(res.data.success).toBe(true);
  });
});
