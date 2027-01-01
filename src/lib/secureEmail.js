// Protected email (Paubox): what the email windows show. The send function decides; this only mirrors its rules so the
// person sees them before pressing Send. Server twin: supabase/functions/_shared/pauboxMail.ts (secureEmail.test.js
// runs both on the same inputs).
import { canWriteAppConfig } from "@/lib/appConfigAccess";
import { splitAddressList } from "@/lib/replyAllRecipients";

export const SECURE_DOMAIN = "secure.sacseniorcarecrm.com";
export const SECURE_EMAIL_MODE_KEY = "secure_email_mode";
export const ALWAYS_PROTECTED_DOMAINS = ["anthem.com", "elevancehealth.com", "carelon.com", "wellpoint.com", "chcahealth.org", "mastercareplan.com"];
const OWN_DOMAINS = new Set(["sacseniorcarecrm.com", "inbox.sacseniorcarecrm.com", SECURE_DOMAIN]);

export function parseSecureMode(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "test" || s === "on" ? s : "off";
}

const bare = (a) => (splitAddressList(a)[0] || "").toLowerCase();

export function isAlwaysProtected(addr) {
  const a = bare(addr);
  const d = a.slice(a.lastIndexOf("@") + 1);
  return ALWAYS_PROTECTED_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}

export function secureTwin(addr) {
  const a = bare(addr);
  const at = a.lastIndexOf("@");
  if (at < 1 || !OWN_DOMAINS.has(a.slice(at + 1))) return null;
  return `${a.slice(0, at)}@${SECURE_DOMAIN}`;
}

/** Our own addresses plus their protected twins, so Reply All never answers ourselves. */
export function withSecureTwins(addresses) {
  const list = (addresses || []).filter(Boolean);
  return [...list, ...list.map(secureTwin).filter(Boolean)];
}

/** Has any message of this conversation used a protected address? */
export function isProtectedConversation(messages) {
  return (messages || []).some((m) =>
    [m?.from_email, m?.to_email, m?.cc_email].some((v) =>
      splitAddressList(v).some((a) => a.toLowerCase().endsWith("@" + SECURE_DOMAIN))));
}

/**
 * @returns {{ visible: boolean, locked: boolean, on: boolean, note: string }}
 * While the switch is at "test" only the people who may change settings see the box; an already protected conversation
 * shows it to everyone, because its replies go out protected whoever writes them.
 */
export function protectedState({ mode, functionalRole, ticked, recipients, conversationProtected, fromEmail }) {
  if (mode !== "test" && mode !== "on") return { visible: false, locked: false, on: false, note: "" };
  const always = mode === "on" && splitAddressList(recipients).some(isAlwaysProtected);
  const locked = !!conversationProtected || always;
  const on = locked || !!ticked;
  const twin = secureTwin(fromEmail);
  const visible = locked || (mode === "on" ? !!twin : canWriteAppConfig(functionalRole));
  let note = "Tick this when the email names a resident or has health details.";
  if (on && !twin) note = "This inbox does not have a protected address yet, so this email will not send.";
  else if (conversationProtected) note = `This conversation is protected. Sends from ${twin}.`;
  else if (always) note = `Email to this address is always protected. Sends from ${twin}.`;
  else if (on) note = `Sends from ${twin}.`;
  return { visible, locked, on: visible && on, note };
}
