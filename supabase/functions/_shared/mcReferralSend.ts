// What the MasterCare Long-Term referral email is, who may send it, and where it may go. Pure - unit-tested in
// __tests__/mcReferralSend.test.ts; the handler (mc-referral-send/index.ts) is driven end to end in
// __tests__/mcReferralSend.handler.test.ts.
//
// RECIPIENT. The request NEVER carries an address. The To address is read on the server from the MasterCare Long-Term
// payer alias (payer_alias.wrap_packet_submission_email - the one MasterCare submission address on file; there is no
// separate referral column). The two CC addresses are constants below. In a TEST send the only recipient is the
// signed-in owner's own login email, read from user_profile - not from the request.
//
// WHO. The MasterCare Long-Term track roles (public.can_use_mc_lt_track()), PRIMARY functional role only - NOT the
// billing / activation-wizard list submit-wrap-packet uses. src/lib/mcLongTermTrack.js MC_LT_TRACK_ROLES is the client
// twin and src/lib/__tests__/mcReferralSend.test.js fails if the three lists (this one, that one, the SQL) differ.

/** Primary functional roles that may send the referral. Twin of public.can_use_mc_lt_track() and MC_LT_TRACK_ROLES. */
export const MC_LT_REFERRAL_ROLES: readonly string[] = [
  "placement_agent",
  "resident_services_coordinator",
  "executive_director",
  "app_manager",
  "office_manager",
];

/** The one login that may use test mode (the owner, user_profile.id - CLAUDE.md section 10). */
export const OWNER_USER_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";

export const REFERRAL_DOC_TYPE = "mc_referral";

/** The track stages in order (public.mc_lt_stages()). A send is allowed from referral_packet onward. */
export const MC_LT_STAGES: readonly string[] = ["verify_eligibility", "referral_packet", "wrap_packet", "approved"];

/** MasterCare's "Received" reply lands here: senioradvisors@ is filed in the placement inbox by paubox-inbound. */
// Protected addresses: these emails only go out through the protected service (_shared/pauboxSend.ts).
export const REFERRAL_FROM_NAME = "Senior Advisors";
export const REFERRAL_REPLY_TO = "senioradvisors@secure.sacseniorcarecrm.com";
export const REFERRAL_FROM = `${REFERRAL_FROM_NAME} <${REFERRAL_REPLY_TO}>`;
/** ALWAYS copied on a live send. Both are protected addresses that land in a department inbox (paubox-inbound). */
export const REFERRAL_CC: readonly string[] = [
  "senioradvisors@secure.sacseniorcarecrm.com",
  "residentservices@secure.sacseniorcarecrm.com",
];

export const MAX_NOTE_CHARS = 2000;
import { partSubject } from "./emailBatching.ts";

// The per-email size limit and the splitting rules live in _shared/emailBatching.ts (shared with the Wrap packet).

const PLAIN_ADDRESS = /^[^\s@,;<>"()\[\]\\]+@[^\s@,;<>"()\[\]\\]+$/;
export const isPlainAddress = (s: unknown): boolean => typeof s === "string" && PLAIN_ADDRESS.test(s.trim());

export function stageAllowsSend(stage: unknown): boolean {
  const i = MC_LT_STAGES.indexOf(String(stage ?? ""));
  return i >= MC_LT_STAGES.indexOf("referral_packet");
}

export const isOwner = (userId: unknown): boolean => userId === OWNER_USER_ID;

// A name, flattened to one visible line: no CR/LF (header injection), no control characters, single spaces.
export function cleanName(s: unknown): string {
  return String(s ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

/** "MC REFERRAL PACKET - FIRST LAST" (upper case). */
export function referralSubject(first: unknown, last: unknown): string {
  const name = cleanName(`${cleanName(first)} ${cleanName(last)}`).toUpperCase();
  return `MC REFERRAL PACKET - ${name || "UNKNOWN"}`;
}

/**
 * The optional note the sender typed: plain text only, trimmed, CRLF folded to LF, control characters dropped, capped.
 * Returns { note } or { error }.
 */
export function cleanNote(raw: unknown): { note: string } | { error: string } {
  const s = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, "")
    .trim();
  if (s.length > MAX_NOTE_CHARS) return { error: `The note is too long (limit ${MAX_NOTE_CHARS} characters).` };
  return { note: s };
}

/** "Hello, Please find the attached packet for processing. Thank you" + the sender's name + the optional note. */
export function referralBody(args: { senderName: string; note: string; partNo?: number; partCount?: number }): string {
  const lines = ["Hello,", "", "Please find the attached packet for processing."];
  if ((args.partCount ?? 1) > 1) lines.push("", `This is email ${args.partNo} of ${args.partCount} for this packet.`);
  if (args.note) lines.push("", args.note);
  lines.push("", "Thank you,", cleanName(args.senderName) || "Senior Advisors");
  return lines.join("\n");
}

/** Newest referral document wins; older rows stay as history. Rows without a file_url are ignored. */
export function pickCurrentDoc<T extends Record<string, unknown>>(docs: T[] | null | undefined): T | null {
  const usable = (docs ?? []).filter((d) => d && d.document_type === REFERRAL_DOC_TYPE && d.file_url);
  if (usable.length === 0) return null;
  const stamp = (d: T) => String(d.uploaded_at ?? d.created_at ?? "");
  return usable.reduce((a, b) => (stamp(b) > stamp(a) ? b : a));
}

// A safe attachment filename from the stored document_name.
export function attachmentName(doc: Record<string, unknown>): string {
  const raw = String(doc.document_name || doc.document_type || "referral").trim();
  const cleaned = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").slice(0, 180);
  return cleaned || "referral";
}

/** The subject and text of email `partNo` of `partCount` (a single email is unchanged; the TEST banner is kept on every part). */
export function partEmail(plan: EmailPlan, args: { senderName: string; note: string; partNo: number; partCount: number }):
  { subject: string; text: string } {
  const base = plan.test_mode ? plan.subject.replace(/^\[TEST\] /, "") : plan.subject;
  const subject = (plan.test_mode ? "[TEST] " : "") + partSubject(base, args.partNo, args.partCount);
  const body = referralBody(args);
  return { subject, text: (plan.test_mode ? plan.banner : "") + body };
}

export type EmailPlan = {
  from: string;
  to: string[];
  cc: string[];
  reply_to: string;
  subject: string;
  text: string;
  test_mode: boolean;
  intended_to: string;
  intended_cc: string[];
  /** The TEST banner (empty for a live send), prepended to every part's body. */
  banner: string;
};

/**
 * The email exactly as it will be sent (and as the preview shows it).
 *  - LIVE: To = the alias address, CC = the two inbox addresses.
 *  - TEST: To = the owner's own login email ONLY, no CC, "[TEST]" subject and a banner saying nothing went to MasterCare.
 */
export function buildEmailPlan(args: {
  aliasEmail: string;
  ownerEmail: string;
  testMode: boolean;
  firstName: unknown;
  lastName: unknown;
  senderName: string;
  note: string;
  /** "wrap" builds the Wrap packet subject; anything else is the referral (unchanged). */
  packet?: "referral" | "wrap";
}): EmailPlan {
  const subject = args.packet === "wrap"
    ? `MC WRAP PACKET - ${cleanName(`${cleanName(args.firstName)} ${cleanName(args.lastName)}`).toUpperCase() || "UNKNOWN"}`
    : referralSubject(args.firstName, args.lastName);
  const body = referralBody({ senderName: args.senderName, note: args.note });
  if (!args.testMode) {
    return {
      from: REFERRAL_FROM, to: [args.aliasEmail], cc: [...REFERRAL_CC], reply_to: REFERRAL_REPLY_TO,
      subject, text: body, test_mode: false, intended_to: args.aliasEmail, intended_cc: [...REFERRAL_CC], banner: "",
    };
  }
  const banner =
    `*** TEST SEND - NOT SENT TO MASTERCARE ***\n` +
    `A live send would go to ${args.aliasEmail}, with a copy to ${REFERRAL_CC.join(" and ")}.\n` +
    `---\n\n`;
  return {
    from: REFERRAL_FROM, to: [args.ownerEmail], cc: [], reply_to: REFERRAL_REPLY_TO,
    subject: `[TEST] ${subject}`, text: banner + body, test_mode: true,
    intended_to: args.aliasEmail, intended_cc: [...REFERRAL_CC], banner,
  };
}

/** Every refusal to a caller who is not one of the five roles is this one body (HTTP 200 + success:false). */
export const NOT_ALLOWED_BODY = {
  success: false,
  error: "Not allowed. Your login cannot send the MasterCare Long-Term referral.",
} as const;

// ── the attachment must be THIS lead's own file (review of #1285) ────────────
// lead_document.file_url is client-written, so a row can name any object in the bucket. A lead document is stored by
// src/lib/supabaseStorageClient.js uploadFileToSupabase() as  resident-documents / <lead_id>/<Date.now()>-<safe name>.
// Only exactly that shape is sent: this bucket, exactly two path segments, the first is THIS lead's id (any letter case),
// and the second is a plain file name. The database holds the same rule in lead_document_mc_referral_own_folder_check.
export const LEAD_DOCUMENT_BUCKET = "resident-documents";

/** Plain English, and it names nothing about the file. */
export const NOT_OWN_DOCUMENT_MESSAGE =
  "The referral document is not stored under this lead, so it cannot be sent. Upload the document again on this lead's card.";

/** @param parsed the bucket + decoded path from parseOwnStorageObject(), or null when the URL is not one of ours */
export function isOwnLeadObject(parsed: { bucket: string; path: string } | null | undefined, leadId: string): boolean {
  if (!parsed || typeof leadId !== "string" || leadId === "") return false;
  if (parsed.bucket !== LEAD_DOCUMENT_BUCKET) return false;
  const segments = String(parsed.path).split("/");
  if (segments.length !== 2) return false;               // <lead_id>/<file>: no sub-folders, no "../" tricks
  const [folder, file] = segments;
  if (folder.toLowerCase() !== leadId.toLowerCase()) return false;
  if (file === "" || file === "." || file === "..") return false;
  // a decoded name must not smuggle in a path separator or a control character
  for (const ch of file) {
    const code = ch.charCodeAt(0);
    if (ch === "\\" || ch === "/" || code < 32 || code === 127) return false;
  }
  return true;
}

// ── one send, one key (so a retry cannot email twice) ────────────────────────
// Paubox has no retry key, so this is our own: the key of the protected_email_send row (see pauboxSend.ts). Derived from the lead, the document(s), the stable id of THIS send, the email number,
// whether it is an owner TEST send, and the exact To and CC lists, then hashed so it is short and carries no address. The same send retried (a timeout, a second press in the same dialog) produces the same key; a
// deliberate Resend opens the dialog again and gets a new send id, so it gets a new key.
//
// Test mode and the recipients are part of the key on purpose (review of #1289): a TEST email (to the owner, no CC) and a
// LIVE email (to MasterCare, with the two CCs) are different emails and must never share a key. Without them, a test that
// went out but was not recorded, followed by a live send from the same dialog, would read as "already sent": the live send
// would be logged and the track stamped although nothing had reached MasterCare.
export async function sendIdempotencyKey(args: {
  leadId: string;
  documentIds: string[];
  sendGroup: string;
  partNo: number;
  testMode: boolean;
  to: string[];
  cc: string[];
  /** "wrap" gives the Wrap packet its own keys; omitted or "referral" keeps the referral's keys exactly as before. */
  packet?: "referral" | "wrap";
}): Promise<string> {
  const addrs = (list: string[]) => [...list].map((a) => String(a).trim().toLowerCase()).sort();
  // JSON, not a delimiter join: a field can never run into its neighbour, whatever characters it holds.
  const material = JSON.stringify([
    args.packet === "wrap" ? "mc-wrap" : "mc-referral", args.leadId.toLowerCase(), [...args.documentIds].map((d) => d.toLowerCase()).sort(),
    args.sendGroup.toLowerCase(), args.partNo, args.testMode === true, addrs(args.to), addrs(args.cc),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `mcref-${hex}`;
}

export const SEND_ID_MISSING_MESSAGE = "This send has no id. Reload the page and open the send dialog again.";
export const SEND_IN_PROGRESS_MESSAGE =
  "A send for this lead is already in progress. Wait for it to finish, then check the Referral sends list before trying again.";
export const SEND_LOCK_UNAVAILABLE_MESSAGE =
  "The send could not be started safely, so nothing was sent. Try again in a moment.";
