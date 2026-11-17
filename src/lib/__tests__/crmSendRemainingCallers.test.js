import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { sendCrmMessageChecked } from "@/lib/crmSendResult";

// The three callers that used to ignore a failed crmSendMessage:
//   ThreadView.jsx (sendMutation), CRMInbox.jsx (handleSend), InternalComposeModal.jsx (sendMutation)
// crm-send-messages always answers HTTP 200; failures arrive as { error } in the body.

const OK = { data: { ok: true, resend_id: "01a193d8-1392-76c0-a3b8-de44c4084dde" } };
const FAILED = { data: { error: "resend_failed", detail: { message: "domain not verified" } } };

describe("sendCrmMessageChecked", () => {
  it("calls crmSendMessage with the payload and returns the result on a confirmed send", async () => {
    const invoke = vi.fn(async () => OK);
    const payload = { type: "email", to_email: "a@b.com" };
    await expect(sendCrmMessageChecked(invoke, payload)).resolves.toBe(OK);
    expect(invoke).toHaveBeenCalledWith("crmSendMessage", payload);
  });

  it("throws the real reason when the body carries { error } (HTTP 200)", async () => {
    const invoke = vi.fn(async () => FAILED);
    await expect(sendCrmMessageChecked(invoke, {})).rejects.toThrow(/resend_failed.*domain not verified/);
  });

  it("throws when no provider id comes back", async () => {
    await expect(sendCrmMessageChecked(async () => ({ data: { ok: true } }), {})).rejects.toThrow(/no message id/);
  });

  it("lets a transport rejection through unchanged", async () => {
    await expect(sendCrmMessageChecked(async () => { throw new Error("network down"); }, {})).rejects.toThrow("network down");
  });
});

// The components have no DOM test harness in this repo (vitest runs in node), so
// these guards read the source to pin the wiring that the helper tests can't see.
const read = (f) => readFileSync(`src/components/communications/${f}`, "utf8");

describe("ThreadView / InternalComposeModal: failure keeps the draft and window", () => {
  for (const f of ["ThreadView.jsx", "InternalComposeModal.jsx"]) {
    it(`${f} sends through the checked helper, never a bare invoke`, () => {
      const src = read(f);
      expect(src).toMatch(/await sendCrmMessageChecked\(/);
      expect(src).not.toMatch(/functions\.invoke\("crmSendMessage"/);
    });
    it(`${f} clears/closes only in onSuccess and shows err.message in onError`, () => {
      const full = read(f);
      const src = full.slice(full.indexOf("const sendMutation"));
      const onSuccess = src.slice(src.indexOf("onSuccess:"), src.indexOf("onError:"));
      const onError = src.slice(src.indexOf("onError:"));
      expect(onSuccess).toMatch(/setReplyBody\(""\)|onClose\(\)/);
      expect(onError).toMatch(/err\.message/);
      expect(onError).not.toMatch(/setReplyBody\(""\)|onClose\(\)/);
    });
  }
  it("ThreadView bumps last_message_at only after the checked send", () => {
    const src = read("ThreadView.jsx");
    expect(src.indexOf("sendCrmMessageChecked(")).toBeLessThan(src.indexOf("last_message_at: new Date()"));
  });
});

describe("CRMInbox.handleSend", () => {
  const src = read("CRMInbox.jsx");
  const send = src.slice(src.indexOf("async function handleSend"), src.indexOf("function handleKeyDown"));

  it("no longer clears the draft before the send", () => {
    const beforeSend = send.slice(0, send.indexOf("sendCrmMessageChecked("));
    // Bare statements only: the deferred `clearDraft = () => …` assignments are fine.
    expect(beforeSend).not.toMatch(/^\s*set(SmsDraft|EmailBody|EmailSubject)\(""\);/m);
  });
  it("clears the draft only after the checked send returns", () => {
    expect(send.indexOf("sendCrmMessageChecked(")).toBeLessThan(send.indexOf("clearDraft();"));
  });
  it("shows the reason on failure and always resets the sending flag", () => {
    expect(send).toMatch(/catch \(err\)[\s\S]*toast\([\s\S]*err\.message/);
    expect(send).toMatch(/finally \{\s*setSending\(false\)/);
  });
});
