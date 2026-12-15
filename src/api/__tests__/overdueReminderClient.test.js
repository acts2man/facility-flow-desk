// Browser side of send-invoices' overdue-reminder mode.
//   - resendInvoice({ overdueReminder:true }) sends EXACTLY
//       { invoice_id, reminder:true, overdue_reminder:true, require_prior_send:true }
//     and never confirm_resend or force_real, whatever else the caller passes.
//   - A per-invoice refusal comes back as { success:false, refused:true, code, error }
//     with plain text; the dialogs show that text in "These did not send".
//   - The client's message list and the server's refusal-code list cannot drift.
//   - Both collections reminder dialogs use it; the other send buttons do not.
//   - The dialogs keep the "Invoice reminder resent" effort-note prefix that
//     collectionsReview.js recognises.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const invokeSpy = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { functions: { invoke: (...a) => invokeSpy(...a) } },
}));
vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, fromUrl: "", functionsVersion: "", appBaseUrl: "" },
  getAppParams: () => ({ appId: "test" }),
}));

import { base44 } from "@/api/base44Client";
import { overdueReminderBody, overdueRefusalMessage, OVERDUE_REFUSAL_MESSAGES, OVERDUE_WARNING_MESSAGES, overdueWarningMessages } from "@/lib/overdueReminder";
import { OVERDUE_REFUSAL_CODES } from "../../../supabase/functions/_shared/overdueReminder.ts";
import { isResendEffort } from "@/lib/collectionsReview";

const bodyOf = (call) => call[1].body;
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
// Source with comments removed, so a pin checks what the code does, not what its doc comment says.
const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

beforeEach(() => { invokeSpy.mockReset(); });

const EXACT = { invoice_id: "i1", reminder: true, overdue_reminder: true, require_prior_send: true };

describe("resendInvoice overdueReminder wiring", () => {
  it("sends exactly the overdue-reminder body", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, sandbox: true, results: [{ status: "sent", resend_id: "re_1" }] }, error: null });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy.mock.calls[0][0]).toBe("send-invoices");
    expect(bodyOf(invokeSpy.mock.calls[0])).toEqual(EXACT);
    expect(res.data).toEqual({ success: true, resend_id: "re_1", sandbox: true });
    expect(overdueReminderBody("i1")).toEqual(EXACT);
  });

  it("never sends confirm_resend or force_real, even when the caller passes confirmResend / sendNow / resend", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true, confirmResend: true, sendNow: true, resend: true });
    const body = bodyOf(invokeSpy.mock.calls[0]);
    expect(body).toEqual(EXACT);
    expect("confirm_resend" in body).toBe(false);
    expect("force_real" in body).toBe(false);
  });

  it("sends no day count of any kind (the server works it out)", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true, days_overdue: 40, days_until_due: -40 });
    const body = bodyOf(invokeSpy.mock.calls[0]);
    expect(Object.keys(body).sort()).toEqual(["invoice_id", "overdue_reminder", "reminder", "require_prior_send"]);
  });

  it("a refusal comes back as plain text for its code, not a scary error", async () => {
    invokeSpy.mockResolvedValue({
      data: { ok: true, sent: 0, failed: 1, results: [{ number: "X", status: "refused", code: "already_sent_today", error: "server words" }] },
      error: null,
    });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });
    expect(res.data).toEqual({ success: false, refused: true, code: "already_sent_today", error: OVERDUE_REFUSAL_MESSAGES.already_sent_today });
    expect(res.data.error).toMatch(/already went out today/);
  });

  it("an unknown refusal code falls back to the server's own reason", async () => {
    invokeSpy.mockResolvedValue({
      data: { ok: true, sent: 0, failed: 1, results: [{ status: "refused", code: "some_new_code", error: "Invoice X is on hold, so no reminder was sent." }] },
      error: null,
    });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });
    expect(res.data.success).toBe(false);
    expect(res.data.error).toBe("Invoice X is on hold, so no reminder was sent.");
    expect(overdueRefusalMessage("nope", null)).toBe("The reminder was not sent.");
  });

  it("the never-emailed 422 still surfaces the server's message", async () => {
    invokeSpy.mockResolvedValue({
      data: null,
      error: { context: { json: async () => ({ ok: false, error: "Invoice X has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time, or upload it to the payer's portal." }) } },
    });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });
    expect(res.data.success).toBe(false);
    expect(res.data.error).toMatch(/has never been sent/);
  });

  it("a send that did not happen and is not a refusal still reads as a failure with its reason", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 0, failed: 1, results: [{ status: "bad_address", error: "recipient is not a plain email address" }] }, error: null });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });
    expect(res.data).toEqual({ success: false, error: "recipient is not a plain email address" });
  });

  it("the existing modes are untouched: Send Now still force_real, a plain resend still require_prior_send, neither is a reminder", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent" }] }, error: null });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", sendNow: true });
    await base44.functions.invoke("resendInvoice", { invoice_id: "i1", resend: true });
    expect(bodyOf(invokeSpy.mock.calls[0])).toEqual({ invoice_id: "i1", force_real: true });
    expect(bodyOf(invokeSpy.mock.calls[1])).toEqual({ invoice_id: "i1", require_prior_send: true });
  });
});

describe("follow-ups: not_emailed refusal, restore_error and unlogged reach the dialogs", () => {
  const invokeOverdue = () => base44.functions.invoke("resendInvoice", { invoice_id: "i1", overdueReminder: true });

  it("a not_emailed refusal comes back as Troy's approved sentence", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 0, failed: 1, results: [{ status: "refused", code: "not_emailed", error: "server words" }] }, error: null });
    const res = await invokeOverdue();
    expect(res.data).toEqual({
      success: false, refused: true, code: "not_emailed",
      error: "This invoice was delivered by portal or by hand, not by email, so it can't get an email reminder here. Follow up through the portal or by phone.",
    });
  });

  it("a send whose restore failed is still success but carries a restore_failed warning", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1", restore_error: "restore boom" }] }, error: null });
    const res = await invokeOverdue();
    expect(res.data).toEqual({ success: true, resend_id: "re_1", sandbox: false, warnings: ["restore_failed"] });
    expect(overdueWarningMessages(res.data.warnings)).toEqual(["Email sent, but the invoice record could not be reset. Tell Troy."]);
  });

  it("a send that was not logged carries a not_recorded warning; both together carry both", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1", unlogged: true }] }, error: null });
    expect((await invokeOverdue()).data.warnings).toEqual(["not_recorded"]);
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1", unlogged: true, restore_error: "x" }] }, error: null });
    expect((await invokeOverdue()).data.warnings).toEqual(["restore_failed", "not_recorded"]);
  });

  it("a clean send has no warnings key at all", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1" }] }, error: null });
    expect((await invokeOverdue()).data).toEqual({ success: true, resend_id: "re_1", sandbox: false });
  });

  it("a failure whose restore also failed says so", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 0, failed: 1, results: [{ status: "failed", error: "Resend down", restore_error: "restore boom" }] }, error: null });
    const res = await invokeOverdue();
    expect(res.data.success).toBe(false);
    expect(res.data.error).toBe("Resend down The invoice record could not be reset either. Tell Troy.");
  });

  it("a non-overdue send never gets warnings", async () => {
    invokeSpy.mockResolvedValue({ data: { ok: true, sent: 1, results: [{ status: "sent", resend_id: "re_1", restore_error: "x", unlogged: true }] }, error: null });
    const res = await base44.functions.invoke("resendInvoice", { invoice_id: "i1", resend: true });
    expect(res.data.warnings).toBeUndefined();
  });

  it("warning messages are plain sentences", () => {
    for (const m of Object.values(OVERDUE_WARNING_MESSAGES)) {
      expect(m).toMatch(/^[A-Z].*\.$/);
      expect(m).not.toMatch(/undefined|null|NaN|\{|\}|_/);
    }
  });

  it.each(["../../components/collections/SendReminderDialog.jsx", "../../components/collections/SendGroupReminderDialog.jsx"])(
    "%s shows the warnings and the refusal reason", (rel) => {
      const src = read(rel);
      expect(src).toMatch(/overdueWarningMessages\(res\.data\.warnings\)/);
      expect(src).toMatch(/Sent, but needs your attention:/);
      expect(src).toMatch(/\{w\.number\} — \{w\.message\}/);
      expect(src).toMatch(/These did not send:/);
    });
});

describe("refusal codes: server and browser agree", () => {
  it("every code the server can return has a plain message here, and nothing else does", () => {
    expect(Object.keys(OVERDUE_REFUSAL_MESSAGES).sort()).toEqual([...OVERDUE_REFUSAL_CODES].sort());
  });
  it("messages are plain sentences with no placeholders or codes", () => {
    for (const m of Object.values(OVERDUE_REFUSAL_MESSAGES)) {
      expect(m).toMatch(/^[A-Z].*\.$/);
      expect(m).not.toMatch(/undefined|null|NaN|\{|\}|_/);
    }
  });
});

describe("who uses overdueReminder", () => {
  const dialogs = ["../../components/collections/SendReminderDialog.jsx", "../../components/collections/SendGroupReminderDialog.jsx"];

  it.each(dialogs)("%s sends an overdue reminder and not a resend", (rel) => {
    const src = code(rel);
    expect(src).toMatch(/invoke\("resendInvoice", \{\s*invoice_id: inv\.invoice_id,\s*overdueReminder: true,\s*\}\)/);
    expect(src).not.toMatch(/\bresend: true\b/);
    expect(src).not.toMatch(/confirmResend|sendNow|force_real/);
    expect(read(rel)).not.toMatch(/Resends the invoice itself/);
  });

  it.each(dialogs)("%s keeps the effort-note prefix collectionsReview.js recognises, and logs only after a successful send", (rel) => {
    const src = read(rel);
    expect(src).toMatch(/notes:\s*`Invoice reminder resent/);
    expect(isResendEffort({ outcome: "other", notes: "Invoice reminder resent: LLC0003-INV-2026-0132." })).toBe(true);
    // Effort is logged for `sent` invoices only (SendReminderDialog: `if (sent.length > 0)`, group: per sentByCase).
    expect(src).toMatch(/if \(sent\.length > 0\)|for \(const inv of sent\)/);
  });

  it.each(dialogs)("%s shows each failed invoice's reason", (rel) => {
    const src = read(rel);
    expect(src).toMatch(/These did not send:/);
    expect(src).toMatch(/\{f\.number\} — \{f\.reason\}/);
    expect(src).toMatch(/reason: String\(res\?\.data\?\.error \|\| "send failed"\)/);
  });

  it("Send Now, the queued flush, the invoice screens' Resend and the report table do not use it", () => {
    for (const rel of [
      "../../components/invoice/InvoiceDeliveryActions.jsx",
      "../../components/invoice/QueuedInvoiceFlush.jsx",
      "../../components/billing/InvoiceFormDialog.jsx",
      "../../components/transactions/ReportResultsTable.jsx",
    ]) {
      expect(read(rel), rel).not.toMatch(/overdueReminder/);
    }
  });
});
