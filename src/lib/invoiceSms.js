/**
 * invoiceSms — the ONE place the front end decides who may text an invoice's
 * pay link, which phone numbers are offered, and exactly what the message says.
 *
 * TKT-01060 (Alyssa Kerswell, 7 Oct 2026): "We would like to be able to send
 * invoices to resident or responsible parties phone numbers upon request.
 * (including the link to be able to pay by Via phone)".
 *
 * ── NOT CONNECTED ON PURPOSE ────────────────────────────────────────────────
 * The CRM has no SMS provider. `crm-send-messages` answered
 * `{ error: "sms_not_enabled" }` to every SMS request and nothing in the
 * codebase ever sent a text; Telnyx is wired for IVR *voice* only, and its key
 * appears solely inside setup documentation (src/lib/ivrGuideContent.js).
 *
 * So this feature is built END TO END and deliberately left UNWIRED:
 *   • SMS_FEATURE_ENABLED below is false, so staff are never shown a control
 *     that cannot work.
 *   • The server refuses regardless — see supabase/functions/_shared/
 *     smsProvider.ts, which reports `sms_provider_not_configured` until a
 *     provider credential exists. That refusal is the real gate; the flag here
 *     only keeps a dead button off the screen.
 *
 * Turning it on is TWO steps, in this order:
 *   1. Configure a provider (secrets on the edge function) AND deploy
 *      `crm-send-messages` by hand — it is NOT declared in supabase/config.toml,
 *      so merging never deploys it (CLAUDE.md §11).
 *   2. Flip SMS_FEATURE_ENABLED to true.
 * Doing 2 without 1 shows staff a button that reports "not set up"; doing 1
 * without 2 changes nothing visible. Neither order breaks anything.
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
 * Not a security boundary, exactly like src/lib/invoicePayLink.js. The pay link
 * itself is still minted by the SECURITY DEFINER RPC
 * public.get_invoice_pay_link, which re-checks the caller's role and re-derives
 * eligibility from the live invoice. Nothing here mints a link, and nothing here
 * writes an invoice, a balance or a billing profile.
 */

// ── The switch ─────────────────────────────────────────────────────────────
// False until a provider exists. See the header for the two-step turn-on.
export const SMS_FEATURE_ENABLED = false;

export const SMS_NOT_CONFIGURED_NOTICE =
  "Text messaging is not set up yet. The CRM has no SMS provider, so this invoice cannot be texted. Use Copy to send the link yourself.";

// ── Phone numbers ──────────────────────────────────────────────────────────
// US/NANP only, which is every number in this database. A provider wants E.164
// (+1XXXXXXXXXX); staff type whatever they have on a care plan, so accept the
// usual shapes and normalize once, here.
export const PHONE_REASONS = {
  empty: "Enter a mobile number",
  tooShort: "That number is too short",
  tooLong: "That number is too long",
  notNanp: "Enter a 10-digit US mobile number",
  badArea: "That area code is not valid",
  badExchange: "That number is not valid",
};

/**
 * Normalize a typed or stored phone number to E.164.
 *
 * @param {string|null|undefined} raw
 * @returns {{ ok: boolean, e164: string|null, reason: string|null }}
 */
export function normalizePhone(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, e164: null, reason: PHONE_REASONS.empty };

  // An extension is not textable; drop it rather than silently texting a
  // number with the extension digits glued on the end. Anchored at the end and
  // NOT using \b after the marker: in "x204" there is no word boundary between
  // the x and the 2, so a \bx\b pattern never matches the commonest form.
  const withoutExt = text.replace(/\s*(?:x|ext\.?|extension)\s*\d+\s*$/i, "");
  const digits = withoutExt.replace(/\D/g, "");

  if (!digits) return { ok: false, e164: null, reason: PHONE_REASONS.notNanp };

  let national = digits;
  if (digits.length === 11 && digits.startsWith("1")) national = digits.slice(1);

  if (national.length < 10) {
    return {
      ok: false,
      e164: null,
      reason: national.length < 7 ? PHONE_REASONS.tooShort : PHONE_REASONS.notNanp,
    };
  }
  if (national.length > 10) return { ok: false, e164: null, reason: PHONE_REASONS.tooLong };

  // NANP: area code and exchange both start 2-9.
  if (!/^[2-9]/.test(national)) return { ok: false, e164: null, reason: PHONE_REASONS.badArea };
  if (!/^[2-9]/.test(national.slice(3))) {
    return { ok: false, e164: null, reason: PHONE_REASONS.badExchange };
  }

  return { ok: true, e164: `+1${national}`, reason: null };
}

/** `+15551234567` -> `(555) 123-4567`, for display only. */
export function formatPhone(raw) {
  const n = normalizePhone(raw);
  if (!n.ok) return String(raw ?? "").trim();
  const d = n.e164.slice(2);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

// ── Who to offer ───────────────────────────────────────────────────────────
// Order is by how often each field actually holds a number, measured on live
// 2026-12-02: billing_contact_phone 117, responsible_party_phone 93,
// resident_contact.phone 5, resident.sms_phone 0 (the column exists and has
// never been used). The billing contact leads because this is an invoice.
export const RECIPIENT_SOURCES = {
  billingContact: "Billing contact",
  responsibleParty: "Responsible party",
  residentContact: "Contact",
  resident: "Resident",
};

/**
 * Build the de-duplicated, ordered list of phone numbers staff can pick.
 *
 * Only numbers that normalize are offered — an unusable number in a dropdown is
 * a failed send waiting to happen. Every candidate carries where it came from so
 * the person sending can see whether they are texting the payer or the resident.
 *
 * @param {object} args
 * @param {object|null} args.resident
 * @param {Array<object>} [args.billingProfiles] - profiles for THIS resident
 * @param {Array<object>} [args.residentContacts]
 * @returns {Array<{ e164: string, display: string, label: string, source: string }>}
 */
export function collectSmsRecipients({ resident, billingProfiles = [], residentContacts = [] } = {}) {
  const out = [];
  const seen = new Set();

  const add = (raw, source, name) => {
    const n = normalizePhone(raw);
    if (!n.ok || seen.has(n.e164)) return;
    seen.add(n.e164);
    out.push({
      e164: n.e164,
      display: formatPhone(n.e164),
      label: name ? `${name} — ${source}` : source,
      source,
    });
  };

  for (const p of billingProfiles) {
    if (p?.is_soft_deleted) continue;
    add(p?.billing_contact_phone, RECIPIENT_SOURCES.billingContact, p?.billing_contact_name);
  }
  add(
    resident?.responsible_party_phone,
    RECIPIENT_SOURCES.responsibleParty,
    resident?.responsible_party_name,
  );
  for (const c of residentContacts) {
    add(c?.phone, c?.relationship || RECIPIENT_SOURCES.residentContact, c?.name);
  }
  add(resident?.sms_phone, RECIPIENT_SOURCES.resident, residentName(resident));

  return out;
}

function residentName(resident) {
  const n = [resident?.first_name, resident?.last_name].filter(Boolean).join(" ").trim();
  return n || resident?.name || "";
}

// ── The message ────────────────────────────────────────────────────────────
// Deliberately minimal. A text is read on a lock screen and may reach somebody
// other than the payer, so it carries the resident's name, the invoice number,
// the balance and the link — and nothing clinical, no date of birth, no address,
// no diagnosis.
//
// "Reply STOP to opt out" is not decoration: US A2P 10DLC campaigns require an
// opt-out in the message.
export const SMS_SENDER_NAME = "Sacramento Senior Care";
export const SMS_OPT_OUT = "Reply STOP to opt out.";

/** Currency for a text: `$1,234.56`, or `$1,234` when it is a whole amount. */
export function formatSmsAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  const whole = Math.round(n * 100) % 100 === 0;
  return `$${n.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Compose the text. One place, so a preview is always byte-identical to what
 * would be sent.
 *
 * @param {object} args
 * @param {object} args.invoice - accounting_invoice row (number, balance)
 * @param {object|null} args.resident
 * @param {string} args.url - the hosted-checkout URL from get_invoice_pay_link
 * @returns {string}
 */
export function composePayLinkSms({ invoice, resident, url }) {
  const who = residentName(resident);
  const num = invoice?.number ? `Invoice ${invoice.number}` : "Invoice";
  const amount = formatSmsAmount(invoice?.balance);

  // GSM-7 only. An em dash (or any smart punctuation) is outside GSM-7, which
  // pushes the whole message to UCS-2 at 70 characters a segment -- it made this
  // message cost three texts instead of one. Plain ASCII keeps it to one.
  const head = [
    `${SMS_SENDER_NAME}: ${num}`,
    who ? ` for ${who}` : "",
    amount ? `, ${amount} due` : "",
  ].join("");

  return `${head}. Pay securely: ${url}\n${SMS_OPT_OUT}`;
}

// GSM-7 vs UCS-2: an em dash forces the whole message to UCS-2 (70 chars a
// segment instead of 160), so the count has to know which it is or the preview
// lies about how many texts this costs.
const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€";

/**
 * How many SMS segments a message costs, and in which encoding.
 *
 * @param {string} text
 * @returns {{ encoding: "GSM-7"|"UCS-2", length: number, segments: number }}
 */
export function smsSegments(text) {
  const s = String(text ?? "");
  let units = 0;
  let gsm = true;
  for (const ch of s) {
    if (GSM7.includes(ch)) units += 1;
    else if (GSM7_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (!gsm) {
    // UCS-2 counts code units, so an emoji outside the BMP costs two.
    const len = s.length;
    return { encoding: "UCS-2", length: len, segments: len <= 70 ? 1 : Math.ceil(len / 67) };
  }
  return {
    encoding: "GSM-7",
    length: units,
    segments: units <= 160 ? 1 : Math.ceil(units / 153),
  };
}

// ── The send request ───────────────────────────────────────────────────────

/**
 * Everything that must be true before a send is attempted. Mirrors what the
 * edge function re-checks; the server is still the authority.
 *
 * @returns {{ ok: boolean, reason: string|null, code: string|null }}
 */
export function validateSmsSendRequest({ allowed, eligible, eligibilityReason, phone, url } = {}) {
  if (!allowed) {
    return { ok: false, code: "not_authorized", reason: "You do not have permission to text pay links." };
  }
  if (!eligible) {
    return {
      ok: false,
      code: "not_eligible",
      reason: eligibilityReason || "This invoice is not eligible for a pay link.",
    };
  }
  if (!url) {
    return { ok: false, code: "no_link", reason: "No pay link is available yet." };
  }
  const n = normalizePhone(phone);
  if (!n.ok) return { ok: false, code: "bad_phone", reason: n.reason };

  if (!SMS_FEATURE_ENABLED) {
    return { ok: false, code: "sms_not_configured", reason: SMS_NOT_CONFIGURED_NOTICE };
  }
  return { ok: true, reason: null, code: null };
}

/**
 * The exact payload for crm-send-messages. Kept here so the contract is
 * reviewable in one place and the email payload is provably untouched: this
 * sets `type: "sms"` and never a subject, html, cc, bcc or attachment.
 */
export function buildSmsSendPayload({ phone, text, invoice, threadId = null }) {
  const n = normalizePhone(phone);
  return {
    type: "sms",
    to_phone: n.ok ? n.e164 : String(phone ?? "").trim(),
    text,
    thread_id: threadId,
    context: { kind: "invoice_pay_link", invoice_id: invoice?.id ?? null },
  };
}
