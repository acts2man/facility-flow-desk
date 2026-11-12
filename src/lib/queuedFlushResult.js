// Pure classification of a resendInvoice() result for the Stuck Queued Invoices
// screen (QueuedInvoiceFlush). resendInvoice returns { success:false } rather
// than throwing for a 409 guard, a 422, a parked invoice or a server error, so
// a row must NOT be shown as "Sent" unless success is truly true. Only a
// success:true result counts as a send.
//
//   success true                      -> "sent"
//   code already_sent / possibly_sent -> "already" (guard refused; not a send)
//   anything else with success false  -> "failed" (real reason shown)
export function classifyFlushResult(data) {
  const d = data || {};
  if (d.success) return { state: "sent" };
  if (d.code === "already_sent" || d.code === "possibly_sent") {
    return { state: "already", msg: d.error || "Already emailed — not sent again." };
  }
  return { state: "failed", msg: String(d.error || "send failed") };
}

// A send counts toward "N sent" only when it truly succeeded.
export function countFlushSends(results) {
  return (results || []).filter((r) => classifyFlushResult(r).state === "sent").length;
}
