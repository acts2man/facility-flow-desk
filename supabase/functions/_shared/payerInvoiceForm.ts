// Fills a payer's OWN invoice form so send-invoices can attach it beside our invoice.
//
// The facts come from public.payer_invoice_form_data(invoice) (service role only), which already refuses when the form would
// not add up to the invoice. This file only decides the words and where they go on the page. `payer_alias.invoice_form_template`
// names the form. To add another payer's form: add its value to that column's CHECK, a case in fillPayerInvoiceForm(), and a blank.
//
// The PDF must be byte-for-byte the same on a retry: send-invoices re-sends with the same Idempotency-Key and Resend refuses a
// changed body. So nothing here reads the clock.
import { PDFDocument, rgb, StandardFonts } from "https://esm.sh/pdf-lib@1.17.1";
import { AVFS_INVOICE_BLANK_BASE64 } from "./payerForms/avfsInvoiceBlank.ts";

export interface PayerFormLine {
  start: string; end: string; days: number; hospital: boolean; rate: number; amount: number;
  after_hospital: boolean; before_hospital: boolean;
}
export interface PayerFormData {
  template: string; invoice_number: string; invoice_date: string; period_start: string; period_end: string;
  facility_name: string; facility_address: string; contact_person: string; contact_phone: string;
  member_first_name: string; member_last_name: string; member_id: string;
  lines: PayerFormLine[]; hospital_stays: { out: string; back: string | null }[];
  hospital_days: number; billed_days: number; total: number;
}
export interface FormRow { dates: string; description: string[]; units: string; rate: string; amount: string }

const us = (d: string) => { const [y, m, day] = String(d).slice(0, 10).split("-"); return `${m}/${day}/${y}`; };
const usd = (n: number) => `$${Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
const cents = (n: number) => Math.round(Number(n) * 100);
const span = (a: string, b: string) => (a === b ? us(a) : `${us(a)} - ${us(b)}`);
const dayWord = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** What goes in the table, one entry per line item. Throws if the lines do not add up to the total. */
export function avfsRows(d: PayerFormData): FormRow[] {
  if (!Array.isArray(d.lines) || d.lines.length === 0) throw new Error("payer form has no lines");
  const sum = d.lines.reduce((t, l) => t + cents(l.amount), 0);
  const days = d.lines.filter((l) => !l.hospital).reduce((t, l) => t + l.days, 0);
  if (sum !== cents(d.total) || days !== d.billed_days) throw new Error("payer form lines do not add up to the invoice total");
  const rows = d.lines.map((l): FormRow => {
    if (l.hospital) {
      return { dates: span(l.start, l.end), description: ["Hospitalized - not billed"], units: String(l.days), rate: usd(0), amount: usd(0) };
    }
    const description = ["Daily care services"];
    if (l.after_hospital) description.push(`Returned to facility ${us(l.start)}`);
    if (l.before_hospital) description.push(`Went to hospital ${us(l.end)}`);
    // A stay with no full day away has no line of its own, but the payer still asked to see it.
    for (const s of d.hospital_stays ?? []) {
      if (s.back && (Date.parse(s.back) - Date.parse(s.out)) / 86400000 <= 1 && s.out >= l.start && s.out <= l.end) {
        description.push(`Hospital overnight ${us(s.out)} to ${us(s.back)}`);
      }
    }
    return { dates: span(l.start, l.end), description, units: String(l.days), rate: usd(l.rate), amount: usd(l.amount) };
  });
  if (d.hospital_days > 0) {
    const last = d.lines.map((l) => l.hospital).lastIndexOf(true);
    rows[last].description.push(`Total days hospitalized: ${dayWord(d.hospital_days)}`);
  }
  return rows;
}

const PAGE_H = 792;
const NAVY = rgb(0.12157, 0.21961, 0.39216), WHITE = rgb(1, 1, 1), INK = rgb(0.13, 0.13, 0.13), TOTAL_BG = rgb(0.96863, 0.97255, 0.98039);
// top / bottom of the five blank table rows, and the left edge + inner width of each column, measured on the blank (points)
const ROWS: [number, number][] = [[294, 330], [330, 380], [380, 423], [423, 472], [472, 515]];
const COLS = { dates: [48, 86], description: [143.5, 178], units: [331.5, 54], rate: [396.5, 68], amount: [474.5, 90] } as const;

async function fillAvfs(d: PayerFormData, contactEmail: string): Promise<Uint8Array> {
  const rows = avfsRows(d);
  const blank = Uint8Array.from(atob(AVFS_INVOICE_BLANK_BASE64), (c) => c.charCodeAt(0));
  const doc = await PDFDocument.load(blank, { updateMetadata: false });
  const pageCount = Math.ceil(rows.length / ROWS.length);
  for (let i = 1; i < pageCount; i++) {
    const [copy] = await doc.copyPages(await PDFDocument.load(blank, { updateMetadata: false }), [0]);
    doc.addPage(copy);
  }
  const stamp = new Date(`${String(d.invoice_date).slice(0, 10)}T12:00:00Z`);
  doc.setCreationDate(stamp);
  doc.setModificationDate(stamp);
  doc.setTitle(`Invoice ${d.invoice_number}`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  doc.getPages().forEach((page: any, p: number) => {
    const cover = (x0: number, y0: number, x1: number, y1: number, color: any) =>
      page.drawRectangle({ x: x0, y: PAGE_H - y1, width: x1 - x0, height: y1 - y0, color });
    // `y` is the baseline from the top of the page. Long text gets smaller so it never runs into the next box.
    const text = (value: string, x: number, y: number, width: number, o: { font?: any; size?: number; color?: any; right?: boolean } = {}) => {
      const font = o.font ?? regular;
      let size = o.size ?? 9;
      while (size > 5 && font.widthOfTextAtSize(value, size) > width) size -= 0.25;
      if (font.widthOfTextAtSize(value, size) > width) throw new Error(`payer form text does not fit: ${value.slice(0, 40)}`);
      const left = o.right ? x + width - font.widthOfTextAtSize(value, size) : x;
      page.drawText(value, { x: left, y: PAGE_H - y, size, font, color: o.color ?? INK });
    };
    const onNavy = { color: WHITE };

    text(d.facility_name, 145, 60.5, 200, { ...onNavy, font: bold, size: 11 });
    for (const [value, x, y] of [
      [d.facility_address, 86.5, 80], [d.contact_person, 116.5, 96.6], [d.contact_phone, 121.5, 113.3], [contactEmail, 76.5, 131],
    ] as [string, number, number][]) {
      cover(x - 0.5, y - 8.5, 347, y + 3.2, NAVY);
      text(value, x, y, 346 - x, onNavy);
    }
    cover(360, 84.2, 576, 131.3, NAVY);
    for (const [label, value, y] of [
      ["Invoice #:", d.invoice_number, 94.6], ["Date:", us(d.invoice_date), 111.4], ["Service Period:", span(d.period_start, d.period_end), 128.4],
    ] as [string, string, number][]) {
      text(label, 360, y, 86, { ...onNavy, font: bold, size: 9.5, right: true });
      text(value, 450, y, 126, { ...onNavy, size: 9.5, right: true });
    }
    for (const [value, x, y] of [
      [d.member_first_name, 361, 193.6], [d.member_last_name, 360, 208.7], [d.member_id, 379.5, 223.7],
    ] as [string, number, number][]) {
      cover(x - 0.5, y - 8.5, 480, y + 3.2, WHITE);
      text(value, x, y, 200, { size: 9.5 });
    }

    rows.slice(p * ROWS.length, (p + 1) * ROWS.length).forEach((r, i) => {
      const [top, bottom] = ROWS[i];
      const mid = (top + bottom) / 2 + 3;
      for (const k of ["dates", "units", "rate", "amount"] as const) {
        text(r[k], COLS[k][0], mid, COLS[k][1], { size: 8.5, right: k === "amount" });
      }
      const step = Math.min(10.5, (bottom - top - 6) / r.description.length);
      const first = mid - (step * (r.description.length - 1)) / 2;
      r.description.forEach((line, n) => text(line, COLS.description[0], first + n * step, COLS.description[1], { size: Math.min(8.5, step - 0.8) }));
    });

    cover(475, 560.5, 563, 575.5, TOTAL_BG);
    const lastPage = p === pageCount - 1;
    text(lastPage ? usd(d.total) : "See last page", 474.5, 571.6, 90, { font: bold, size: 11, color: NAVY, right: true });
    if (pageCount > 1) text(`Page ${p + 1} of ${pageCount}`, 474.5, 262, 95, { size: 8, right: true });
  });
  return await doc.save();
}

/** Returns the filled PDF. Throws on an unknown template or anything it cannot write; the caller hands the invoice to a person. */
export async function fillPayerInvoiceForm(d: PayerFormData, contactEmail: string): Promise<Uint8Array> {
  if (d.template === "avfs_invoice") return await fillAvfs(d, contactEmail);
  throw new Error(`no payer invoice form named "${d.template}"`);
}
