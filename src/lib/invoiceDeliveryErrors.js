// Maps a raw invoice-delivery error into a short, user-safe message for toasts.
// Raw errors still belong in:
//   - console.error (developer debugging)
//   - AccountingInvoice.last_delivery_error (set server-side in
//     base44/functions/processInvoiceDelivery on failure)
//
// Categories:
//   - email validation (bad address)
//   - email service (Resend / non-2xx from the provider)
//   - network / timeout
//   - JS runtime errors (TDZ, undefined-is-not-a-function, etc.) → generic
//   - generic fallback
const FRIENDLY = {
  EMAIL: "Failed to send — invalid email address",
  SERVICE: "Failed to send — email service error",
  TIMEOUT: "Failed to send — connection timeout, will retry",
  GENERIC: "Failed to send — please try again or contact support",
};

export function friendlyDeliveryError(err) {
  const raw = (err && (err.message || err.error || (typeof err === "string" ? err : ""))) || "";
  const msg = raw.toLowerCase();

  // send-invoices held the invoice because the payer's own form could not be
  // filled. Its message is written for people and says what to correct.
  if (raw.startsWith("The payer's invoice form could not be filled") || raw.startsWith("There is nothing to bill")) {
    return `Not sent. ${raw}`;
  }

  // JS runtime / programming errors — never show raw stack to users
  if (
    msg.includes("before initialization") ||
    msg.includes("is not defined") ||
    msg.includes("is not a function") ||
    msg.includes("cannot read properties") ||
    msg.includes("cannot access")
  ) {
    return FRIENDLY.GENERIC;
  }

  // Network / timeout
  if (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("network") ||
    msg.includes("fetch failed") ||
    msg.includes("econn") ||
    msg.includes("socket hang up")
  ) {
    return FRIENDLY.TIMEOUT;
  }

  // Email validation
  if (
    msg.includes("invalid email") ||
    msg.includes("invalid_to") ||
    msg.includes("invalid recipient") ||
    msg.includes("must be a valid email") ||
    msg.includes("email validation") ||
    msg.includes("validation_error") ||
    msg.includes("recipient mailbox") ||
    msg.includes("no recipients") ||
    msg.includes("delivery_email") ||
    /\bemail\b.*\b(invalid|missing|required)\b/.test(msg) ||
    /\b(invalid|missing|required)\b.*\bemail\b/.test(msg)
  ) {
    return FRIENDLY.EMAIL;
  }

  // Email service / provider failures (Resend, SMTP, generic 4xx/5xx).
  // Match only GENUINE Resend provider markers — "resend error"/"resend key"
  // (the strings send-invoices actually emits) or the provider domain — never a
  // bare "resend" substring, which also appears in unrelated identifiers like the
  // "resendInvoice" strangler-route error and would misclassify a config/routing
  // failure as an email-service failure.
  if (
    msg.includes("resend error") ||
    msg.includes("resend key") ||
    msg.includes("resend.com") ||
    msg.includes("rate limit") ||
    msg.includes("rate_limit") ||
    msg.includes("smtp") ||
    msg.includes("email service") ||
    msg.includes("delivery failed") ||
    msg.includes("status 4") ||
    msg.includes("status 5") ||
    msg.includes("http 4") ||
    msg.includes("http 5") ||
    msg.includes("bad gateway") ||
    msg.includes("service unavailable")
  ) {
    return FRIENDLY.SERVICE;
  }

  return FRIENDLY.GENERIC;
}

// Convenience: log full error to console and return the friendly toast text.
// Call sites: InvoiceDeliveryActions, QueuedInvoiceFlush.
export function reportDeliveryFailure(err, context = "invoice delivery") {
  // eslint-disable-next-line no-console
  console.error(`[${context}] failed:`, err);
  return friendlyDeliveryError(err);
}
