// Who may send an internal email WITHOUT the billing sandbox redirect.
//
// BACKGROUND. crm-send-messages applies SANDBOX_MODE / SANDBOX_REDIRECT_EMAIL to every send so external payers never get a
// test invoice. Internal staff mail (task alerts, coverage alerts) must reach the real person, so a caller used to pass
// `bypass_sandbox: true` in the request body. That flag was CLIENT-controlled: any signed-in login (or anyone, while the
// function ran in log-only mode) could set it and have the CRM send mail from the CRM sender to any address, unredirected.
//
// NOW the request flag is not trusted. The server decides, from things it can check:
//   1. the caller was authenticated (a refused or log-only-refused caller never bypasses);
//   2. a named PURPOSE the caller claims, which must be in the table below AND be allowed for how this caller authenticated
//      (a browser login can claim task_alert / attendance_alert; only the server-held credentials can claim task_reminder);
//   3. the From address is the one server-known sender for that purpose;
//   4. no cc / bcc, and at most `maxRecipients` recipients;
//   5. EVERY recipient is an active CRM login (user_profile.email). A purpose can never be used to mail an outside address.
// Anything else is sandboxed exactly as before (fails safe: the mail is redirected, never sent to the real address).
//
// The legacy `bypass_sandbox: true` flag is honoured ONLY for the two server-held credentials, and only as the
// `task_reminder` purpose, because task-reminder-sweep is deployed by hand and may still send the flag. A browser login
// that sends the flag with no purpose is ignored (and the response says so).
//
// Pure on purpose (the recipient lookup is passed in) so every case is tested without a network.
import type { AuthVia } from "./crmSendAuth.ts";

export interface BypassRule {
  /** Lower-case From addresses this purpose may send as. */
  senders: string[];
  /** Largest number of recipients in `to_email`. */
  maxRecipients: number;
  /** How the caller must have authenticated. */
  via: AuthVia[];
}

export const INTERNAL_FROM = "support@sacseniorcarecrm.com";

export const BYPASS_RULES: Readonly<Record<string, BypassRule>> = {
  // src/lib/taskAlertEmails.js: one assignee / reviewer per message.
  task_alert: { senders: [INTERNAL_FROM], maxRecipients: 1, via: ["signed_in_user"] },
  // src/lib/attendanceAlertEmails.js: the Team Leads, one message to all of them.
  attendance_alert: { senders: [INTERNAL_FROM], maxRecipients: 4, via: ["signed_in_user"] },
  // supabase/functions/task-reminder-sweep: one recipient per message, sent with the service key.
  task_reminder: { senders: [INTERNAL_FROM], maxRecipients: 1, via: ["service_key", "scheduler_token"] },
};

export type BypassDecision =
  | { bypass: true; purpose: string }
  | { bypass: false; reason: string };

export interface BypassInput {
  /** The authenticated path, or null when the caller was not accepted (log mode). */
  via: AuthVia | null;
  purpose: unknown;
  legacyFlag: unknown;
  from: unknown;
  to: unknown;
  cc: unknown;
  bcc: unknown;
  /** True only if EVERY address is an active CRM login. Receives lower-cased, de-duplicated addresses. */
  allInternal: (emails: string[]) => Promise<boolean>;
}

const split = (s: unknown): string[] =>
  typeof s === "string" ? s.split(/[,;]/).map((x) => x.trim().toLowerCase()).filter(Boolean) : [];

const looksLikeEmail = (e: string) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e);

const present = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : v != null && v !== false);

export async function decideBypass(i: BypassInput): Promise<BypassDecision> {
  if (!i.via) return { bypass: false, reason: "caller_not_authenticated" };

  let purpose: string | null = typeof i.purpose === "string" && i.purpose.trim() ? i.purpose.trim() : null;
  if (!purpose) {
    if (i.legacyFlag === true) {
      if (i.via === "service_key" || i.via === "scheduler_token") purpose = "task_reminder";
      else return { bypass: false, reason: "client_flag_ignored" };
    } else {
      return { bypass: false, reason: "not_requested" };
    }
  }

  const rule = Object.prototype.hasOwnProperty.call(BYPASS_RULES, purpose) ? BYPASS_RULES[purpose] : undefined;
  if (!rule) return { bypass: false, reason: "unknown_purpose" };
  if (!rule.via.includes(i.via)) return { bypass: false, reason: "purpose_not_allowed_for_caller" };

  const from = typeof i.from === "string" ? i.from.trim().toLowerCase() : "";
  if (!rule.senders.includes(from)) return { bypass: false, reason: "sender_not_allowed" };

  if (present(i.cc) || present(i.bcc)) return { bypass: false, reason: "cc_bcc_not_allowed" };

  const to = [...new Set(split(i.to))];
  if (to.length === 0 || to.length > rule.maxRecipients) return { bypass: false, reason: "recipient_count" };
  if (!to.every(looksLikeEmail)) return { bypass: false, reason: "recipient_invalid" };

  let internal = false;
  try { internal = await i.allInternal(to); } catch { internal = false; }
  if (!internal) return { bypass: false, reason: "recipient_not_internal" };

  return { bypass: true, purpose };
}
