/**
 * pauboxMail: the rules for protected email (Paubox Email API).
 *
 * Owner rule (2026-12-31): one email setup. Everything to Anthem, the CHCA clinic and MasterCare goes protected; anything else goes
 * protected when the person ticks "Protected"; a conversation that has been protected once stays protected.
 *
 * FAILS CLOSED: when an email must be protected and cannot be (switch off, no key, no secure address, a file that will
 * not load, Paubox refusing), it is NOT sent. It never falls back to the ordinary sender.
 *
 * Pure: no Deno globals, no network, so every rule is tested. Browser twin: src/lib/secureEmail.js (secureEmail.test.js
 * runs both on the same inputs).
 */

export const SECURE_DOMAIN = "secure.sacseniorcarecrm.com";
/** Our own ordinary domains. The secure address is the same name at SECURE_DOMAIN. */
const OWN_DOMAINS = new Set(["sacseniorcarecrm.com", "inbox.sacseniorcarecrm.com", SECURE_DOMAIN]);
/** Anthem and its parent / sister companies, the CHCA clinic, and MasterCare. A subdomain counts (email.anthem.com). */
export const ALWAYS_PROTECTED_DOMAINS = ["anthem.com", "elevancehealth.com", "carelon.com", "wellpoint.com", "chcahealth.org", "mastercareplan.com"];

export const PAUBOX_SEND_URL = "https://api.paubox.com/v1/email/messages";
/** Raw bytes of all files together. Paubox takes 50 MB once encoded; this also has to fit the function's memory. */
export const MAX_PROTECTED_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const SECURE_EMAIL_MODE_KEY = "secure_email_mode";
/**
 * off  = no protected email at all (also when the setting is missing or unknown)
 * test = protected only when ticked, or on a conversation that is already protected
 * on   = as test, plus every email with an always-protected address on To, CC or BCC
 */
export type SecureMode = "off" | "test" | "on";
export function parseSecureMode(v: unknown): SecureMode {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "test" || s === "on" ? s : "off";
}

export function bareAddress(s: unknown): string {
  const str = String(s ?? "");
  const m = str.match(/<([^>]+)>/);
  return (m ? m[1] : str).trim().toLowerCase();
}

export function domainOf(addr: unknown): string {
  const a = bareAddress(addr);
  return a.slice(a.lastIndexOf("@") + 1);
}

export function isAlwaysProtected(addr: unknown): boolean {
  const d = domainOf(addr);
  return ALWAYS_PROTECTED_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}

export function isSecureAddress(addr: unknown): boolean {
  return bareAddress(addr).endsWith("@" + SECURE_DOMAIN);
}

/** billing@inbox.… -> billing@secure.…; null for an address that is not ours (a company inbox has its own domain). */
export function secureTwin(addr: unknown): string | null {
  const a = bareAddress(addr);
  const at = a.lastIndexOf("@");
  if (at < 1 || !OWN_DOMAINS.has(a.slice(at + 1))) return null;
  return `${a.slice(0, at)}@${SECURE_DOMAIN}`;
}

/** Our own inboxes on a protected email are swapped for their secure address, so no copy leaves the protected service. */
export function secureRecipients(list: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list ?? []) {
    const v = secureTwin(entry) ?? entry;
    const k = bareAddress(v);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

export type ProtectReason = "requested" | "always" | "conversation";
export type ProtectDecision =
  | { send: "plain" }
  | { send: "protected"; reason: ProtectReason }
  | { send: "refuse"; detail: string };

/**
 * `mode` null = the setting could not be read. `threadProtected` null = the conversation could not be checked.
 * Either unknown refuses only what might need protection; ordinary mail is unaffected by an unreadable setting.
 */
export function decideProtection(i: {
  mode: SecureMode | null;
  requested: boolean;
  recipients: string[];
  threadProtected: boolean | null;
}): ProtectDecision {
  const always = i.recipients.some(isAlwaysProtected);
  const reason: ProtectReason | null = i.requested ? "requested"
    : i.threadProtected ? "conversation"
    : always && i.mode !== "test" && i.mode !== "off" ? "always"
    : null;
  if (i.mode === null && (reason || i.threadProtected === null)) {
    return { send: "refuse", detail: "The protected email setting could not be read. Nothing was sent. Please try again." };
  }
  if (i.mode === "off") {
    return reason
      ? { send: "refuse", detail: "Protected email is turned off, so this was not sent." }
      : { send: "plain" };
  }
  if (reason) return { send: "protected", reason };
  if (i.threadProtected === null) {
    return { send: "refuse", detail: "We could not check whether this conversation is protected. Nothing was sent. Please try again." };
  }
  return { send: "plain" };
}

const cleanName = (s: unknown) => String(s ?? "").replace(/[<>"\r\n,;]/g, " ").replace(/\s+/g, " ").trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface PauboxFile { fileName: string; contentType: string; content: string }

/** Throws when the sender has no secure address. */
export function buildPauboxMessage(a: {
  from: unknown; fromName?: unknown; to: string[]; cc?: string[]; bcc?: string[];
  subject: string; html?: string | null; text?: string | null; files?: PauboxFile[];
}): { from: string; replyTo: string; to: string[]; cc: string[]; bcc: string[]; body: Record<string, unknown> } {
  const secureFrom = secureTwin(a.from);
  if (!secureFrom) throw new Error("This inbox does not have a protected address yet, so this was not sent.");
  const name = cleanName(a.fromName);
  // A signature that prints the sender's ordinary address would invite an unprotected answer.
  const local = escapeRe(secureFrom.split("@")[0]);
  const ownAddr = new RegExp(`(?<![\\w.+-])${local}@(?:inbox\\.)?sacseniorcarecrm\\.com(?![\\w-])`, "gi");
  const swap = (s: string) => s.replace(ownAddr, secureFrom);
  const to = secureRecipients(a.to), cc = secureRecipients(a.cc), bcc = secureRecipients(a.bcc);
  const content: Record<string, string> = {};
  if (a.text) content["text/plain"] = swap(a.text);
  if (a.html) content["text/html"] = swap(a.html);
  const message: Record<string, unknown> = {
    recipients: to,
    headers: {
      subject: String(a.subject).replace(/[\r\n]+/g, " "),
      from: name ? `${name} <${secureFrom}>` : secureFrom,
      "reply-to": secureFrom,
    },
    // false: a mailbox that cannot take encrypted mail gets Paubox's secure pickup page, never a plain copy.
    allowNonTLS: false,
    content,
  };
  if (cc.length) message.cc = cc;
  if (bcc.length) message.bcc = bcc;
  if (a.files?.length) message.attachments = a.files;
  return { from: secureFrom, replyTo: secureFrom, to, cc, bcc, body: { data: { message } } };
}

/** One sentence a person can act on. Paubox's own text is not repeated (it can quote an address). */
export function pauboxErrorDetail(status: number): string {
  if (status === 401) return "The protected email service did not accept the CRM's key. Nothing was sent.";
  if (status === 402) return "This month's protected email limit is used up. Nothing was sent.";
  if (status === 429) return "Today's protected email limit is used up. Nothing was sent. It resets at midnight UTC.";
  if (status === 403) return "The protected email service is not open for this recipient yet. Nothing was sent.";
  return `The protected email service refused this email (${status}). Nothing was sent.`;
}

/** Base64 in pieces, so a large file does not overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  const STEP = 0x8000 - (0x8000 % 3);
  let out = "";
  for (let i = 0; i < bytes.length; i += STEP) out += btoa(String.fromCharCode(...bytes.subarray(i, i + STEP)));
  return out;
}
