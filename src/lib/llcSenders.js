/**
 * LLC sender identities for the Communications "LLCs" inbox section.
 *
 * Each LLC has a per-entity timesheet sending identity stored in the
 * `llc_sender` table (llc_id, display_name, from_address, reply_to, is_active).
 * Threads for a given LLC are written by the resend-inbound edge function with
 * `department_key === WORKFORCE_DEPARTMENT_KEY` and
 * `department_inbox_id === llc_id`.
 *
 * HARD RULES (see task brief):
 *   - `llc_sender.display_name` is the ONLY permitted label for an LLC in the
 *     UI. Never render `llc_id` (e.g. "LLC-0002") and never render the legal
 *     entity name from the `llc` table.
 *   - When replying/composing inside an LLC inbox the outbound identity MUST be
 *     that LLC's sender. Never fall back to a shared/default sender. If the
 *     sender row is incomplete, sending is disabled with a reason — sending as
 *     the wrong LLC is the worst possible failure here.
 */
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";

// Department key the resend-inbound edge function assigns to every per-LLC
// timesheet inbox thread.
export const WORKFORCE_DEPARTMENT_KEY = "workforce";

/** True when `thread` is a per-LLC workforce/timesheet thread. */
export function isWorkforceThread(thread) {
  return !!thread && thread.department_key === WORKFORCE_DEPARTMENT_KEY;
}

/**
 * Fetch the ACTIVE LLC sender identities, sorted alphabetically by the public
 * `display_name`. Pass `enabled = false` to skip the fetch entirely (e.g. for
 * users who can't access the LLC inboxes).
 */
export function useLlcSenders(enabled = true) {
  return useQuery({
    queryKey: ["llc-senders-active"],
    queryFn: () =>
      base44.entities.LlcSender.filter({ is_active: true }, "display_name", 200).catch(() => []),
    enabled: !!enabled,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 60000,
  });
}

/** Find the sender row for a given llc_id within a fetched list. */
export function findLlcSender(senders, llcId) {
  if (!llcId) return null;
  return (senders || []).find((s) => s.llc_id === llcId) || null;
}

const isBlank = (v) => v == null || String(v).trim() === "";
// Placeholder addresses (e.g. "timesheets@PENDING.com") are seeded before an
// LLC's real sending domain is verified. They are NOT deliverable and must
// never be used as a From identity.
const isPlaceholderAddress = (v) => /pending/i.test(String(v || ""));

const GENERAL_LOCAL_PART = /^[a-z0-9._-]{1,40}$/;

/**
 * General company addresses (office@, admin@) this LLC may send from: each listed local part
 * (`llc_sender.general_local_parts`) at the domain of the time report address. Send only: replies
 * still go to `reply_to`, the time report address, which lands in the company's inbox.
 * Empty for a placeholder or missing address.
 */
export function llcGeneralAddresses(sender) {
  const base = String(sender?.from_address || "").trim();
  const at = base.lastIndexOf("@");
  if (at < 1 || isPlaceholderAddress(base)) return [];
  const domain = base.slice(at + 1).toLowerCase();
  const own = base.toLowerCase();
  const parts = Array.isArray(sender?.general_local_parts) ? sender.general_local_parts : [];
  const out = [];
  for (const p of parts) {
    const lp = String(p || "").trim().toLowerCase();
    if (!GENERAL_LOCAL_PART.test(lp)) continue;
    const addr = `${lp}@${domain}`;
    if (addr !== own && !out.includes(addr)) out.push(addr);
  }
  return out;
}

/** The From choices for an LLC inbox: the time report address first, then the general ones. */
export function llcFromOptions(sender) {
  const id = resolveLlcSenderIdentity(sender);
  if (!id.ready) return [{ email: id.fromEmail || "", name: id.fromName || "This LLC" }];
  return [id.fromEmail, ...llcGeneralAddresses(sender)].map((email) => ({ email, name: id.fromName }));
}

/**
 * Resolve the outbound identity for an LLC inbox and whether it is safe to
 * send. Any missing or placeholder field disables sending with an explicit
 * reason rather than silently falling back to a shared/default sender.
 *
 * @returns {{ ready: boolean, reason: string|null, fromEmail: string, fromName: string, replyTo: string }}
 */
export function resolveLlcSenderIdentity(sender, chosenFrom = "") {
  if (!sender) {
    return {
      ready: false,
      reason: "No sending identity is configured for this LLC.",
      fromEmail: "",
      fromName: "",
      replyTo: "",
    };
  }
  const timeReportEmail = (sender.from_address || "").trim();
  // A general address (office@, admin@) is accepted only if it is one this LLC lists:
  // the address is built from the LLC's own domain, so no other company's address can pass.
  const general = (chosenFrom && !isPlaceholderAddress(timeReportEmail))
    ? llcGeneralAddresses(sender).find((a) => a.toLowerCase() === String(chosenFrom).trim().toLowerCase())
    : null;
  const fromEmail = general || timeReportEmail;
  const fromName = (sender.display_name || "").trim();
  const replyTo = (sender.reply_to || "").trim();

  let reason = null;
  if (isBlank(fromName)) reason = "This LLC has no display name configured.";
  else if (isBlank(fromEmail)) reason = "This LLC has no sending address configured yet.";
  else if (isPlaceholderAddress(fromEmail)) reason = "This LLC's sending domain is still pending setup.";
  else if (isBlank(replyTo)) reason = "This LLC has no reply-to address configured.";
  else if (isPlaceholderAddress(replyTo)) reason = "This LLC's reply-to address is still pending setup.";

  return { ready: !reason, reason, fromEmail, fromName, replyTo };
}

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * Default email signature for mail sent from an LLC inbox (TKT-01051):
 *
 *   Thank you,
 *   <llc_sender.display_name>
 *
 * Replaces the user's personal signature so LLC mail never carries a staff
 * member's name. Uses `display_name` only (never llc_id or the legal name).
 * Returns "" when the identity has no display name.
 */
export function buildLlcSignatureHtml(identity) {
  const name = (identity?.fromName || "").trim();
  if (!name) return "";
  return `<div>Thank you,</div><div>${escapeHtml(name)}</div>`;
}
