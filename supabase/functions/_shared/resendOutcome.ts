// resendOutcome — how send-invoices reads a Resend reply, and the
// Idempotency-Key it sends. Pure; no Deno globals, no remote imports.
//
// WHAT IS VERIFIED ABOUT RESEND (from the official `resend` npm SDK 6.37.0;
// resend.com docs were not reachable from the environment this was written in):
//   - the header is `Idempotency-Key` (sent on POST /emails and /emails/batch);
//   - error names include invalid_idempotency_key, invalid_idempotent_request
//     and concurrent_idempotent_requests.
// NOT verified here: how long a key is kept, the key length limit, whether a
// repeat with the same key and body returns the original response, and the
// HTTP status codes of those errors. The rules below are safe either way: any
// idempotency conflict is "outcome unknown" (handed to a person, never retried
// automatically), so a key mismatch can never cause a second email.

export type ResendOutcome =
  | { kind: "accepted"; id: string }
  | { kind: "failed"; reason: string }
  | { kind: "unknown"; reason: string };

const IDEMPOTENCY_CONFLICTS = new Set(["invalid_idempotent_request", "concurrent_idempotent_requests"]);

// status null = the request threw (network error, abort, timeout).
// body null = the body could not be read or parsed as JSON.
export function classifyResendReply(status: number | null, body: any, thrown?: string): ResendOutcome {
  if (status === null) return { kind: "unknown", reason: `no reply from Resend (${thrown ?? "request failed"})` };
  if (status >= 200 && status < 300) {
    if (body && typeof body.id === "string" && body.id) return { kind: "accepted", id: body.id };
    return { kind: "unknown", reason: `Resend answered HTTP ${status} without a readable email id` };
  }
  if (status >= 500 || status === 408) {
    return { kind: "unknown", reason: `Resend answered HTTP ${status}${body?.name ? ` (${body.name})` : ""}` };
  }
  const name = body && typeof body.name === "string" ? body.name : null;
  const message = body && typeof body.message === "string" ? body.message : null;
  if (name && IDEMPOTENCY_CONFLICTS.has(name)) {
    return { kind: "unknown", reason: `Resend answered HTTP ${status} ${name}: an earlier request with the same key may have sent it` };
  }
  if (!name && !message) return { kind: "unknown", reason: `Resend answered HTTP ${status} with an unreadable body` };
  return { kind: "failed", reason: `resend error: ${JSON.stringify(body)}`.slice(0, 500) };
}

// Idempotency-Key = "<namespace>-<sha256 hex of the parts>". The hash keeps
// the key short and to [a-z0-9-] whatever the length/charset rule is.
//   namespace: "sandbox" or "real" — a sandbox send can never collide with a
//              real one.
//   person:    sends a person asked for (invoice_id / invoice_ids, not a
//              reminder) include a per-request uuid: a deliberate resend is
//              never blocked.
//   reminder:  invoice + rung (days_until_due) + Pacific date.
//   automatic: invoice + kind (invoice | pastdue) + scheduled_send_at. Every
//              sweep retry of the same send (stuck 'sending', 'failed', a
//              past-due retry) gets the SAME key; a new late fee resets
//              scheduled_send_at and so gets a new one.
export interface SendKeyParts {
  sandbox: boolean;
  mode: "person" | "reminder" | "automatic";
  invoiceId: string;
  kind: "invoice" | "pastdue" | "reminder" | "overdue_reminder";
  requestId?: string;        // person
  rung?: number | null;      // reminder
  pacificDate?: string;      // reminder, YYYY-MM-DD
  generation?: string | null; // automatic: scheduled_send_at
}

export function sendKeyMaterial(p: SendKeyParts): string {
  const base = ["v1", p.mode, p.kind, p.invoiceId];
  if (p.mode === "person") base.push(p.requestId ?? "missing-request-id");
  if (p.mode === "reminder") base.push(String(p.rung ?? "na"), p.pacificDate ?? "no-date");
  if (p.mode === "automatic") base.push(p.generation ?? "no-schedule");
  return base.join("|");
}

export async function idempotencyKeyFor(p: SendKeyParts): Promise<string> {
  const bytes = new TextEncoder().encode(sendKeyMaterial(p));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${p.sandbox ? "sandbox" : "real"}-${hex}`;
}

export function pacificDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
