// Pure rules for paubox-inbound, so each is tested without Deno or a network.
import { timingSafeEqualBytes } from "./resendWebhook.ts";
import { bareAddress, SECURE_DOMAIN } from "./pauboxMail.ts";

export const PAUBOX_INBOUND_EVENT = "email.inbound.received";
// Paubox's documentation calls the event "email.inbound.received"; its dashboard lists it as "email.received".
// Both are accepted: an event refused by name would be an email silently lost.
export const isInboundEvent = (event: any): boolean =>
  [event?.event_name, event?.payload?.event].some((n) => n === PAUBOX_INBOUND_EVENT || n === "email.received");
export const PAUBOX_TOLERANCE_SECONDS = 5 * 60;
/** One file above this is not copied into the CRM; the message says so. */
export const MAX_INBOUND_FILE_BYTES = 25 * 1024 * 1024;

/** Hex HMAC-SHA256 of `<timestamp>.<raw body>`, keyed with the whole secret (the "whsec_" part included). */
export async function verifyPauboxSignature(a: {
  secret: string; timestamp: string | null; signature: string | null; rawBody: string; nowSeconds?: number;
}): Promise<boolean> {
  if (!a.secret || !a.timestamp || !a.signature || !/^\d{1,12}$/.test(a.timestamp)) return false;
  const now = a.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(a.timestamp)) > PAUBOX_TOLERANCE_SECONDS) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(a.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${a.timestamp}.${a.rawBody}`)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqualBytes(enc.encode(hex), enc.encode(a.signature.trim().toLowerCase()));
}

/** Same names as DEPT_BY_INBOX in resend-inbound (pauboxInbound.handler.test.ts compares the two). */
export const DEPT_BY_LOCAL: Record<string, string> = {
  billing: "billing", admissions: "admissions", support: "support", senioradvisors: "placement", placement: "placement",
  records: "records", accounting: "accounting", management: "management", residentservices: "resident_services", admin: "admin",
};

type Mailbox = { name?: string | null; address?: string | null } | string | null | undefined;
const list = <T>(v: T | T[] | null | undefined): T[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const addressOf = (m: Mailbox) => bareAddress(typeof m === "string" ? m : m?.address);

export interface InboundEmail {
  emailId: string; fromEmail: string; fromName: string | null;
  /** Our secure addresses this email was delivered to: the envelope first, because a copy to us may not be on To or CC. */
  ours: string[];
  toEmail: string; ccEmail: string | null; subject: string; messageId: string | null; text: string | null; html: string | null;
  attachments: { id: string; filename: string; contentType: string | null; size: number | null; downloadUrl: string | null }[];
}

/** null when the event lacks what is needed to file it. */
export function readInbound(event: any): InboundEmail | null {
  const d = event?.payload?.data;
  if (!d?.email_id) return null;
  const from = list<Mailbox>(d.from)[0] ?? d.envelope?.from;
  const to = list<Mailbox>(d.to).map(addressOf).filter(Boolean);
  const cc = list<Mailbox>(d.cc).map(addressOf).filter(Boolean);
  const ours = [...new Set([...list<Mailbox>(d.envelope?.to).map(addressOf), ...to, ...cc])].filter((a) => a.endsWith("@" + SECURE_DOMAIN));
  const fromEmail = addressOf(from);
  if (!fromEmail || ours.length === 0) return null;
  return {
    emailId: String(d.email_id), fromEmail, fromName: (typeof from === "object" && from?.name) || null, ours,
    toEmail: to.join(", "), ccEmail: cc.join(", ") || null, subject: d.subject || "(no subject)",
    messageId: list<string>(d.message_id)[0] ?? null, text: d.text_body ?? null, html: d.html_body ?? null,
    attachments: list<any>(d.attachments).map((a, i) => ({
      id: String(a?.id ?? i), filename: a?.filename || "file", contentType: a?.content_type ?? null, size: a?.size ?? null,
      downloadUrl: a?.download_url ?? null,
    })),
  };
}

/** The API key goes only to Paubox. */
export function isPauboxUrl(u: string | null): boolean {
  try { const x = new URL(String(u)); return x.protocol === "https:" && (x.hostname === "paubox.com" || x.hostname.endsWith(".paubox.com")); } catch { return false; }
}
