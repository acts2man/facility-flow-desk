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
import { applyOps, normalize, PARA_RE, readPara, writePara, type Op } from "./rateForm.ts";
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

const TAG = /\{\{(?:signature|date|initial|checkbox|text):\d+:[yn](?::[A-Za-z0-9_]+)?\}\}/g;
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

export type Requester = { name: string; email?: string };
export const REQUESTER_FALLBACK = "Sacramento Senior Care";

/**
 * Who SignWell shows as the sender (custom_requester_name / _email: "the name used for all email communications, signing
 * notifications, and in the audit file"). The home's own company name and general address; no made-up address when the
 * company has none, and the fallback name when the record has no home.
 */
export function requesterFromSender(row: { display_name?: string | null; general_local_parts?: string[] | null; from_address?: string | null } | null | undefined): Requester {
  const name = String(row?.display_name ?? "").replace(/\s+/g, " ").trim();
  const local = String(row?.general_local_parts?.[0] ?? "").trim().toLowerCase();
  const domain = String(row?.from_address ?? "").split("@")[1]?.trim().toLowerCase() ?? "";
  const email = local && /^[a-z0-9._+-]+$/.test(local) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) && !/pending/.test(domain) ? `${local}@${domain}` : undefined;
  return name ? { name, ...(email ? { email } : {}) } : { name: REQUESTER_FALLBACK };
}

export type CheckboxGroup = { group_name: string; recipient_id: string; checkbox_ids: string[]; validation: "exact" | "maximum"; exact_value?: number; max_value?: number; required: boolean };

/**
 * The resident's own pick-one choices (accept / decline): each pair that is still blank (both boxes empty) becomes two
 * required check boxes in one group where exactly one must be ticked, so nobody finishes with both or neither. A pair
 * staff already ticked is left as it is. Staff / facility boxes (ADL, room type) are never made signable.
 * `prefix` keeps group and box ids unique across the files of one packet.
 */
export function addChoiceTags(xml: string, recipients: Recipient[], prefix = "f1"): { xml: string; groups: CheckboxGroup[]; choices: string[] } {
  const numbers = signerNumbers(recipients);
  const role = (["resident", "responsible_party"] as SignerRole[]).find((r) => numbers[r]);
  if (!role) return { xml, groups: [], choices: [] };
  const groups: CheckboxGroup[] = [];
  const paras = [...xml.matchAll(PARA_RE)].map((m) => ({ at: m.index as number, xml: m[0], text: readPara(m[0]).text }));
  const word = (t: string) => normalize(t).replace(/[\u2610\u2611\u2612]/g, "").trim();
  const replace = new Map<number, string>();
  for (let i = 0; i + 1 < paras.length; i++) {
    const a = paras[i], b = paras[i + 1];
    if (word(a.text) !== "accept" || word(b.text) !== "decline") continue;
    if (!/\u2610/.test(a.text) || !/\u2610/.test(b.text) || /[\u2611\u2612]/.test(a.text + b.text)) continue;
    const n = groups.length + 1;
    const ids = [`${prefix}_choice${n}_accept`, `${prefix}_choice${n}_decline`];
    [a, b].forEach((para, k) => {
      const p = readPara(para.xml);
      const pos = p.text.indexOf("\u2610");
      const ops: Op[] = [{ pos, ch: `{{checkbox:${numbers[role]}:y:${ids[k]}}}` }];
      applyOps(p, ops);
      replace.set(para.at, writePara(para.xml, p));
    });
    groups.push({ group_name: `${prefix}_choice${n}`, recipient_id: String(numbers[role]), checkbox_ids: ids, validation: "exact", exact_value: 1, required: true });
  }
  if (!groups.length) return { xml, groups, choices: [] };
  let result = "", last = 0;
  for (const [at, repl] of [...replace.entries()].sort((x, y) => x[0] - y[0])) {
    const orig = paras.find((q) => q.at === at)!;
    result += xml.slice(last, at) + repl;
    last = at + orig.xml.length;
  }
  result += xml.slice(last);
  return { xml: result, groups, choices: groups.map((_g, i) => `Accept or decline (${i + 1})`) };
}

/**
 * Things staff left blank in Packet details become fillable while signing (owner decision 2026-01-01), all optional:
 *   - room type (one box at most) and daily-living help: only when the ADMINISTRATOR signs, because they set the terms;
 *   - email / mailing address for notices: text fields for the resident (or responsible party).
 * Anything staff filled is never touched.
 */
export function addGapTags(xml: string, recipients: Recipient[], prefix = "f1"): { xml: string; groups: any[]; texts: number } {
  const numbers = signerNumbers(recipients);
  const person = (["resident", "responsible_party"] as SignerRole[]).find((r) => numbers[r]);
  const admin = numbers.administrator;
  const paras = [...xml.matchAll(PARA_RE)].map((m) => ({ at: m.index as number, xml: m[0], text: readPara(m[0]).text }));
  const word = (t: string) => normalize(t).replace(/[\u2610\u2611\u2612]/g, "").trim();
  const edits = new Map<number, string>();
  const groups: any[] = [];
  let texts = 0;
  const boxTag = (para: { at: number; xml: string }, id: string) => {
    const p = readPara(para.xml);
    applyOps(p, [{ pos: p.text.indexOf("\u2610"), ch: `{{checkbox:${admin}:n:${id}}}` }]);
    edits.set(para.at, writePara(para.xml, p));
  };
  if (admin) {
    const room = paras.filter((q) => /^(single room|double room|single \(private\) room|double \(shared\) room)$/.test(word(q.text)));
    if (room.length && room.every((q) => /\u2610/.test(q.text) && !/[\u2611\u2612]/.test(q.text))) {
      const ids = room.map((q, i) => { const id = `${prefix}_room${i + 1}`; boxTag(q, id); return id; });
      groups.push({ group_name: `${prefix}_room`, recipient_id: String(admin), checkbox_ids: ids, validation: "maximum", max_value: 1, required: false });
    }
    paras.filter((q) => /^(\(9\) )?assistance with personal activities of daily living/.test(word(q.text)) && /\u2610/.test(q.text) && !/[\u2611\u2612]/.test(q.text))
      .forEach((q, i) => boxTag(q, `${prefix}_adl${i + 1}`));
  }
  if (person) {
    const n = numbers[person];
    for (const [label, key] of [["email for notices", "notice_email"], ["mailing address for notices", "notice_address"]] as const) {
      const q = paras.find((x) => normalize(x.text).trim().startsWith(label) && /_{3,}/.test(x.text));
      if (!q || edits.has(q.at)) continue;
      const p = readPara(q.xml);
      const m = /_{3,}/.exec(p.text)!;
      const ops: Op[] = [{ pos: m.index, ch: `{{text:${n}:n:${prefix}_${key}}}` }];
      for (let i = m.index + 1; i < m.index + m[0].length; i++) ops.push({ pos: i, ch: "" });
      applyOps(p, ops);
      edits.set(q.at, writePara(q.xml, p));
      texts++;
    }
  }
  if (!edits.size) return { xml, groups, texts };
  let result = "", last = 0;
  for (const [at, repl] of [...edits.entries()].sort((a, b) => a[0] - b[0])) {
    result += xml.slice(last, at) + repl;
    last = at + paras.find((q) => q.at === at)!.xml.length;
  }
  return { xml: result + xml.slice(last), groups, texts };
}

/** Staff / facility boxes (ADL, room type) still blank on a form: the preview warns so staff fill them before sending. */
export function blankStaffChoices(xml: string): string[] {
  const out: string[] = [];
  const texts = [...xml.matchAll(PARA_RE)].map((m) => readPara(m[0]).text);
  const word = (t: string) => normalize(t).replace(/[\u2610\u2611\u2612]/g, "").trim();
  const blank = (pred: (w: string) => boolean) => {
    const group = texts.filter((t) => pred(word(t)));
    return group.length > 0 && !group.some((t) => /[\u2611\u2612]/.test(t));
  };
  if (blank((w) => /^(\(9\) )?assistance with personal activities of daily living/.test(w))) out.push("Assistance with daily living (ADL)");
  if (blank((w) => /^(single room|double room|single \(private\) room|double \(shared\) room)$/.test(w))) out.push("Room type");
  return out;
}

/** The create-document body for several files in ONE document (a whole packet: one request, one email per signer). */
export function buildSignwellPacketBody(name: string, files: { name: string; base64: string }[], recipients: Recipient[], opts: { testMode: boolean; message: string; metadata: Record<string, string>; checkboxGroups?: CheckboxGroup[]; requester?: Requester }) {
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
    ...(opts.requester?.name ? { custom_requester_name: opts.requester.name.slice(0, 100) } : {}),
    ...(opts.requester?.email ? { custom_requester_email: opts.requester.email } : {}),
    ...(opts.checkboxGroups && opts.checkboxGroups.length ? { checkbox_groups: opts.checkboxGroups } : {}),
  };
}

/** The create-document body. test_mode true = a free test document that is not legally binding. */
export function buildSignwellBody(name: string, fileName: string, fileBase64: string, recipients: Recipient[], opts: { testMode: boolean; message: string; metadata: Record<string, string>; checkboxGroups?: CheckboxGroup[]; requester?: Requester }) {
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
