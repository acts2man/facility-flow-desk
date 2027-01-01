/**
 * Send for signature (SignWell): the rules, with no network and no Deno, so they can be unit tested.
 * Used by pandadoc-send when the function secret ESIGN_PROVIDER is "signwell". Rules come from SignWell's own Node SDK
 * (@signwell/node-sdk 0.2.0, read 2026-12-31) and its API reference:
 *   - POST https://www.signwell.com/api/v1/documents, header X-Api-Key, JSON body: name, subject, message, test_mode,
 *     files [{ name, file_base64 }] (several files = one document), recipients [{ id, name, email }], text_tags,
 *     apply_signing_order, metadata.
 *   - Text tags in the file: {{signature:2:y}} = signature for signer 2, required; types signature / date / initial.
 *     SignWell leaves the tag text in the document, so the tag text is coloured white (hideTagText).
 *   - GET /api/v1/documents/{id} -> status (Draft, Created, Sent, Pending, Viewed, Completed, Manually completed,
 *     Declined, Canceled, Bounced, Blocked, Error, Expired). GET /api/v1/documents/{id}/completed_pdf -> the signed PDF.
 * Not verified against the live service yet (no key): the tag spelling for date / initials, and that a tag inside a .docx
 * is found. Test documents (test_mode) are free and are what the first run uses.
 */
import type { SignerRole } from "./admissionSignerSpots.ts";
import type { TagFormat } from "./pandadocFieldTags.ts";
import type { Recipient } from "./pandadocSend.ts";

export const SIGNWELL_API = "https://www.signwell.com/api/v1";

/** Signer number of each role on this document (1, 2, 3 in signing order, only for people who sign). */
export function signerNumbers(recipients: Recipient[]): Record<string, number> {
  const out: Record<string, number> = {};
  recipients.forEach((r, i) => { out[r.role] = i + 1; });
  return out;
}

export function signwellFormat(recipients: Recipient[]): TagFormat {
  const n = signerNumbers(recipients);
  return (kind, role: SignerRole) => `{{${kind === "initials" ? "initial" : kind}:${n[role] ?? 1}:y}}`;
}

const TAG = /\{\{(?:signature|date|initial):\d+:y\}\}/g;
const RUN = /<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?<w:t(?: [^>]*)?>([^<]*\{\{[^<]*)<\/w:t><\/w:r>/g;
const BEFORE_COLOR = /<w:(?:spacing|w|kern|position|sz|szCs|highlight|u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang)\b/;

function whiten(rPr: string | undefined): string {
  let p = (rPr || "<w:rPr></w:rPr>").replace(/<w:color\b[^>]*\/>/g, "").replace(/<w:highlight\b[^>]*\/>/g, "").replace(/<w:shd\b[^>]*\/>/g, "");
  const color = '<w:color w:val="FFFFFF"/>';
  const m = BEFORE_COLOR.exec(p);
  p = m ? p.slice(0, m.index) + color + p.slice(m.index) : p.replace("</w:rPr>", `${color}</w:rPr>`);
  return p;
}

/** SignWell does not remove tag text, so make every tag white with no highlight. Other text in the run is untouched. */
export function hideTagText(xml: string): string {
  return xml.replace(RUN, (_m, rPr: string | undefined, text: string) => {
    const run = (t: string, props: string | undefined) => (t ? `<w:r>${props || ""}<w:t xml:space="preserve">${t}</w:t></w:r>` : "");
    let out = "";
    let last = 0;
    for (const m of text.matchAll(TAG)) {
      out += run(text.slice(last, m.index), rPr) + run(m[0], whiten(rPr));
      last = (m.index as number) + m[0].length;
    }
    return out + run(text.slice(last), rPr);
  });
}

/** The create-document body for several files in ONE document (a whole packet: one request, one email per signer). */
export function buildSignwellPacketBody(name: string, files: { name: string; base64: string }[], recipients: Recipient[], opts: { testMode: boolean; message: string; metadata: Record<string, string> }) {
  return {
    name,
    subject: `Please review and sign: ${name}`.slice(0, 200),
    message: opts.message.slice(0, 1000),
    test_mode: opts.testMode,
    text_tags: true,
    apply_signing_order: true,
    draft: false,
    files: files.map((f) => ({ name: f.name, file_base64: f.base64 })),
    recipients: recipients.map((r, i) => ({ id: String(i + 1), name: r.name, email: r.email })),
    metadata: opts.metadata,
  };
}

/** The create-document body. test_mode true = a free test document that is not legally binding. */
export function buildSignwellBody(name: string, fileName: string, fileBase64: string, recipients: Recipient[], opts: { testMode: boolean; message: string; metadata: Record<string, string> }) {
  return buildSignwellPacketBody(name, [{ name: fileName, base64: fileBase64 }], recipients, opts);
}

/** Packet file names: "01-<label>.docx", letters/digits/dash only, so SignWell keeps the order the forms were picked in. */
export function packetFileName(index: number, label: string): string {
  const clean = String(label || "form").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "form";
  return `${String(index + 1).padStart(2, "0")}-${clean}.docx`;
}

/** What a SignWell status means for esign_request.status, or null for one we do not track. */
export function mapSignwellStatus(status: unknown): string | null {
  switch (String(status ?? "").trim().toLowerCase()) {
    case "created": case "sending": case "sent": case "pending": return "sent";
    case "viewed": return "viewed";
    case "completed": case "manually completed": return "completed";
    case "declined": return "declined";
    case "canceled": case "cancelled": return "voided";
    case "expired": return "expired";
    case "bounced": case "blocked": case "error": return "error";
    default: return null;
  }
}

/** ESIGN_PROVIDER secret: "signwell" or anything else = PandaDoc (the live one until the owner switches). */
export function chooseProvider(secret: string | undefined | null): "pandadoc" | "signwell" {
  return String(secret ?? "").trim().toLowerCase() === "signwell" ? "signwell" : "pandadoc";
}

/** Until SIGNWELL_BAA_SIGNED is "on", SignWell may only handle records whose last name is this made-up marker. */
export const SIGNWELL_TEST_LAST_NAME = "signwelltest";

export function baaSigned(secret: string | undefined | null): boolean {
  return String(secret ?? "").trim().toLowerCase() === "on";
}

/**
 * The provider for ONE record. SignWell only when the setting asks for it AND (the agreement is signed OR the record is the
 * made-up test record). Anything else goes to PandaDoc, so a real resident never reaches SignWell early.
 */
export function providerForOwner(setting: string | undefined | null, baa: string | undefined | null, lastName: string | undefined | null): "pandadoc" | "signwell" {
  const test = String(lastName ?? "").trim().toLowerCase() === SIGNWELL_TEST_LAST_NAME;
  if (test) return "signwell";
  return chooseProvider(setting) === "signwell" && baaSigned(baa) ? "signwell" : "pandadoc";
}

/** Real documents go out only when SIGNWELL_LIVE is "on"; otherwise every send is a free test document. */
export function isLive(secret: string | undefined | null): boolean {
  return String(secret ?? "").trim().toLowerCase() === "on";
}
