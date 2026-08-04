// ============================================================================
// unavailabilityEmails.ts — the THREE emails that close the unavailability loop.
//
// A caregiver gives notice through their link, it lands in /unavailability, and
// the office acknowledges it or flags a coverage conflict. Until this module
// existed nothing was ever sent back: the only way a caregiver could learn the
// outcome was to reopen their link and notice a status had changed, which
// nobody does. The conflict case is the dangerous one — the office says "we
// can't cover that day", the caregiver never hears, assumes it's settled, and
// doesn't show up. That is an uncovered home.
//
//   1. confirmation  — sent by the timesheet-portal edge function the moment a
//                      notice is submitted. "We've noted it."
//   2. acknowledged  — sent by the CRM queue when the office acknowledges.
//                      Short and final.
//   3. conflict      — sent by the CRM queue when the office flags a coverage
//                      conflict. Must be unmistakably NOT an acknowledgement,
//                      starting with the subject line.
//
// ── WHY THIS MODULE IS SHARED ───────────────────────────────────────────────
// The confirmation is sent from Deno (supabase/functions/timesheet-portal); the
// two decision emails are sent from the browser bundle
// (src/lib/unavailabilityNotify.js) through the crmSendMessage function. Both
// import THIS file. It is deliberately pure TypeScript — no Deno globals, no
// npm: specifiers, no imports at all — precisely so one copy of the wording can
// serve both sides. The alternative (a copy per side) is how this feature has
// already failed twice; a conflict email that says one thing in one place and
// another somewhere else is exactly the defect that gets a home uncovered.
//
// ── VOCABULARY — NON-NEGOTIABLE ─────────────────────────────────────────────
// These go to 1099 contractors. The words "time off", "PTO", "leave",
// "vacation", "sick day", "request", "approved", "denied" and "granted" must
// NEVER appear in caregiver-facing copy: that vocabulary is a worker-
// classification signal under California's ABC test (same reason "timesheet"
// was removed). We say: unavailable, can't work, noted, acknowledged, conflict,
// we'll staff around it. See src/lib/unavailability.js for the full rule, and
// src/lib/__tests__/unavailabilityEmails.test.js, which renders every email for
// two different LLCs and fails on any banned word.
//
// There is deliberately NO per-LLC email_copy key for any of this. Per-LLC copy
// is how the banned wording would come back.
//
// ── IDENTITY — THE LLC'S OWN, NEVER THE PARENT ──────────────────────────────
// The twelve LLCs are presented to contractors as unrelated employers. Every
// from_address / display_name / reply_to / brand_* value here comes from that
// caregiver's OWN llc_sender row, resolved through their assigned facility →
// llc_id, exactly as the timecard-reject email does. The parent company appears
// nowhere in this file.
//
// ── EMAIL-CLIENT RULES (mirrors _shared/caregiverEmails.ts) ─────────────────
//   • table-based layout, inline styles only — no <style>, no flexbox/grid,
//     no external CSS, no web fonts, no images, no tracking pixels.
//   • legible at 360px wide.
// The outer chrome is chosen by the LLC's own `email_variant`, so these sit
// alongside the link/receipt emails that caregiver already gets from that home
// rather than reading as a bolt-on from somewhere else. Unknown/blank variants
// fall back to "card", the same fallback caregiverEmails.ts itself uses.
// ============================================================================

export type UnavailKind = "confirmation" | "acknowledged" | "conflict";

export interface UnavailSender {
  display_name?: string | null;
  email_variant?: string | null;
  brand_color?: string | null;
  brand_button?: string | null;
  brand_font?: string | null;
}

export interface UnavailEmailInput {
  sender: UnavailSender;
  /** Caregiver's first name. */
  first: string;
  /** Already-formatted dates, e.g. "Aug 12, 2026" or "Aug 12 – Aug 14, 2026". */
  datesLabel: string;
  /**
   * The office's note. OPTIONAL on an acknowledgement, REQUIRED on a conflict
   * (the queue enforces that at both layers) — it is the office's explanation
   * of the coverage problem and is reproduced verbatim.
   */
  officeNote?: string | null;
  /** confirmation only: the notice fell short of the 14-day expectation. */
  shortNotice?: boolean;
  /** Address the caregiver's reply reaches — the LLC's own reply_to. */
  replyTo?: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  /** Plain-text alternative, for clients that strip HTML. */
  text: string;
}

// ── COPY ────────────────────────────────────────────────────────────────────
// Every caregiver-visible sentence in all three emails lives here and nowhere
// else, so the vocabulary rule can be checked in one place.
export const COPY = {
  confirmation: {
    subject: (dates: string) => `We've noted your unavailable dates — ${dates}`,
    lead: (first: string, dates: string) =>
      `Thanks ${first} — we've noted that you can't work ${dates}. We'll staff around it.`,
    // Plain and non-scolding. It names the expectation without withdrawing
    // anything: the notice is already saved either way.
    short: `That's less than two weeks' notice, so we may not be able to cover it. We'll let you know.`,
    close: `You don't need to do anything else right now. We'll be in touch if the office needs to talk about these days.`,
  },
  acknowledged: {
    subject: (dates: string) => `Acknowledged — ${dates}`,
    greeting: (first: string) => `Hi ${first},`,
    lead: (dates: string) => `${dates} — that's noted. You're not on the schedule for those days.`,
    noteLabel: `From the office:`,
  },
  conflict: {
    // The subject is the whole safety mechanism: a caregiver skimming their
    // inbox must not mistake this for the acknowledgement above. "Acknowledged
    // — Aug 12" and "Coverage conflict — Aug 12 is not settled" cannot be
    // confused at a glance, which is the entire point.
    subject: (dates: string) => `Coverage conflict — ${dates} is not settled`,
    // Repeats the subject's two load-bearing words above the message, so the
    // signal survives a preview pane that shows the body and not the subject.
    eyebrow: `Coverage conflict — not settled`,
    lead: (first: string, dates: string) => `${first} — we have a problem covering ${dates}.`,
    noteLabel: `What the office says:`,
    close: (dates: string) =>
      `This is not settled. Please speak to your home director before ${dates}.`,
  },
} as const;

// ── escaping ────────────────────────────────────────────────────────────────
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
// The office note is free text a human typed; newlines are meaningful.
const escMultiline = (s: unknown) => esc(s).replace(/\r?\n/g, "<br>");

const MONO = "'Courier New',Courier,monospace";

interface Brand { color: string; button: string; font: string }

const brandOf = (sender: UnavailSender): Brand => ({
  color: sender?.brand_color || "#134C3F",
  button: sender?.brand_button || "#1F6F5C",
  font: sender?.brand_font || "Georgia, serif",
});

// ── per-variant chrome ──────────────────────────────────────────────────────
// The 12 layouts in caregiverEmails.ts differ mostly in their OUTER chrome:
// page background, container, header treatment, base type. These emails are
// short messages rather than data sheets, so instead of 12×3 bespoke layouts we
// describe that chrome as tokens and render one body through them. A caregiver
// at a "receipt" LLC still gets the narrow monospace till slip; a "banner" LLC
// still gets the big colour banner.
interface Chrome {
  bodyBg: string;
  bodyPad: string;
  max: string;
  /** Opening container markup (already includes any header). */
  open: (b: Brand, llc: string, heading: string) => string;
  /** Closing markup, given the same brand/LLC context as `open`. */
  close: (b: Brand, llc: string) => string;
  /** Base inline style applied to every paragraph in this variant. */
  text: string;
  muted: string;
  mono?: boolean;
}

// The small caps line above the message: "Unavailable dates" for the two calm
// emails, "Not settled — please read" for a conflict.
const eyebrowHtml = (heading: string, color: string, extra = "") =>
  `<div style="font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:${color};${extra}">${esc(heading)}</div>`;

const CHROME: Record<string, Chrome> = {
  // 1 ── plaintext: a typed personal email. No card, no header bar.
  plaintext: {
    bodyBg: "#ffffff", bodyPad: "22px 18px", max: "560px",
    open: (b, llc, h) => `<div style="max-width:560px;margin:0 auto">
${eyebrowHtml(h, b.color, "margin-bottom:12px")}`,
    close: (b, llc) => `<p style="margin:14px 0 0;font-size:13px;color:${b.color}">— ${esc(llc)}</p></div>`,
    text: `margin:0 0 14px;font-size:15px;line-height:1.55`,
    muted: "#555",
  },

  // 2 ── letterhead: formal, serif, centred company header, brand rule.
  letterhead: {
    bodyBg: "#f4f2ec", bodyPad: "24px 12px", max: "600px",
    open: (b, llc, h) => `<div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px 40px;border:1px solid #ddd">
<div style="text-align:center">
<div style="font-size:24px;letter-spacing:1px;color:${b.color}">${esc(llc)}</div>
${eyebrowHtml(h, "#888", "letter-spacing:3px;margin-top:5px")}</div>
<hr style="border:none;border-top:2px solid ${b.color};margin:16px 0 24px">`,
    close: () => `</div>`,
    text: `margin:0 0 18px;font-size:15px;line-height:1.65`,
    muted: "#666",
  },

  // 3 ── table: dense, utilitarian, small type.
  table: {
    bodyBg: "#ffffff", bodyPad: "16px 8px", max: "520px",
    open: (b, llc, h) => `<div style="max-width:520px;margin:0 auto">
<div style="font-size:15px;font-weight:bold;color:${b.color}">${esc(llc)}</div>
${eyebrowHtml(h, "#666", "letter-spacing:1px;margin-bottom:10px")}`,
    close: () => `</div>`,
    text: `margin:0 0 10px;font-size:13px;line-height:1.5`,
    muted: "#777",
  },

  // 4 ── memo: TO/FROM/RE header block, monospace labels.
  memo: {
    bodyBg: "#fbfbf7", bodyPad: "20px 12px", max: "600px",
    open: (b, llc, h) => `<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #cfcfcf;padding:24px">
<div style="font-family:${MONO};font-size:12px;color:#333;border-bottom:2px solid #333;padding-bottom:12px;margin-bottom:18px">
<div style="margin-bottom:4px"><span style="display:inline-block;width:64px;color:#888">FROM:</span> ${esc(llc)}</div>
<div><span style="display:inline-block;width:64px;color:#888">RE:</span> <span style="color:${b.color}">${esc(h)}</span></div></div>`,
    close: () => `</div>`,
    text: `margin:0 0 14px;font-size:14px;line-height:1.55`,
    muted: "#666",
  },

  // 5 ── minimal: almost no styling at all.
  minimal: {
    bodyBg: "#ffffff", bodyPad: "44px 22px", max: "480px",
    open: (b, llc, h) => `<div style="max-width:480px;margin:0 auto">
${eyebrowHtml(h, b.color, "margin-bottom:20px")}`,
    close: (b, llc) => `<p style="margin:24px 0 0;font-size:13px;color:${b.color}">— ${esc(llc)}</p></div>`,
    text: `margin:0 0 22px;font-size:16px;line-height:1.6`,
    muted: "#999",
  },

  // 6 ── banner: full-width colour banner, then the message.
  banner: {
    bodyBg: "#f0f0f0", bodyPad: "0", max: "600px",
    open: (b, llc, h) => `<div style="max-width:600px;margin:0 auto;background:#ffffff">
<div style="background:${b.color};color:#ffffff;padding:34px 28px;text-align:center">
<div style="font-size:13px;letter-spacing:3px;text-transform:uppercase;opacity:.85">${esc(llc)}</div>
<div style="font-size:24px;font-weight:800;margin-top:8px;line-height:1.2">${esc(h)}</div></div>
<div style="padding:28px">`,
    close: () => `</div></div>`,
    text: `margin:0 0 16px;font-size:15px;line-height:1.6`,
    muted: "#888",
  },

  // 7 ── split: brand-ruled header block, cool grey page.
  split: {
    bodyBg: "#eef1f3", bodyPad: "24px 12px", max: "560px",
    open: (b, llc, h) => `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d5dbe0">
<div style="padding:20px 24px;border-bottom:3px solid ${b.color}">
<div style="font-size:18px;font-weight:700;color:${b.color}">${esc(llc)}</div>
${eyebrowHtml(h, "#8a97a0", "letter-spacing:2px")}</div>
<div style="padding:20px 24px">`,
    close: () => `</div></div>`,
    text: `margin:0 0 16px;font-size:14px;line-height:1.55`,
    muted: "#8a97a0",
  },

  // 8 ── checklist: warm paper, bordered card.
  checklist: {
    bodyBg: "#f6f5f1", bodyPad: "24px 12px", max: "540px",
    open: (b, llc, h) => `<div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e2ded2;padding:26px 28px">
<div style="font-size:18px;font-weight:700;color:${b.color}">${esc(llc)}</div>
${eyebrowHtml(h, "#9a9484", "letter-spacing:2px;margin-bottom:14px")}`,
    close: () => `</div>`,
    text: `margin:0 0 14px;font-size:14px;line-height:1.55`,
    muted: "#8a8474",
  },

  // 9 ── card: the rounded-card house style. Also the fallback for any
  //      unknown/blank variant, exactly as in caregiverEmails.ts.
  card: {
    bodyBg: "#EDEAE3", bodyPad: "24px 12px", max: "430px",
    open: (b, llc, h) => `<div style="max-width:430px;margin:0 auto;background:#FBFAF7;border:1px solid #E4E0D7;border-radius:16px;overflow:hidden">
<div style="background:${b.color};color:#FFFFFF;padding:16px 20px">
<div style="font-size:20px;font-weight:700;letter-spacing:.2px">${esc(llc)}</div>
${eyebrowHtml(h, "#FFFFFF", "opacity:.85;margin-top:2px")}</div>
<div style="padding:20px">`,
    close: () => `</div></div>`,
    text: `margin:0 0 16px;font-size:14.5px;line-height:1.55`,
    muted: "#6E6759",
  },

  // 10 ── receipt: narrow till slip, monospace, dashed rules.
  receipt: {
    bodyBg: "#e9e9e4", bodyPad: "20px 12px", max: "360px",
    open: (b, llc, h) => `<div style="max-width:360px;margin:0 auto;background:#ffffff;padding:22px 22px 26px;border:1px solid #ccc">
<div style="text-align:center;font-family:${MONO}">
<div style="font-size:15px;font-weight:bold;letter-spacing:1px">${esc(llc)}</div>
${eyebrowHtml(h, b.color, `letter-spacing:2px;font-family:${MONO}`)}</div>
<div style="border-top:1px dashed #999;margin:14px 0"></div>`,
    close: () => `<div style="border-top:1px dashed #999;margin:14px 0"></div></div>`,
    text: `margin:0 0 12px;font-size:13px;line-height:1.5`,
    muted: "#666",
    mono: true,
  },

  // 11 ── tiles: soft rounded card, warm blush page.
  tiles: {
    bodyBg: "#f3ece9", bodyPad: "24px 12px", max: "560px",
    open: (b, llc, h) => `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6d9d3;border-radius:8px;overflow:hidden">
<div style="padding:20px 24px 4px">
<div style="font-size:18px;font-weight:700;color:${b.color}">${esc(llc)}</div>
${eyebrowHtml(h, "#b09a90", "letter-spacing:2px")}</div>
<div style="padding:12px 24px 20px">`,
    close: () => `</div></div>`,
    text: `margin:0 0 14px;font-size:14.5px;line-height:1.55`,
    muted: "#8a7c76",
  },

  // 12 ── letter: prose, generous leading, brand top rule.
  letter: {
    bodyBg: "#efedf3", bodyPad: "28px 16px", max: "580px",
    open: (b, llc, h) => `<div style="max-width:580px;margin:0 auto;background:#ffffff;padding:36px 40px;border-top:4px solid ${b.color}">
${eyebrowHtml(h, "#8a869a", "margin-bottom:18px")}`,
    close: (b, llc) => `<p style="margin:22px 0 0;font-size:15px;color:${b.color}">— ${esc(llc)}</p></div>`,
    text: `margin:0 0 16px;font-size:15px;line-height:1.7`,
    muted: "#8a869a",
  },
};

const chromeFor = (sender: UnavailSender): Chrome => {
  const v = (sender?.email_variant || "").trim();
  return CHROME[v] ?? CHROME.card;
};

const docShell = (bodyStyle: string, inner: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
  // overflow-wrap/word-break are inherited: they stop long unbroken tokens
  // (addresses, URLs) forcing horizontal scroll at 360px.
  `<body style="${bodyStyle};overflow-wrap:break-word;word-break:break-word">${inner}</body></html>`;

// The office's note, reproduced verbatim and CLEARLY ATTRIBUTED — a caregiver
// must never be left guessing whether a sentence is the system's or a person's.
// Rendered as a left-ruled callout in the LLC's own brand colour. Deliberately
// NOT red: a conflict is a coverage problem to talk about, not an alarm, and
// red-alarm styling on a 1099 contractor's inbox reads as discipline.
function noteBlock(label: string, note: string, c: Chrome, b: Brand): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px">
<tr><td style="border-left:3px solid ${b.color};padding:2px 0 2px 12px">
<div style="font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:${c.muted};margin-bottom:4px">${esc(label)}</div>
<div style="font-size:14.5px;line-height:1.55${c.mono ? `;font-family:${MONO};font-size:13px` : ""}">${escMultiline(note)}</div>
</td></tr></table>`;
}

/**
 * Render one of the three unavailability emails.
 *
 * Never throws: a missing brand field, a blank display name or an absent note
 * degrades the email, it does not fail the send — and the send itself is always
 * best-effort behind the decision that has already been recorded.
 */
export function renderUnavailabilityEmail(kind: UnavailKind, i: UnavailEmailInput): RenderedEmail {
  const sender = i.sender ?? {};
  const b = brandOf(sender);
  const c = chromeFor(sender);
  const llc = (sender.display_name || "").trim();
  const first = String(i.first || "").trim() || "there";
  const dates = String(i.datesLabel || "").trim();
  const note = typeof i.officeNote === "string" && i.officeNote.trim() ? i.officeNote.trim() : null;
  const replyTo = String(i.replyTo || "").trim();

  // Paragraph builders bound to this variant's base type.
  const p = (html: string, extra = "") => `<p style="${c.text}${extra}">${html}</p>`;
  const pMuted = (html: string) =>
    `<p style="${c.text};font-size:12.5px;color:${c.muted}">${html}</p>`;

  let subject: string;
  let heading: string;
  const blocks: string[] = [];
  const textLines: string[] = [];

  if (kind === "conflict") {
    subject = COPY.conflict.subject(dates);
    heading = COPY.conflict.eyebrow;
    const lead = COPY.conflict.lead(first, dates);
    // Bold, one size up — this must not read like the acknowledgement.
    blocks.push(p(esc(lead), ";font-weight:700;font-size:16.5px"));
    // The eyebrow is chrome in HTML; in the text part it has to be a line of
    // its own, or a plain-text client shows a conflict with no warning on it.
    textLines.push(`${COPY.conflict.eyebrow.toUpperCase()}`, lead);
    if (note) {
      blocks.push(noteBlock(COPY.conflict.noteLabel, note, c, b));
      textLines.push(`${COPY.conflict.noteLabel}\n${note}`);
    }
    const close = COPY.conflict.close(dates);
    blocks.push(p(`<strong>${esc(close)}</strong>`));
    textLines.push(close);
  } else if (kind === "acknowledged") {
    subject = COPY.acknowledged.subject(dates);
    heading = "Unavailable dates";
    const greeting = COPY.acknowledged.greeting(first);
    const lead = COPY.acknowledged.lead(dates);
    blocks.push(p(esc(greeting)));
    blocks.push(p(esc(lead)));
    textLines.push(greeting, lead);
    if (note) {
      blocks.push(noteBlock(COPY.acknowledged.noteLabel, note, c, b));
      textLines.push(`${COPY.acknowledged.noteLabel}\n${note}`);
    }
  } else {
    subject = COPY.confirmation.subject(dates);
    heading = "Unavailable dates";
    const lead = COPY.confirmation.lead(first, dates);
    blocks.push(p(esc(lead)));
    textLines.push(lead);
    if (i.shortNotice) {
      blocks.push(p(esc(COPY.confirmation.short)));
      textLines.push(COPY.confirmation.short);
    }
    blocks.push(pMuted(esc(COPY.confirmation.close)));
    textLines.push(COPY.confirmation.close);
  }

  if (replyTo) {
    const line = `Questions? Just reply to this email (${replyTo}).`;
    blocks.push(pMuted(esc(line)));
    textLines.push(line);
  }
  if (llc) textLines.push(`— ${llc}`);

  const bodyStyle =
    `margin:0;padding:${c.bodyPad};background:${c.bodyBg};` +
    `font-family:${c.mono ? MONO : b.font};color:#222`;
  const inner = c.open(b, llc, heading) + blocks.join("\n") + c.close(b, llc);

  return { subject, html: docShell(bodyStyle, inner), text: textLines.join("\n\n") };
}

/** Exposed for tooling / preview generation and for the vocabulary test. */
export const UNAVAIL_VARIANT_KEYS = Object.keys(CHROME);
