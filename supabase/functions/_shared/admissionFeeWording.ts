/**
 * Payment-fee wording on the admission forms (owner decision 2026-12-16, new agreements only).
 *
 * The Optional Services & Fee Schedule templates (document-templates v1) say "Credit/Debit Card 3%" and "ACH 1%".
 * The pay portal charges a card surcharge only on credit cards and never on debit or prepaid cards, and the ACH fee
 * is at most 1% (see _shared/paymentFees.ts). The wording is corrected at generation time, after the template is
 * rendered, so no template row or file changes and agreements already on file are untouched. It is idempotent:
 * a second pass finds nothing to change.
 *
 * Pure string work (no Deno globals), so the tests import it directly.
 */

export const CREDIT_WORDING = "Credit card up to 3% (no fee on debit or prepaid cards)";
export const ACH_WORDING = "ACH up to 1%";

const CREDIT_LABEL = "Credit card (no fee on debit or prepaid cards)";

const T_RE = /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g;

type Seg = { start: number; end: number; open: string; text: string; close: string; from: number };

function segments(p: string): { segs: Seg[]; text: string } {
  const segs: Seg[] = [];
  let text = "";
  for (const m of p.matchAll(T_RE)) {
    const start = m.index as number;
    segs.push({ start, end: start + m[0].length, open: m[1], text: m[2], close: m[3], from: text.length });
    text += m[2];
  }
  return { segs, text };
}

const withPreserve = (open: string) => (/xml:space=/.test(open) ? open : open.replace(/^<w:t/, '<w:t xml:space="preserve"'));

/** Replace the first match of `re` in the paragraph's text (which may span runs). Returns the new paragraph or null. */
function replaceInParagraph(p: string, re: RegExp, replacement: string): string | null {
  const { segs, text } = segments(p);
  const m = re.exec(text);
  if (!m) return null;
  const a = m.index;
  const b = a + m[0].length;
  const out: { seg: Seg; text: string }[] = [];
  let placed = false;
  for (const s of segs) {
    const sEnd = s.from + s.text.length;
    if (sEnd <= a || s.from >= b) {
      out.push({ seg: s, text: s.text });
      continue;
    }
    const before = s.text.slice(0, Math.max(0, a - s.from));
    const after = s.text.slice(Math.max(0, b - s.from));
    out.push({ seg: s, text: before + (placed ? "" : replacement) + after });
    placed = true;
  }
  let res = "";
  let at = 0;
  for (const { seg, text: t } of out) {
    res += p.slice(at, seg.start) + withPreserve(seg.open) + t + seg.close;
    at = seg.end;
  }
  return res + p.slice(at);
}

const CREDIT_FULL = /Credit\s*\/\s*Debit\s*Card\s*:?\s*3\s*%/i;
const CREDIT_LABEL_ONLY = /Credit\s*\/\s*Debit\s*Card/i;
const ACH_FULL = /\bACH\s*:?\s*1\s*%/;

export type FeeWordingCounts = { credit: number; ach: number };

export function patchFeeWordingXml(xml: string): { xml: string; counts: FeeWordingCounts } {
  const counts: FeeWordingCounts = { credit: 0, ach: 0 };
  // 1. One paragraph holds both the label and the percentage.
  let out = xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => {
    let cur = p;
    const c = replaceInParagraph(cur, CREDIT_FULL, CREDIT_WORDING);
    if (c) { cur = c; counts.credit++; }
    const a = replaceInParagraph(cur, ACH_FULL, ACH_WORDING);
    if (a) { cur = a; counts.ach++; }
    return cur;
  });
  // 2. Label and percentage sit in different cells of the same table row.
  out = out.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) => {
    const paras = row.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [];
    const texts = paras.map((p) => segments(p).text.trim());
    let cur = row;
    const swap = (labelIdx: number, amountIdx: number, label: RegExp, labelNew: string, amountNew: string) => {
      const l = replaceInParagraph(paras[labelIdx], label, labelNew);
      const a = replaceInParagraph(paras[amountIdx], /^\s*[^<\s][\s\S]*$/, amountNew);
      if (!l || !a) return false;
      cur = cur.replace(paras[labelIdx], l).replace(paras[amountIdx], a);
      return true;
    };
    const cl = texts.findIndex((t) => /^Credit\s*\/\s*Debit\s*Card\s*:?$/i.test(t));
    // The live templates read "Credit/Debit Card | 3% of the transaction amount" and
    // "ACH / Electronic Transfer | 1% of the transaction amount"; a bare "3%" / "1%" is handled the same way.
    const ca = texts.findIndex((t) => /^3\s*%(\s+of the transaction amount)?$/i.test(t));
    const ofAmount = (t: string) => (/of the transaction amount/i.test(t) ? " of the transaction amount" : "");
    if (cl >= 0 && ca >= 0 && swap(cl, ca, CREDIT_LABEL_ONLY, CREDIT_LABEL, `up to 3%${ofAmount(texts[ca])}`)) counts.credit++;
    const al = texts.findIndex((t) => /^ACH(\s*\/\s*Electronic\s+Transfer)?\s*:?$/i.test(t));
    const aa = texts.findIndex((t) => /^1\s*%(\s+of the transaction amount)?$/i.test(t));
    if (al >= 0 && aa >= 0) {
      const a2 = replaceInParagraph(paras[aa], /^\s*[^<\s][\s\S]*$/, `up to 1%${ofAmount(texts[aa])}`);
      if (a2) { cur = cur.replace(paras[aa], a2); counts.ach++; }
    }
    return cur;
  });
  return { xml: out, counts };
}

/** Patch word/document.xml inside the rendered zip (PizZip-shaped: file(name) / file(name, data)). */
export function applyFeeWording(zip: { file: (n: string, d?: string) => any }): FeeWordingCounts {
  const f = zip.file("word/document.xml");
  if (!f) return { credit: 0, ach: 0 };
  const { xml, counts } = patchFeeWordingXml(f.asText());
  if (counts.credit || counts.ach) zip.file("word/document.xml", xml);
  return counts;
}
