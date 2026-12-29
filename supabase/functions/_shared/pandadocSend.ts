/**
 * Send for signature (PandaDoc): the rules, with no network and no Deno, so they can be unit tested.
 * Used by pandadoc-send and pandadoc-webhook. Rules come from PandaDoc's API docs (read 2026-12-29):
 *   - POST /public/v1/documents, multipart: `file` + `data` (JSON: name, recipients[{email, first_name, last_name, role,
 *     signing_order}], parse_form_fields false, metadata). Wait for status document.draft, then POST /documents/{id}/send.
 *   - Webhook: POST with ?signature=<hex HMAC-SHA256 of the RAW body, keyed with the subscription's shared key>.
 */
import type { SignerRole } from "./admissionSignerSpots.ts";
import { PANDADOC_ROLE } from "./pandadocFieldTags.ts";

export const SIGN_ORDER: SignerRole[] = ["resident", "responsible_party", "administrator"];
export type RecipientInput = { name?: unknown; email?: unknown };
export type Recipient = { role: SignerRole; name: string; email: string };

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Clean the typed recipients. Returns the list in signing order, or an error sentence for the screen. */
export function cleanRecipients(input: unknown): { ok: true; recipients: Recipient[] } | { ok: false; error: string } {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, RecipientInput | null>;
  const out: Recipient[] = [];
  for (const role of SIGN_ORDER) {
    const r = obj[role];
    if (!r) continue;
    const name = String(r.name ?? "").replace(/\s+/g, " ").trim();
    const email = String(r.email ?? "").trim();
    if (!name && !email) continue;
    if (!name) return { ok: false, error: `Enter a name for the ${roleLabel(role)}.` };
    if (!EMAIL.test(email)) return { ok: false, error: `Enter a valid email for the ${roleLabel(role)}.` };
    out.push({ role, name, email });
  }
  if (out.length === 0) return { ok: false, error: "Add at least one person who signs." };
  const seen = new Set<string>();
  for (const r of out) {
    const k = r.email.toLowerCase();
    if (seen.has(k)) return { ok: false, error: "Each person needs their own email address. Two signers cannot share one." };
    seen.add(k);
  }
  return { ok: true, recipients: out };
}

export function roleLabel(role: SignerRole): string {
  return role === "resident" ? "resident" : role === "responsible_party" ? "responsible party" : "administrator";
}

/** First name / last name for PandaDoc. */
export function splitName(name: string): { first_name: string; last_name: string } {
  const parts = name.trim().split(" ");
  return parts.length === 1 ? { first_name: parts[0], last_name: "" } : { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

/** The `data` part of the create-from-upload request. Signing goes in order: resident, responsible party, administrator. */
export function buildCreateData(name: string, recipients: Recipient[], metadata: Record<string, string>) {
  return {
    name,
    recipients: recipients.map((r, i) => ({
      email: r.email,
      ...splitName(r.name),
      role: PANDADOC_ROLE[r.role],
      signing_order: i + 1,
    })),
    parse_form_fields: false,
    metadata,
  };
}

/** What a PandaDoc status means for the CRM's esign_request.status, or null for one we do not track. */
export function mapStatus(pandaStatus: unknown): string | null {
  switch (String(pandaStatus ?? "")) {
    case "document.sent": return "sent";
    case "document.viewed": return "viewed";
    case "document.waiting_approval": return "waiting_approval";
    case "document.completed": return "completed";
    case "document.rejected": return "declined";
    case "document.declined": return "declined";
    case "document.expired": return "expired";
    case "document.voided": return "voided";
    default: return null;
  }
}

/** Statuses after which nothing more is expected, so a late "viewed" must not move them back. */
export const FINAL_STATUSES = new Set(["completed", "declined", "expired", "voided"]);

export function nextStatus(current: string, incoming: string | null): string {
  if (!incoming) return current;
  if (FINAL_STATUSES.has(current) && !FINAL_STATUSES.has(incoming)) return current;
  return incoming;
}

/** HMAC-SHA256 (hex) of the raw body with the shared key, compared in constant time. */
export async function verifyWebhookSignature(sharedKey: string, rawBody: string, received: string | null): Promise<boolean> {
  if (!sharedKey || !received) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(sharedKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const expected = Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(received.trim().toLowerCase());
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
