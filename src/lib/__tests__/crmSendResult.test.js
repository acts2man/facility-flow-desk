import { describe, it, expect, vi } from "vitest";
import { crmSendFailureReason, assertCrmSendOk } from "@/lib/crmSendResult";

// crm-send-messages always answers HTTP 200; a failure is reported INSIDE the
// body as { error, detail }, and base44.functions.invoke wraps that body as
// { data: <body> }. These are the exact shapes the live edge function (v67)
// returns — confirmed against supabase/functions source and src/api/base44Client.js.

describe("crmSendFailureReason — the edge function's real response shapes", () => {
  it("confirmed send (ok + resend_id) is a success", () => {
    const ok = { data: { ok: true, resend_id: "01a193d8-1392-76c0-a3b8-de44c4084dde", sandbox: false, attachments: 6 } };
    expect(crmSendFailureReason(ok)).toBeNull();
  });

  it("resend_failed with a detail object is a failure, and the reason names it", () => {
    const res = { data: { error: "resend_failed", detail: { statusCode: 422, name: "validation_error", message: "Attachment could not be fetched" } } };
    const reason = crmSendFailureReason(res);
    expect(reason).toBeTruthy();
    expect(reason).toMatch(/resend_failed/);
    expect(reason).toMatch(/Attachment could not be fetched/);
  });

  it("exception branch is a failure", () => {
    expect(crmSendFailureReason({ data: { error: "exception", detail: "TypeError: failed to fetch" } })).toMatch(/exception/);
  });

  it("sms_not_enabled is a failure (no longer silently swallowed)", () => {
    expect(crmSendFailureReason({ data: { error: "sms_not_enabled" } })).toMatch(/sms_not_enabled/);
  });

  it("ok:true but NO provider id is a failure (a send is only proven by a message id)", () => {
    expect(crmSendFailureReason({ data: { ok: true } })).toMatch(/no message id/);
  });

  it("a bare body (no { data } wrapper) is still read correctly", () => {
    expect(crmSendFailureReason({ ok: true, resend_id: "abc" })).toBeNull();
    expect(crmSendFailureReason({ error: "resend_failed" })).toMatch(/resend_failed/);
  });

  it("empty / null / non-object responses are failures, never silent successes", () => {
    expect(crmSendFailureReason(null)).toBeTruthy();
    expect(crmSendFailureReason(undefined)).toBeTruthy();
    expect(crmSendFailureReason({ data: null })).toBeTruthy();
    expect(crmSendFailureReason("200")).toBeTruthy();
  });

  it("assertCrmSendOk throws the reason on failure and is a no-op on success", () => {
    expect(() => assertCrmSendOk({ data: { error: "resend_failed" } })).toThrow(/resend_failed/);
    expect(() => assertCrmSendOk({ data: { ok: true, resend_id: "abc" } })).not.toThrow();
  });
});

// ── Lifecycle: draft kept on failure, deleted on success ─────────────────────
// ComposeEmailModal and ThreadComposer both run the same mutation flow:
//
//   mutationFn: invoke crmSendMessage → assertCrmSendOk(result)   (throws on failure)
//   onSuccess:  toast("Email sent") + clearDraft()                (only if no throw)
//   onError:    toast(failure reason)                             (draft untouched)
//
// clearDraft lives ONLY in onSuccess, so a throw in mutationFn can never delete
// the draft. This exercises that exact wiring through the real shared helper
// (the single decision point both components now call) with spies standing in
// for clearDraft / toast / onClose.
async function runSendFlow(invokeResult, { clearDraft, toast, onClose }) {
  try {
    assertCrmSendOk(invokeResult); // the line both components added
    // onSuccess
    toast({ title: "Email sent" });
    await clearDraft();
    onClose();
  } catch (err) {
    // onError
    toast({ title: "Failed to send", description: err.message, variant: "destructive" });
  }
}

describe("send lifecycle — draft retention and user feedback", () => {
  it("a failed send keeps the draft, shows the error, and does not close the window", async () => {
    const clearDraft = vi.fn(async () => {});
    const toast = vi.fn();
    const onClose = vi.fn();

    await runSendFlow({ data: { error: "resend_failed", detail: { message: "domain not verified" } } }, { clearDraft, toast, onClose });

    expect(clearDraft).not.toHaveBeenCalled(); // draft kept
    expect(onClose).not.toHaveBeenCalled();    // window stays open
    expect(toast).toHaveBeenCalledTimes(1);
    const shown = toast.mock.calls[0][0];
    expect(shown.title).toBe("Failed to send");
    expect(shown.variant).toBe("destructive");
    expect(shown.description).toMatch(/resend_failed|domain not verified/);
    expect(shown.description).not.toMatch(/Email sent/);
  });

  it("a successful send deletes the draft and shows 'Email sent'", async () => {
    const clearDraft = vi.fn(async () => {});
    const toast = vi.fn();
    const onClose = vi.fn();

    await runSendFlow({ data: { ok: true, resend_id: "01a193d8-1392-76c0-a3b8-de44c4084dde" } }, { clearDraft, toast, onClose });

    expect(clearDraft).toHaveBeenCalledTimes(1); // draft deleted
    expect(onClose).toHaveBeenCalledTimes(1);    // window closes as before
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].title).toBe("Email sent");
  });
});
