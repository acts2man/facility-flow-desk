// ============================================================================
// caregiverEmails.ts — shared, DATA-DRIVEN caregiver email renderer.
//
// One module renders TWELVE structurally distinct email layouts for the
// caregiver timesheet flow. The layout is chosen per-LLC by
// `llc_sender.email_variant`; every caregiver-facing phrase comes from
// `llc_sender.email_copy` (a jsonb bag), and the noun for the document
// ("Service Log", "Work Summary Report", "Time Log", …) comes from
// `llc_sender.doc_noun`. Brand colour / button / font come from the
// existing brand_* columns.
//
// Two entry points:
//   renderLinkEmail(...)    → the "your document is ready" email issued by
//                             issue-timesheet-links.
//   renderReceiptEmail(...) → the "we received it" confirmation sent by
//                             timesheet-portal after submission.
//
// Both return { subject, html }. The SAME variant is used for a given LLC's
// link email and its receipt, so a caregiver never gets a differentiated link
// email followed by a generic receipt.
//
// EMAIL-CLIENT RULES honoured throughout:
//   • table-based layout, inline styles only — no <style>, no flexbox/grid,
//     no external CSS, no web fonts, no images, no tracking pixels.
//   • legible at 360px wide; buttons are padded <a> anchors (tap targets).
//
// {first} and {date} are the only placeholders; they are substituted here.
// If a copy key is missing we fall back to sensible wording built from
// doc_noun — never an empty element and never a raw {placeholder}. The word
// "timesheet" is never emitted unless an LLC's doc_noun is literally
// "Timesheet".
// ============================================================================

export type Brand = { color: string; button: string; font: string };

export interface EmailCopy {
  subject_link?: string;
  subject_receipt?: string;
  greeting?: string;
  intro?: string;
  button?: string;
  late_label?: string;
  absent_label?: string;
  footer?: string;
  receipt_intro?: string;
}

export interface Sender {
  display_name: string;
  email_variant?: string | null;
  doc_noun?: string | null;
  email_copy?: EmailCopy | null;
  brand_color?: string | null;
  brand_button?: string | null;
  brand_font?: string | null;
}

// The caregiver-facing noun for the document ("Service Log", "Time Log",
// "Work Summary Report", …), taken from the LLC's own `doc_noun`. This is the
// SINGLE place the "Timesheet" fallback lives: the literal word "timesheet" is
// only ever emitted when an LLC's doc_noun is itself null/blank. Exported so
// other caregiver-facing senders (e.g. the period-recap function) resolve the
// noun the same way instead of hardcoding "timesheet".
export function docNounOf(sender: Pick<Sender, "doc_noun">): string {
  return (sender.doc_noun && sender.doc_noun.trim()) ? sender.doc_noun.trim() : "Timesheet";
}

// ── low-level helpers ───────────────────────────────────────────────────────
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

// Substitute the two supported placeholders. Values are substituted verbatim,
// so pass already-escaped values when building HTML and raw values for subjects.
const sub = (t: string, first: string, date: string) =>
  String(t ?? "").replace(/\{first\}/g, first).replace(/\{date\}/g, date);

const MONO = "'Courier New',Courier,monospace";

const doc = (bodyStyle: string, inner: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
  // overflow-wrap/word-break are inherited: they stop long unbroken tokens
  // (email addresses, URLs) from forcing horizontal scroll at 360px.
  `<body style="${bodyStyle};overflow-wrap:break-word;word-break:break-word">${inner}</body></html>`;

// ── resolved, render-ready field bag ────────────────────────────────────────
interface Fields {
  variant: string;
  brand: Brand;
  docNoun: string;      // html-escaped
  greeting: string;     // html-ready (escaped + substituted)
  intro: string;
  button: string;
  lateLabel: string;
  absentLabel: string;
  footer: string;
  receiptIntro: string;
  subjectLink: string;  // raw text, for the email subject header
  subjectReceipt: string;
}

function resolveFields(sender: Sender, firstRaw: string, dateRaw: string): Fields {
  const copy: EmailCopy = sender.email_copy ?? {};
  const docNoun = docNounOf(sender);
  const variant = (sender.email_variant && sender.email_variant.trim()) ? sender.email_variant.trim() : "card";
  const brand: Brand = {
    color: sender.brand_color || "#134C3F",
    button: sender.brand_button || "#1F6F5C",
    font: sender.brand_font || "Georgia, serif",
  };

  // Fallbacks — built from doc_noun so the literal word "timesheet" only ever
  // appears when doc_noun itself is "Timesheet".
  const fb: Required<EmailCopy> = {
    subject_link: `Your ${docNoun} — {date}`,
    subject_receipt: `${docNoun} received — {date}`,
    greeting: `Hi {first},`,
    intro: `Here's your ${docNoun} for the shift below to review, sign, and submit.`,
    button: `Open my ${docNoun}`,
    late_label: `I'll be late`,
    absent_label: `Can't come in`,
    footer: `This link is just for you — please don't share it. It stops working shortly after your shift ends.`,
    receipt_intro: `Your ${docNoun} has been received. Keep this email for your records.`,
  };

  const pick = (k: keyof EmailCopy): string => {
    const v = copy[k];
    return (typeof v === "string" && v.trim()) ? v : fb[k];
  };

  const eFirst = esc(firstRaw);
  const eDate = esc(dateRaw);
  const H = (k: keyof EmailCopy) => sub(esc(pick(k)), eFirst, eDate);

  return {
    variant,
    brand,
    docNoun: esc(docNoun),
    greeting: H("greeting"),
    intro: H("intro"),
    button: H("button"),
    lateLabel: H("late_label"),
    absentLabel: H("absent_label"),
    footer: H("footer"),
    receiptIntro: H("receipt_intro"),
    subjectLink: sub(pick("subject_link"), firstRaw, dateRaw),
    subjectReceipt: sub(pick("subject_receipt"), firstRaw, dateRaw),
  };
}

// Structural (non-copy) field captions. These have no email_copy key and no
// column to store them (a migration is out of scope); they are neutral scaffold
// labels and deliberately never contain the word "timesheet".
const CAP = { facility: "Facility", address: "Address", date: "Date", shift: "Shift", break: "Break", signed: "Signed", note: "Your note", correct: "Request a correction" };
const SLEEP_NOTE = "You reported that you were not able to get five hours of uninterrupted sleep. We have received your disclosure.";

// ── UNAVAILABILITY LINE (link email only) ───────────────────────────────────
// The one surface caregivers actually open every day. Without this line the
// portal's unavailability form exists but nobody is ever told about it — which
// is exactly why public.time_off has never had a row.
//
// The wording is fixed and deliberate. Caregivers here are 1099 contractors:
// they give NOTICE of days they are not available, they do not request leave.
// The words "time off", "PTO", "leave", "vacation" and "request" must NEVER
// appear in it — that vocabulary is a worker-classification signal under
// California's ABC test. There is no email_copy key for it for the same reason:
// per-LLC copy could reintroduce the wording this exists to keep out.
const UNAVAIL_HEAD = "Need to mark days you're unavailable?";
const UNAVAIL_SUB = "Let us know which dates you can't work.";
// Deep-links to the same /t/{token} portal page, matching the ?a= convention
// the late / absent links already use.
const unavailHref = (url: string) => `${url}?a=unavailable`;

// ── structural inputs (already html-escaped where noted) ────────────────────
interface LinkStruct {
  llc: string; first: string; facility: string; address: string;
  date: string; shift: string; url: string; lateUrl: string; absentUrl: string;
  unavailUrl: string; replyTo: string;
}

// Per-variant rendering of the unavailability line, so it reads as part of each
// layout rather than a block bolted onto the bottom of twelve different designs.
// Each entry borrows that variant's own idiom — the plaintext one is a sentence,
// the memo one is a monospace field, the receipt one sits between dashed rules,
// and so on. Same copy in every case.
const unavailBlock: Record<string, (t: Fields, s: LinkStruct) => string> = {
  plaintext: (t, s) =>
    `<p style="margin:0 0 16px;color:#555">${UNAVAIL_HEAD} <a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  letterhead: (t, s) =>
    `<p style="margin:0 0 6px;font-size:14px">${UNAVAIL_HEAD}</p>
<p style="margin:0 0 26px;font-size:14px"><a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  table: (t, s) =>
    `<p style="margin:8px 0 0;font-size:12px">${UNAVAIL_HEAD} <a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  memo: (t, s) =>
    `<p style="margin:0 0 4px;font-size:13px;font-family:${MONO};color:#555">UNAVAILABLE DATES:</p>
<p style="margin:0 0 18px;font-size:13px">${UNAVAIL_HEAD} <a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  minimal: (t, s) =>
    `<p style="margin:14px 0 0;font-size:12px;color:#bbb">${UNAVAIL_HEAD} <a href="${s.unavailUrl}" style="color:#999">${UNAVAIL_SUB}</a></p>`,

  banner: (t, s) =>
    `<p style="margin:14px 0 0;font-size:14px;color:#888">${UNAVAIL_HEAD}<br><a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  split: (t, s) =>
    `<div style="padding:0 24px 14px;text-align:center;font-size:13px;color:#8a97a0">${UNAVAIL_HEAD}
<a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></div>`,

  checklist: (t, s) =>
    `<p style="margin:14px 0 0;font-size:13px;text-align:center;color:#8a8474">${UNAVAIL_HEAD}
<a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  card: (t, s) =>
    `<div style="margin:14px 0 0;border:1px solid #E4E0D7;border-radius:10px;padding:11px 13px;font-size:12.5px;color:#6E6759;line-height:1.5">
${UNAVAIL_HEAD}<br><a href="${s.unavailUrl}" style="color:${t.brand.color};font-weight:600;text-decoration:none">${UNAVAIL_SUB}</a></div>`,

  receipt: (t, s) =>
    `<div style="border-top:1px dashed #999;margin:14px 0"></div>
<p style="margin:0;text-align:center;font-size:11.5px;font-family:${MONO}">${UNAVAIL_HEAD}<br>
<a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  tiles: (t, s) =>
    `<p style="margin:12px 0 0;font-size:13px;color:#b09a90">${UNAVAIL_HEAD}
<a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,

  letter: (t, s) =>
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.7">${UNAVAIL_HEAD} <a href="${s.unavailUrl}" style="color:${t.brand.color}">${UNAVAIL_SUB}</a></p>`,
};

// Resolve the block for a variant, falling back to the card treatment exactly
// as the variant maps themselves do — so a new/unknown variant still carries
// the line rather than silently dropping it.
const unavail = (t: Fields, s: LinkStruct) => (unavailBlock[t.variant] ?? unavailBlock.card)(t, s);
interface Brk { out: string; in: string }
interface ReceiptStruct {
  llc: string; first: string; facility: string; address: string;
  date: string; shift: string; signature: string; signedAt: string;
  breaks: Brk[]; note: string; sleepOk: boolean; correctionUrl: string; replyTo: string;
}

// ════════════════════════════════════════════════════════════════════════════
// LINK EMAIL VARIANTS
// ════════════════════════════════════════════════════════════════════════════
type LinkFn = (t: Fields, s: LinkStruct) => string;

const linkVariants: Record<string, LinkFn> = {
  // 1 ── plaintext: looks like a typed personal email. No card, no header bar,
  //      left aligned, a plain text link (not a button).
  plaintext: (t, s) => doc(
    `margin:0;padding:22px 18px;background:#ffffff;font-family:${t.brand.font};color:#222;font-size:15px;line-height:1.55`,
    `<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 14px">${t.greeting}</p>
<p style="margin:0 0 14px">${t.intro}</p>
<p style="margin:0 0 3px">When: ${s.date}</p>
<p style="margin:0 0 3px">Where: ${s.facility}${s.address ? ", " + s.address : ""}</p>
<p style="margin:0 0 16px">Shift: ${s.shift}</p>
<p style="margin:0 0 16px"><a href="${s.url}" style="color:${t.brand.color}">${t.button} &raquo;</a></p>
<p style="margin:0 0 18px;color:#555">If plans change: <a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;or&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a>.</p>
${unavail(t, s)}
<p style="margin:0;color:#777;font-size:13px">${t.footer}</p>
<p style="margin:8px 0 0;color:#777;font-size:13px">Just reply to this email with any questions (${s.replyTo}).</p>
</div>`),

  // 2 ── letterhead: formal, serif, ruled company header, block paragraphs,
  //      signature-style close.
  letterhead: (t, s) => doc(
    `margin:0;padding:24px 12px;background:#f4f2ec;font-family:${t.brand.font};color:#1c1c1c`,
    `<div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px 40px;border:1px solid #ddd">
<div style="text-align:center">
<div style="font-size:24px;letter-spacing:1px;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#888;margin-top:5px">${t.docNoun}</div></div>
<hr style="border:none;border-top:2px solid ${t.brand.color};margin:16px 0 24px">
<p style="margin:0 0 16px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 22px;font-size:15px;line-height:1.65">${t.intro}</p>
<p style="margin:0 0 6px;font-size:15px"><strong>${CAP.facility}:</strong> ${s.facility}${s.address ? "<br>" + s.address : ""}</p>
<p style="margin:0 0 6px;font-size:15px"><strong>${CAP.date}:</strong> ${s.date}</p>
<p style="margin:0 0 26px;font-size:15px"><strong>${CAP.shift}:</strong> ${s.shift}</p>
<p style="margin:0 0 26px;text-align:center"><a href="${s.url}" style="display:inline-block;padding:12px 30px;border:2px solid ${t.brand.color};color:${t.brand.color};text-decoration:none;font-size:15px;letter-spacing:.5px">${t.button}</a></p>
<p style="margin:0 0 6px;font-size:14px">Arriving late, or unable to attend?</p>
<p style="margin:0 0 26px;font-size:14px"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;|&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 16px">
<p style="margin:0;font-size:13px;color:#666">Sincerely,</p>
<p style="margin:3px 0 0;font-size:15px;color:${t.brand.color}">${s.llc}</p>
<p style="margin:14px 0 0;font-size:12px;color:#999">${t.footer} Questions? ${s.replyTo}</p>
</div>`),

  // 3 ── table: dense, utilitarian, bordered data table, small type.
  table: (t, s) => doc(
    `margin:0;padding:16px 8px;background:#ffffff;font-family:${t.brand.font};color:#111;font-size:13px`,
    `<div style="max-width:520px;margin:0 auto">
<div style="font-size:15px;font-weight:bold;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;color:#666;margin-bottom:10px">${t.docNoun}</div>
<p style="margin:0 0 6px">${t.greeting}</p>
<p style="margin:0 0 12px">${t.intro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #999;font-size:12.5px">
<tr style="background:${t.brand.color};color:#ffffff"><th align="left" style="padding:6px 8px;border:1px solid #999">Field</th><th align="left" style="padding:6px 8px;border:1px solid #999">Detail</th></tr>
<tr><td style="padding:6px 8px;border:1px solid #ccc">${CAP.facility}</td><td style="padding:6px 8px;border:1px solid #ccc">${s.facility}</td></tr>
${s.address ? `<tr><td style="padding:6px 8px;border:1px solid #ccc">${CAP.address}</td><td style="padding:6px 8px;border:1px solid #ccc">${s.address}</td></tr>` : ""}
<tr><td style="padding:6px 8px;border:1px solid #ccc">${CAP.date}</td><td style="padding:6px 8px;border:1px solid #ccc">${s.date}</td></tr>
<tr><td style="padding:6px 8px;border:1px solid #ccc">${CAP.shift}</td><td style="padding:6px 8px;border:1px solid #ccc"><strong>${s.shift}</strong></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px"><tr><td>
<a href="${s.url}" style="display:block;text-align:center;background:${t.brand.button};color:#ffffff;padding:10px;text-decoration:none;font-size:13px;font-weight:bold">${t.button}</a></td></tr></table>
<p style="margin:8px 0 0;font-size:12px"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;|&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}
<p style="margin:10px 0 0;font-size:11px;color:#777">${t.footer} &middot; ${s.replyTo}</p>
</div>`),

  // 4 ── memo: TO/FROM/DATE/RE header block, monospace labels, body beneath.
  memo: (t, s) => {
    const toVal = t.greeting.replace(/^\s*(to|dear|hi|hello|hey)[:,]?\s*/i, "").trim() || s.first;
    return doc(
      `margin:0;padding:20px 12px;background:#fbfbf7;font-family:${t.brand.font};color:#1a1a1a`,
      `<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #cfcfcf;padding:24px">
<div style="font-family:${MONO};font-size:12px;color:#333;border-bottom:2px solid #333;padding-bottom:12px;margin-bottom:18px">
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">TO:</span> ${toVal}</div>
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">FROM:</span> ${s.llc}</div>
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">DATE:</span> ${s.date}</div>
<div><span style="display:inline-block;width:64px;color:#888">RE:</span> ${t.docNoun} &mdash; ${s.facility}</div></div>
<p style="margin:0 0 14px;font-size:14px;line-height:1.55">${t.intro}</p>
<p style="margin:0 0 4px;font-size:13px;font-family:${MONO};color:#555">SHIFT: ${s.shift}${s.address ? `<br>LOCATION: ${s.address}` : ""}</p>
<p style="margin:16px 0"><a href="${s.url}" style="display:inline-block;background:${t.brand.button};color:#ffffff;padding:11px 24px;text-decoration:none;font-size:14px">${t.button}</a></p>
<p style="margin:0 0 4px;font-size:13px;font-family:${MONO};color:#555">STATUS OPTIONS:</p>
<p style="margin:0 0 18px;font-size:13px"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;/&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}
<p style="margin:0;font-size:11px;color:#888;border-top:1px solid #ddd;padding-top:10px">${t.footer} &mdash; ${s.replyTo}</p>
</div>`);
  },

  // 5 ── minimal: one sentence and a link. Almost no styling.
  minimal: (t, s) => doc(
    `margin:0;padding:44px 22px;background:#ffffff;font-family:${t.brand.font};color:#333;font-size:16px;line-height:1.6`,
    `<div style="max-width:480px;margin:0 auto">
<p style="margin:0 0 20px">${t.greeting}</p>
<p style="margin:0 0 26px">${t.intro}</p>
<p style="margin:0 0 30px"><a href="${s.url}" style="color:${t.brand.color};font-weight:bold">${t.button} &rarr;</a></p>
<p style="margin:0;font-size:13px;color:#999">${s.date} &middot; ${s.facility} &middot; ${s.shift}</p>
<p style="margin:14px 0 0;font-size:12px;color:#bbb"><a href="${s.lateUrl}" style="color:#999">${t.lateLabel}</a> &middot; <a href="${s.absentUrl}" style="color:#999">${t.absentLabel}</a></p>
${unavail(t, s)}
</div>`),

  // 6 ── banner: large full-width colour banner, oversized headline, one big
  //      button, little text.
  banner: (t, s) => doc(
    `margin:0;padding:0;background:#f0f0f0;font-family:${t.brand.font};color:#222`,
    `<div style="max-width:600px;margin:0 auto;background:#ffffff">
<div style="background:${t.brand.color};color:#ffffff;padding:46px 28px;text-align:center">
<div style="font-size:13px;letter-spacing:3px;text-transform:uppercase;opacity:.85">${s.llc}</div>
<div style="font-size:30px;font-weight:800;margin-top:10px;line-height:1.15">${t.docNoun}</div></div>
<div style="padding:30px 28px 34px;text-align:center">
<p style="margin:0 0 8px;font-size:17px">${t.greeting}</p>
<p style="margin:0 0 24px;font-size:15px;color:#555">${t.intro}</p>
<a href="${s.url}" style="display:inline-block;background:${t.brand.button};color:#ffffff;padding:18px 42px;font-size:18px;font-weight:800;text-decoration:none;border-radius:6px">${t.button}</a>
<p style="margin:24px 0 0;font-size:14px;color:#888">${s.date} &middot; ${s.facility}<br>${s.shift}</p>
<p style="margin:18px 0 0;font-size:14px"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}</div>
<div style="background:#fafafa;padding:16px 28px;text-align:center;font-size:11px;color:#999">${t.footer} &middot; ${s.replyTo}</div>
</div>`),

  // 7 ── split: two-column details (label left, value right), brand summary bar.
  split: (t, s) => {
    const row = (label: string, val: string) =>
      `<tr><td style="padding:11px 0;color:#8a97a0;border-bottom:1px solid #eef1f3">${label}</td><td align="right" style="padding:11px 0;font-weight:600;border-bottom:1px solid #eef1f3">${val}</td></tr>`;
    return doc(
      `margin:0;padding:24px 12px;background:#eef1f3;font-family:${t.brand.font};color:#233`,
      `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d5dbe0">
<div style="padding:20px 24px;border-bottom:3px solid ${t.brand.color}">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#8a97a0">${t.docNoun}</div></div>
<div style="padding:20px 24px">
<p style="margin:0 0 6px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 18px;font-size:14px;color:#556;line-height:1.55">${t.intro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${row(CAP.facility, s.facility)}${s.address ? row(CAP.address, s.address) : ""}${row(CAP.date, s.date)}${row(CAP.shift, s.shift)}
</table></div>
<div style="background:${t.brand.color};padding:18px 24px;text-align:center">
<a href="${s.url}" style="display:inline-block;background:#ffffff;color:${t.brand.color};padding:13px 32px;font-weight:700;text-decoration:none;font-size:15px">${t.button}</a></div>
<div style="padding:14px 24px;text-align:center;font-size:13px">
<a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;&middot;&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></div>
${unavail(t, s)}
<div style="padding:0 24px 18px;font-size:11px;color:#99a3ab;text-align:center">${t.footer} &middot; ${s.replyTo}</div>
</div>`);
  },

  // 8 ── checklist: body is a checklist of what to confirm, each line marked.
  checklist: (t, s) => {
    const item = (label: string, val: string) =>
      `<tr><td width="28" valign="top" style="padding:7px 0"><div style="width:14px;height:14px;border:2px solid ${t.brand.color};border-radius:3px"></div></td><td style="padding:7px 0"><span style="color:#8a8474">${label}:</span> <strong>${val}</strong></td></tr>`;
    return doc(
      `margin:0;padding:24px 12px;background:#f6f5f1;font-family:${t.brand.font};color:#2a2a2a`,
      `<div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e2ded2;padding:26px 28px">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#9a9484;margin-bottom:14px">${t.docNoun}</div>
<p style="margin:0 0 6px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 6px;font-size:14px;line-height:1.55">${t.intro}</p>
<p style="margin:0 0 12px;font-size:13px;color:#8a8474">Please check that these are right:</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">
${item(CAP.facility, s.facility)}${s.address ? item(CAP.address, s.address) : ""}${item(CAP.date, s.date)}${item(CAP.shift, s.shift)}
</table>
<div style="margin:20px 0 0"><a href="${s.url}" style="display:block;text-align:center;background:${t.brand.button};color:#ffffff;padding:14px;text-decoration:none;font-weight:700;font-size:15px;border-radius:6px">${t.button}</a></div>
<p style="margin:16px 0 0;font-size:13px;text-align:center"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;&middot;&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}
<p style="margin:16px 0 0;font-size:11px;color:#9a9484">${t.footer} &middot; ${s.replyTo}</p>
</div>`);
  },

  // 9 ── card: the existing rounded-card layout. Kept for Loving Legacy.
  card: (t, s) => doc(
    `margin:0;background:#EDEAE3;padding:24px 12px;font-family:${t.brand.font};color:#16302C`,
    `<div style="max-width:430px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${t.brand.color};color:#FFFFFF;padding:16px 20px">
<div style="font-family:${t.brand.font};font-size:20px;font-weight:700;letter-spacing:.2px">${s.llc}</div>
<div style="font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;opacity:.85;margin-top:2px">${t.docNoun}</div></div>
<div style="padding:20px">
<p style="margin:0 0 6px;font-size:15.5px">${t.greeting}</p>
<p style="margin:0 0 18px;font-size:14px;color:#16302C;line-height:1.5">${t.intro}</p>
<div style="border:1px solid #E4E0D7;border-radius:12px;padding:12px 14px;margin-bottom:20px;font-size:13.5px">
<div style="color:#6E6759">${CAP.facility}</div><div style="font-weight:600">${s.facility}</div>${s.address ? `<div style="font-size:12px;color:#6E6759;margin:-4px 0 8px">${s.address}</div>` : ""}
<div style="color:#6E6759">${CAP.date}</div><div style="font-weight:600;margin-bottom:8px">${s.date}</div>
<div style="color:#6E6759">${CAP.shift}</div><div style="font-family:${t.brand.font};font-size:18px;font-weight:700">${s.shift}</div></div>
<a href="${s.url}" style="display:block;text-align:center;background:${t.brand.button};color:#ffffff;text-decoration:none;padding:16px;border-radius:10px;font-weight:700;font-size:16px">${t.button}</a>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px"><tr>
<td width="50%" style="padding-right:6px" valign="top"><a href="${s.lateUrl}" style="display:block;text-align:center;background:#FBFAF7;color:#9A6B22;text-decoration:none;padding:12px 6px;border-radius:9px;font-weight:600;font-size:13.5px;border:1.5px solid #C79A45">${t.lateLabel}</a></td>
<td width="50%" style="padding-left:6px" valign="top"><a href="${s.absentUrl}" style="display:block;text-align:center;background:#FBFAF7;color:#A63D3D;text-decoration:none;padding:12px 6px;border-radius:9px;font-weight:600;font-size:13.5px;border:1.5px solid #D89191">${t.absentLabel}</a></td>
</tr></table>
${unavail(t, s)}
<p style="margin:18px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">${t.footer}</p>
<p style="margin:12px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">Questions? Email ${s.replyTo}</p>
</div></div>`),

  // 10 ── receipt: narrow column, monospace figures, dashed rules, till feel.
  receipt: (t, s) => {
    const dash = `<div style="border-top:1px dashed #999;margin:14px 0"></div>`;
    const line = (label: string, val: string) =>
      `<tr><td style="padding:2px 0;color:#666">${label}</td><td align="right" style="padding:2px 0">${val}</td></tr>`;
    return doc(
      `margin:0;padding:20px 12px;background:#e9e9e4;font-family:${t.brand.font};color:#222`,
      `<div style="max-width:360px;margin:0 auto;background:#ffffff;padding:22px 22px 26px;border:1px solid #ccc">
<div style="text-align:center;font-family:${MONO}">
<div style="font-size:15px;font-weight:bold;letter-spacing:1px">${s.llc}</div>
<div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:2px">${t.docNoun}</div></div>
${dash}
<p style="margin:0 0 10px;font-size:13px;font-family:${MONO}">${t.greeting}</p>
<p style="margin:0 0 12px;font-size:13px;line-height:1.5">${t.intro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${MONO};font-size:12.5px">
${line("FACILITY", s.facility)}${s.address ? line("ADDR", s.address) : ""}${line("DATE", s.date)}${line("SHIFT", s.shift)}
</table>
${dash}
<a href="${s.url}" style="display:block;text-align:center;background:${t.brand.button};color:#ffffff;padding:12px;text-decoration:none;font-family:${MONO};font-size:13px;letter-spacing:1px">${t.button}</a>
<p style="margin:12px 0 0;text-align:center;font-size:12px"><a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> // <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a></p>
${unavail(t, s)}
${dash}
<p style="margin:0;font-size:10.5px;color:#888;text-align:center;font-family:${MONO}">${t.footer}<br>${s.replyTo}</p>
</div>`);
  },

  // 11 ── tiles: detail tiles in a grid (table cells) above the action.
  tiles: (t, s) => {
    const tile = (cap: string, val: string, colspan = 1) =>
      `<td${colspan > 1 ? ` colspan="${colspan}"` : ` width="50%"`} style="background:#faf5f3;border:1px solid #eaddd7;border-radius:8px;padding:12px 14px;vertical-align:top">
<div style="font-size:10.5px;letter-spacing:1.5px;text-transform:uppercase;color:#b09a90">${cap}</div>
<div style="font-size:15px;font-weight:700;margin-top:3px">${val}</div></td>`;
    return doc(
      `margin:0;padding:24px 12px;background:#f3ece9;font-family:${t.brand.font};color:#2b2b2b`,
      `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6d9d3;border-radius:8px;overflow:hidden">
<div style="padding:20px 24px 4px">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#b09a90">${t.docNoun}</div>
<p style="margin:14px 0 4px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 4px;font-size:14px;color:#6a5f5a;line-height:1.5">${t.intro}</p></div>
<div style="padding:4px 16px 2px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:8px">
<tr>${tile(CAP.date, s.date)}${tile(CAP.shift, s.shift)}</tr>
<tr>${tile(CAP.facility, s.facility + (s.address ? `<div style="font-size:12px;font-weight:400;color:#8a7c76;margin-top:2px">${s.address}</div>` : ""), 2)}</tr>
</table></div>
<div style="padding:8px 24px 4px">
<a href="${s.url}" style="display:block;text-align:center;background:${t.brand.button};color:#ffffff;padding:14px;text-decoration:none;font-weight:700;border-radius:8px;font-size:15px">${t.button}</a></div>
<div style="padding:12px 24px 20px;text-align:center;font-size:13px">
<a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a> &nbsp;&middot;&nbsp; <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a>
${unavail(t, s)}
<p style="margin:12px 0 0;font-size:11px;color:#b09a90">${t.footer} &middot; ${s.replyTo}</p></div>
</div>`);
  },

  // 12 ── letter: full prose letter — sentences, not fields. Conversational.
  letter: (t, s) => doc(
    `margin:0;padding:28px 16px;background:#efedf3;font-family:${t.brand.font};color:#2a2735`,
    `<div style="max-width:580px;margin:0 auto;background:#ffffff;padding:36px 40px;border-top:4px solid ${t.brand.color}">
<p style="margin:0 0 18px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7">${t.intro}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7">Your shift at ${s.facility} is on ${s.date}, ${s.shift}. When you have a moment, follow the link below to record what you actually worked and sign off.</p>
<p style="margin:0 0 22px"><a href="${s.url}" style="color:${t.brand.color};font-weight:700;font-size:15px">${t.button} &rarr;</a></p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7">If something comes up and you'll be late, or you can't make it in at all, you can let us know here: <a href="${s.lateUrl}" style="color:${t.brand.color}">${t.lateLabel}</a>, or <a href="${s.absentUrl}" style="color:${t.brand.color}">${t.absentLabel}</a>.</p>
${unavail(t, s)}
<p style="margin:22px 0 4px;font-size:15px">Warmly,</p>
<p style="margin:0;font-size:15px;color:${t.brand.color}">${s.llc}</p>
<p style="margin:20px 0 0;font-size:12px;color:#8a869a">${t.footer} Questions? ${s.replyTo}</p>
</div>`),
};

// ════════════════════════════════════════════════════════════════════════════
// RECEIPT VARIANTS — same visual language, confirmation content.
// ════════════════════════════════════════════════════════════════════════════
type ReceiptFn = (t: Fields, s: ReceiptStruct) => string;

// helper: break list as "label out – in" tuples for a given renderer style
const brkPairs = (s: ReceiptStruct) => s.breaks.map((b, i) => ({ n: i + 1, out: b.out, in: b.in }));

const receiptVariants: Record<string, ReceiptFn> = {
  // 1 ── plaintext receipt
  plaintext: (t, s) => {
    const brk = brkPairs(s).map((b) => `<p style="margin:0 0 3px">${CAP.break} ${b.n}: ${b.out} – ${b.in}</p>`).join("");
    return doc(
      `margin:0;padding:22px 18px;background:#ffffff;font-family:${t.brand.font};color:#222;font-size:15px;line-height:1.55`,
      `<div style="max-width:560px;margin:0 auto">
<p style="margin:0 0 14px">${t.greeting}</p>
<p style="margin:0 0 16px">${t.receiptIntro}</p>
<p style="margin:0 0 3px">Where: ${s.facility}${s.address ? ", " + s.address : ""}</p>
<p style="margin:0 0 3px">When: ${s.date}</p>
<p style="margin:0 0 3px">Shift: ${s.shift}</p>
${brk}
${s.note ? `<p style="margin:12px 0 3px;color:#555">${CAP.note}: ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:12px 0 3px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:14px 0 3px">Signed by ${s.signature} on ${s.signedAt}.</p>
<p style="margin:14px 0 16px">Something look wrong? <a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a>.</p>
<p style="margin:0;color:#777;font-size:13px">${t.footer}</p>
<p style="margin:8px 0 0;color:#777;font-size:13px">Reply any time with questions (${s.replyTo}).</p>
</div>`);
  },

  // 2 ── letterhead receipt
  letterhead: (t, s) => {
    const brk = brkPairs(s).map((b) => `<p style="margin:0 0 4px;font-size:14px"><strong>${CAP.break} ${b.n}:</strong> ${b.out} – ${b.in}</p>`).join("");
    return doc(
      `margin:0;padding:24px 12px;background:#f4f2ec;font-family:${t.brand.font};color:#1c1c1c`,
      `<div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px 40px;border:1px solid #ddd">
<div style="text-align:center">
<div style="font-size:24px;letter-spacing:1px;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#888;margin-top:5px">${t.docNoun}</div></div>
<hr style="border:none;border-top:2px solid ${t.brand.color};margin:16px 0 24px">
<p style="margin:0 0 16px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 22px;font-size:15px;line-height:1.65">${t.receiptIntro}</p>
<p style="margin:0 0 6px;font-size:14px"><strong>${CAP.facility}:</strong> ${s.facility}${s.address ? "<br>" + s.address : ""}</p>
<p style="margin:0 0 6px;font-size:14px"><strong>${CAP.date}:</strong> ${s.date}</p>
<p style="margin:0 0 10px;font-size:14px"><strong>${CAP.shift}:</strong> ${s.shift}</p>
${brk}
${s.note ? `<p style="margin:12px 0 0;font-size:14px"><strong>${CAP.note}:</strong> ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:12px 0 0;font-size:13px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<hr style="border:none;border-top:1px solid #ddd;margin:22px 0 14px">
<p style="margin:0;font-size:13px;color:#666">${CAP.signed}:</p>
<p style="margin:3px 0 0;font-size:18px;color:${t.brand.color}">${s.signature}</p>
<p style="margin:2px 0 0;font-size:12px;color:#999">${s.signedAt}</p>
<p style="margin:18px 0 0;font-size:13px"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a></p>
<p style="margin:14px 0 0;font-size:12px;color:#999">${t.footer} Questions? ${s.replyTo}</p>
</div>`);
  },

  // 3 ── table receipt
  table: (t, s) => {
    const cell = (a: string, b: string) => `<tr><td style="padding:6px 8px;border:1px solid #ccc">${a}</td><td style="padding:6px 8px;border:1px solid #ccc">${b}</td></tr>`;
    const brk = brkPairs(s).map((b) => cell(`${CAP.break} ${b.n}`, `${b.out} – ${b.in}`)).join("");
    return doc(
      `margin:0;padding:16px 8px;background:#ffffff;font-family:${t.brand.font};color:#111;font-size:13px`,
      `<div style="max-width:520px;margin:0 auto">
<div style="font-size:15px;font-weight:bold;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;color:#666;margin-bottom:10px">${t.docNoun}</div>
<p style="margin:0 0 6px">${t.greeting}</p>
<p style="margin:0 0 12px">${t.receiptIntro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #999;font-size:12.5px">
<tr style="background:${t.brand.color};color:#ffffff"><th align="left" style="padding:6px 8px;border:1px solid #999">Field</th><th align="left" style="padding:6px 8px;border:1px solid #999">Submitted</th></tr>
${cell(CAP.facility, s.facility)}${s.address ? cell(CAP.address, s.address) : ""}${cell(CAP.date, s.date)}${cell(CAP.shift, s.shift)}${brk}${cell(CAP.signed, s.signature + " · " + s.signedAt)}
</table>
${s.note ? `<p style="margin:10px 0 0;font-size:12px"><strong>${CAP.note}:</strong> ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:8px 0 0;font-size:12px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:10px 0 0;font-size:12px"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a></p>
<p style="margin:10px 0 0;font-size:11px;color:#777">${t.footer} &middot; ${s.replyTo}</p>
</div>`);
  },

  // 4 ── memo receipt
  memo: (t, s) => {
    const toVal = t.greeting.replace(/^\s*(to|dear|hi|hello|hey)[:,]?\s*/i, "").trim() || s.first;
    const brk = brkPairs(s).map((b) => `<div>BREAK ${b.n}: ${b.out} – ${b.in}</div>`).join("");
    return doc(
      `margin:0;padding:20px 12px;background:#fbfbf7;font-family:${t.brand.font};color:#1a1a1a`,
      `<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #cfcfcf;padding:24px">
<div style="font-family:${MONO};font-size:12px;color:#333;border-bottom:2px solid #333;padding-bottom:12px;margin-bottom:18px">
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">TO:</span> ${toVal}</div>
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">FROM:</span> ${s.llc}</div>
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">DATE:</span> ${s.date}</div>
<div><span style="display:inline-block;width:64px;color:#888">RE:</span> ${t.docNoun} received</div></div>
<p style="margin:0 0 14px;font-size:14px;line-height:1.55">${t.receiptIntro}</p>
<div style="font-family:${MONO};font-size:12.5px;color:#555;margin-bottom:12px">
<div>FACILITY: ${s.facility}</div>${s.address ? `<div>LOCATION: ${s.address}</div>` : ""}<div>SHIFT: ${s.shift}</div>${brk}<div>SIGNED: ${s.signature} @ ${s.signedAt}</div></div>
${s.note ? `<p style="margin:0 0 10px;font-size:13px"><span style="font-family:${MONO};color:#888">NOTE:</span> ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:0 0 10px;font-size:12.5px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:0 0 16px;font-size:13px"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a></p>
<p style="margin:0;font-size:11px;color:#888;border-top:1px solid #ddd;padding-top:10px">${t.footer} &mdash; ${s.replyTo}</p>
</div>`);
  },

  // 5 ── minimal receipt
  minimal: (t, s) => doc(
    `margin:0;padding:44px 22px;background:#ffffff;font-family:${t.brand.font};color:#333;font-size:16px;line-height:1.6`,
    `<div style="max-width:480px;margin:0 auto">
<p style="margin:0 0 20px">${t.greeting}</p>
<p style="margin:0 0 26px">${t.receiptIntro}</p>
<p style="margin:0;font-size:13px;color:#999">${s.date} &middot; ${s.facility} &middot; ${s.shift}</p>
<p style="margin:6px 0 0;font-size:13px;color:#999">Signed ${s.signature} &middot; ${s.signedAt}</p>
${!s.sleepOk ? `<p style="margin:12px 0 0;font-size:12px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:24px 0 0;font-size:13px"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct} &rarr;</a></p>
</div>`),

  // 6 ── banner receipt
  banner: (t, s) => {
    const brk = brkPairs(s).map((b) => `${b.out} – ${b.in}`).join(" · ");
    return doc(
      `margin:0;padding:0;background:#f0f0f0;font-family:${t.brand.font};color:#222`,
      `<div style="max-width:600px;margin:0 auto;background:#ffffff">
<div style="background:${t.brand.color};color:#ffffff;padding:46px 28px;text-align:center">
<div style="font-size:13px;letter-spacing:3px;text-transform:uppercase;opacity:.85">${s.llc}</div>
<div style="font-size:30px;font-weight:800;margin-top:10px;line-height:1.15">${t.docNoun} received</div></div>
<div style="padding:30px 28px 34px;text-align:center">
<p style="margin:0 0 8px;font-size:17px">${t.greeting}</p>
<p style="margin:0 0 22px;font-size:15px;color:#555">${t.receiptIntro}</p>
<p style="margin:0;font-size:14px;color:#888">${s.date} &middot; ${s.facility}<br>${s.shift}${brk ? "<br>" + brk : ""}</p>
<p style="margin:16px 0 0;font-size:15px;color:#333">Signed <strong>${s.signature}</strong><br><span style="font-size:12px;color:#999">${s.signedAt}</span></p>
${!s.sleepOk ? `<p style="margin:14px 0 0;font-size:13px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:20px 0 0;font-size:14px"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a></p></div>
<div style="background:#fafafa;padding:16px 28px;text-align:center;font-size:11px;color:#999">${t.footer} &middot; ${s.replyTo}</div>
</div>`);
  },

  // 7 ── split receipt
  split: (t, s) => {
    const row = (label: string, val: string) =>
      `<tr><td style="padding:11px 0;color:#8a97a0;border-bottom:1px solid #eef1f3">${label}</td><td align="right" style="padding:11px 0;font-weight:600;border-bottom:1px solid #eef1f3">${val}</td></tr>`;
    const brk = brkPairs(s).map((b) => row(`${CAP.break} ${b.n}`, `${b.out} – ${b.in}`)).join("");
    return doc(
      `margin:0;padding:24px 12px;background:#eef1f3;font-family:${t.brand.font};color:#233`,
      `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d5dbe0">
<div style="padding:20px 24px;border-bottom:3px solid ${t.brand.color}">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#8a97a0">${t.docNoun}</div></div>
<div style="padding:20px 24px">
<p style="margin:0 0 6px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 18px;font-size:14px;color:#556;line-height:1.55">${t.receiptIntro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">
${row(CAP.facility, s.facility)}${s.address ? row(CAP.address, s.address) : ""}${row(CAP.date, s.date)}${row(CAP.shift, s.shift)}${brk}${row(CAP.signed, s.signature)}${row("", s.signedAt)}
</table>
${s.note ? `<p style="margin:14px 0 0;font-size:13px;color:#556"><strong>${CAP.note}:</strong> ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:10px 0 0;font-size:13px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
</div>
<div style="padding:0 24px 18px;text-align:center"><a href="${s.correctionUrl}" style="color:${t.brand.color};font-size:13px">${CAP.correct}</a>
<p style="margin:10px 0 0;font-size:11px;color:#99a3ab">${t.footer} &middot; ${s.replyTo}</p></div>
</div>`);
  },

  // 8 ── checklist receipt (checked)
  checklist: (t, s) => {
    const item = (label: string, val: string) =>
      `<tr><td width="28" valign="top" style="padding:7px 0"><div style="width:14px;height:14px;border:2px solid ${t.brand.color};border-radius:3px;background:${t.brand.color};color:#ffffff;font-size:11px;line-height:14px;text-align:center">&#10003;</div></td><td style="padding:7px 0"><span style="color:#8a8474">${label}:</span> <strong>${val}</strong></td></tr>`;
    const brk = brkPairs(s).map((b) => item(`${CAP.break} ${b.n}`, `${b.out} – ${b.in}`)).join("");
    return doc(
      `margin:0;padding:24px 12px;background:#f6f5f1;font-family:${t.brand.font};color:#2a2a2a`,
      `<div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e2ded2;padding:26px 28px">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#9a9484;margin-bottom:14px">${t.docNoun}</div>
<p style="margin:0 0 6px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.55">${t.receiptIntro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">
${item(CAP.facility, s.facility)}${s.address ? item(CAP.address, s.address) : ""}${item(CAP.date, s.date)}${item(CAP.shift, s.shift)}${brk}${item(CAP.signed, s.signature + " · " + s.signedAt)}
</table>
${s.note ? `<p style="margin:14px 0 0;font-size:13px"><span style="color:#8a8474">${CAP.note}:</span> ${s.note}</p>` : ""}
${!s.sleepOk ? `<p style="margin:12px 0 0;font-size:13px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
<p style="margin:18px 0 0;font-size:13px;text-align:center"><a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a></p>
<p style="margin:14px 0 0;font-size:11px;color:#9a9484">${t.footer} &middot; ${s.replyTo}</p>
</div>`);
  },

  // 9 ── card receipt (existing look)
  card: (t, s) => {
    const brk = brkPairs(s).map((b) => `<tr><td style="color:#6E6759;padding:4px 0;font-size:13px">${CAP.break} ${b.n}</td><td style="text-align:right;padding:4px 0;font-size:13px;font-weight:600">${b.out} – ${b.in}</td></tr>`).join("");
    return doc(
      `margin:0;background:#EDEAE3;padding:24px 12px;font-family:${t.brand.font};color:#16302C`,
      `<div style="max-width:430px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${t.brand.color};color:#FFF;padding:16px 20px">
<div style="font-family:${t.brand.font};font-size:20px;font-weight:700">${s.llc}</div>
<div style="font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;opacity:.85;margin-top:2px">${t.docNoun}</div></div>
<div style="padding:20px">
<p style="margin:0 0 6px;font-size:15.5px">${t.greeting}</p>
<p style="margin:0 0 18px;font-size:14px;line-height:1.5">${t.receiptIntro}</p>
<div style="border:1px solid #E4E0D7;border-radius:12px;padding:12px 14px;margin-bottom:16px;font-size:13.5px">
<div style="color:#6E6759">${CAP.facility}</div><div style="font-weight:600">${s.facility}</div>${s.address ? `<div style="font-size:12px;color:#6E6759;margin:-4px 0 8px">${s.address}</div>` : ""}
<div style="color:#6E6759">${CAP.date}</div><div style="font-weight:600;margin-bottom:8px">${s.date}</div>
<div style="color:#6E6759">${CAP.shift}</div><div style="font-family:${t.brand.font};font-size:18px;font-weight:700;margin-bottom:10px">${s.shift}</div>
<table role="presentation" width="100%" style="border-top:1px solid #E4E0D7">${brk}</table></div>
${!s.sleepOk ? `<div style="background:#FBF3E4;border:1px solid #E3CFA3;border-radius:10px;padding:10px 12px;margin-bottom:16px;font-size:12.5px;color:#7A5518">${SLEEP_NOTE}</div>` : ""}
${s.note ? `<div style="border:1px solid #E4E0D7;border-radius:10px;padding:10px 12px;margin-bottom:16px"><div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#6E6759;margin-bottom:4px">${CAP.note}</div><div style="font-size:13px">${s.note}</div></div>` : ""}
<div style="border:1px solid #E4E0D7;border-radius:12px;padding:12px 14px;margin-bottom:18px">
<div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#6E6759;margin-bottom:6px">${CAP.signed}</div>
<div style="font-family:${t.brand.font};font-size:19px;color:${t.brand.color}">${s.signature}</div>
<div style="font-size:12px;color:#6E6759;margin-top:4px">${s.signedAt}</div></div>
<a href="${s.correctionUrl}" style="display:block;text-align:center;background:#FBFAF7;color:#9A6B22;text-decoration:none;padding:13px;border-radius:10px;font-weight:600;font-size:14px;border:1.5px solid #C79A45">${CAP.correct}</a>
<p style="margin:16px 0 0;font-size:11.5px;color:#6E6759;line-height:1.55">${t.footer} Questions? Email ${s.replyTo}</p>
</div></div>`);
  },

  // 10 ── receipt receipt (till)
  receipt: (t, s) => {
    const dash = `<div style="border-top:1px dashed #999;margin:14px 0"></div>`;
    const line = (label: string, val: string) => `<tr><td style="padding:2px 0;color:#666">${label}</td><td align="right" style="padding:2px 0">${val}</td></tr>`;
    const brk = brkPairs(s).map((b) => line(`BRK ${b.n}`, `${b.out} – ${b.in}`)).join("");
    return doc(
      `margin:0;padding:20px 12px;background:#e9e9e4;font-family:${t.brand.font};color:#222`,
      `<div style="max-width:360px;margin:0 auto;background:#ffffff;padding:22px 22px 26px;border:1px solid #ccc">
<div style="text-align:center;font-family:${MONO}">
<div style="font-size:15px;font-weight:bold;letter-spacing:1px">${s.llc}</div>
<div style="font-size:11px;color:#666;text-transform:uppercase;letter-spacing:2px">${t.docNoun}</div>
<div style="font-size:11px;color:#666;margin-top:2px">* * RECEIVED * *</div></div>
${dash}
<p style="margin:0 0 10px;font-size:13px;font-family:${MONO}">${t.greeting}</p>
<p style="margin:0 0 12px;font-size:13px;line-height:1.5">${t.receiptIntro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${MONO};font-size:12.5px">
${line("FACILITY", s.facility)}${s.address ? line("ADDR", s.address) : ""}${line("DATE", s.date)}${line("SHIFT", s.shift)}${brk}
</table>
${dash}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${MONO};font-size:12.5px">
${line("SIGNED", s.signature)}${line("AT", s.signedAt)}
</table>
${!s.sleepOk ? `<p style="margin:10px 0 0;font-size:11px;color:#7A5518;font-family:${MONO}">${SLEEP_NOTE}</p>` : ""}
${dash}
<a href="${s.correctionUrl}" style="display:block;text-align:center;color:${t.brand.color};text-decoration:none;font-family:${MONO};font-size:12px">[ ${CAP.correct} ]</a>
${dash}
<p style="margin:0;font-size:10.5px;color:#888;text-align:center;font-family:${MONO}">${t.footer}<br>${s.replyTo}</p>
</div>`);
  },

  // 11 ── tiles receipt
  tiles: (t, s) => {
    const tile = (cap: string, val: string, colspan = 1) =>
      `<td${colspan > 1 ? ` colspan="${colspan}"` : ` width="50%"`} style="background:#faf5f3;border:1px solid #eaddd7;border-radius:8px;padding:12px 14px;vertical-align:top">
<div style="font-size:10.5px;letter-spacing:1.5px;text-transform:uppercase;color:#b09a90">${cap}</div>
<div style="font-size:15px;font-weight:700;margin-top:3px">${val}</div></td>`;
    const brk = brkPairs(s).map((b) => `${b.out} – ${b.in}`).join("<br>");
    return doc(
      `margin:0;padding:24px 12px;background:#f3ece9;font-family:${t.brand.font};color:#2b2b2b`,
      `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6d9d3;border-radius:8px;overflow:hidden">
<div style="padding:20px 24px 4px">
<div style="font-size:18px;font-weight:700;color:${t.brand.color}">${s.llc}</div>
<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#b09a90">${t.docNoun}</div>
<p style="margin:14px 0 4px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 4px;font-size:14px;color:#6a5f5a;line-height:1.5">${t.receiptIntro}</p></div>
<div style="padding:4px 16px 2px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:8px">
<tr>${tile(CAP.date, s.date)}${tile(CAP.shift, s.shift)}</tr>
<tr>${tile(CAP.facility, s.facility + (s.address ? `<div style="font-size:12px;font-weight:400;color:#8a7c76;margin-top:2px">${s.address}</div>` : ""), 2)}</tr>
<tr>${tile(CAP.break, brk || "—")}${tile(CAP.signed, s.signature + `<div style="font-size:12px;font-weight:400;color:#8a7c76;margin-top:2px">${s.signedAt}</div>`)}</tr>
</table></div>
${!s.sleepOk ? `<p style="margin:0 24px;font-size:13px;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
${s.note ? `<p style="margin:6px 24px 0;font-size:13px;color:#6a5f5a"><strong>${CAP.note}:</strong> ${s.note}</p>` : ""}
<div style="padding:12px 24px 20px;text-align:center;font-size:13px">
<a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct}</a>
<p style="margin:12px 0 0;font-size:11px;color:#b09a90">${t.footer} &middot; ${s.replyTo}</p></div>
</div>`);
  },

  // 12 ── letter receipt
  letter: (t, s) => {
    const brk = brkPairs(s).length
      ? " Your breaks were recorded as " + brkPairs(s).map((b) => `${b.out}–${b.in}`).join(", ") + "."
      : "";
    return doc(
      `margin:0;padding:28px 16px;background:#efedf3;font-family:${t.brand.font};color:#2a2735`,
      `<div style="max-width:580px;margin:0 auto;background:#ffffff;padding:36px 40px;border-top:4px solid ${t.brand.color}">
<p style="margin:0 0 18px;font-size:15px">${t.greeting}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7">${t.receiptIntro}</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.7">For your records: this was for ${s.facility} on ${s.date}, ${s.shift}.${brk} You signed it as ${s.signature} on ${s.signedAt}.</p>
${!s.sleepOk ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.7;color:#7A5518">${SLEEP_NOTE}</p>` : ""}
${s.note ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.7">You added a note: “${s.note}”.</p>` : ""}
<p style="margin:0 0 22px;font-size:15px;line-height:1.7">If anything above isn't right, you can <a href="${s.correctionUrl}" style="color:${t.brand.color}">${CAP.correct.toLowerCase()}</a> and we'll take a look.</p>
<p style="margin:22px 0 4px;font-size:15px">Warmly,</p>
<p style="margin:0;font-size:15px;color:${t.brand.color}">${s.llc}</p>
<p style="margin:20px 0 0;font-size:12px;color:#8a869a">${t.footer} Questions? ${s.replyTo}</p>
</div>`);
  },
};

// ════════════════════════════════════════════════════════════════════════════
// PUBLIC ENTRY POINTS
// ════════════════════════════════════════════════════════════════════════════

export interface LinkEmailInput {
  sender: Sender;
  first: string;
  facility: string;
  address: string;
  dateLabel: string;
  shiftLabel: string;
  url: string;
  replyTo: string;
}

export function renderLinkEmail(i: LinkEmailInput): { subject: string; html: string } {
  const t = resolveFields(i.sender, i.first, i.dateLabel);
  const url = esc(i.url);
  const s: LinkStruct = {
    llc: esc(i.sender.display_name),
    first: esc(i.first),
    facility: esc(i.facility),
    address: esc(i.address),
    date: esc(i.dateLabel),
    shift: esc(i.shiftLabel),
    url,
    lateUrl: url + "?a=late",
    absentUrl: url + "?a=absent",
    unavailUrl: unavailHref(url),
    replyTo: esc(i.replyTo),
  };
  const fn = linkVariants[t.variant] ?? linkVariants.card;
  return { subject: t.subjectLink, html: fn(t, s) };
}

export interface ReceiptEmailInput {
  sender: Sender;
  first: string;
  facility: string;
  address: string;
  dateLabel: string;
  shiftLabel: string;
  signature: string;
  signedAt: string;
  breaks: Brk[];
  note: string | null;
  sleepOk: boolean;
  correctionUrl: string;
  replyTo: string;
}

export function renderReceiptEmail(i: ReceiptEmailInput): { subject: string; html: string } {
  const t = resolveFields(i.sender, i.first, i.dateLabel);
  const s: ReceiptStruct = {
    llc: esc(i.sender.display_name),
    first: esc(i.first),
    facility: esc(i.facility),
    address: esc(i.address),
    date: esc(i.dateLabel),
    shift: esc(i.shiftLabel),
    signature: esc(i.signature),
    signedAt: esc(i.signedAt),
    breaks: (i.breaks ?? []).map((b) => ({ out: esc(b.out), in: esc(b.in) })),
    note: i.note ? esc(i.note) : "",
    sleepOk: i.sleepOk,
    correctionUrl: esc(i.correctionUrl),
    replyTo: esc(i.replyTo),
  };
  const fn = receiptVariants[t.variant] ?? receiptVariants.card;
  return { subject: t.subjectReceipt, html: fn(t, s) };
}

// Exposed for tooling / preview generation.
export const VARIANT_KEYS = Object.keys(linkVariants);
