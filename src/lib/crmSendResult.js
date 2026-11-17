// Did a crm-send-messages invoke actually send?
//
// The crm-send-messages edge function ALWAYS answers HTTP 200. A Resend
// failure, a thrown exception, sms-not-enabled, or a missing sandbox redirect
// all come back as { error, detail } INSIDE the body — never as a transport
// error — so `await base44.functions.invoke("crmSendMessage", …)` RESOLVING is
// NOT proof the message left. A confirmed send returns { ok: true, resend_id }.
//
// This is the same trap lib/attendanceAlertEmails.js and lib/timesheetLinkResend.js
// already document ("awaiting the invoke is NOT proof of delivery"). On
// 2026-11-02 a Resident Services compose hit it: Resend failed, the function
// returned 200 { error: "resend_failed" }, the compose treated the resolved
// invoke as success, deleted the draft, and showed "Email sent" — but no
// communication_message row was ever written and the email never went out.
//
// base44.functions.invoke wraps the edge body as { data: <body> } (see
// src/api/base44Client.js invoke()). This helper unwraps that (and tolerates a
// bare body), then:
//   • treats any { error } as a failure, surfacing a readable reason, and
//   • treats a missing provider id (resend_id) as a failure too — the same
//     "sent_at without a provider id is not a send" rule timesheetLinkResend.js
//     applies to re-sends.
// crmSendFailureReason returns a human-readable failure reason, or null when
// the send is confirmed. assertCrmSendOk throws that reason on failure.

function readableDetail(detail) {
  if (detail == null) return "";
  if (typeof detail === "string") return detail.trim();
  if (typeof detail === "object") {
    const msg = detail.message || detail.error || detail.name;
    if (msg) return String(msg).trim();
    try {
      return JSON.stringify(detail);
    } catch {
      return String(detail);
    }
  }
  return String(detail);
}

// Positive proof a send happened: the provider message id the edge function
// returns on success (resend_id), accepting the other shapes a Resend response
// can carry so this never rejects a genuine send on a key-name technicality.
const ID_KEYS = ["resend_id", "id", "resend_email_id", "message_id", "email_id"];

export function crmSendFailureReason(res) {
  const body =
    res && typeof res === "object" && "data" in res ? res.data : res;

  if (!body || typeof body !== "object") {
    return "The message service returned no response, so the send could not be confirmed.";
  }

  if (body.error) {
    const extra = readableDetail(body.detail);
    return `The message did not send (${String(body.error)}${extra ? `: ${extra}` : ""}).`;
  }

  const id = ID_KEYS.map((k) => body[k]).find(
    (v) => typeof v === "string" && v.trim(),
  );
  if (!id) {
    return "The message service did not confirm the send (no message id was returned).";
  }

  return null;
}

export function assertCrmSendOk(res) {
  const reason = crmSendFailureReason(res);
  if (reason) throw new Error(reason);
}

// Invoke crmSendMessage and THROW unless the send is confirmed. `invoke` is
// base44.functions.invoke (injected so this is testable without the client).
// A rejected invoke (transport error) propagates as-is; a resolved invoke whose
// body carries { error } or no provider id throws the readable reason. Callers
// keep the draft and the window until this resolves.
export async function sendCrmMessageChecked(invoke, payload) {
  const res = await invoke("crmSendMessage", payload);
  assertCrmSendOk(res);
  return res;
}
