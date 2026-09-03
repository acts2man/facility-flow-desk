// render-invoice-pdf (Supabase Edge Function) — the live invoice PDF renderer,
// now tracked. This is the deployed live source VERBATIM plus two contained
// additions inside the existing layout:
//   1) Bed-lease billing-identity masking (LLC-0013): the letterhead, FROM block,
//      and remit line show the Sacramento Senior Care umbrella entity instead of
//      the physical home. Detection uses facility.facility_type — never the name.
//      The physical home stays on the line-item descriptions (unchanged). Mirrors
//      the in-app preview generator src/lib/invoicePdfGenerator.js.
//   2) Corrected-invoice banner driven off the existing accounting_invoice
//      .correction_note text column: renders only when the column is non-empty,
//      using its exact contents as the banner text. Normal invoices unaffected.
//   3) Past-due ("WHAT IS OWED") section, from ../_shared/invoiceArrears.ts.
//      Renders ONLY when this resident/payer has older unpaid invoices; an
//      invoice with nothing behind it is byte-for-byte unchanged. It is
//      PRESENTATION: it adds no line item, does not touch subtotal/total/
//      balance, and creates no second receivable. Any instalment it names is
//      collected by cascade_payment_to_oldest(), not by a charge invented here.
// Nothing else changed — the existing data fetches, layout coordinates, upload,
// and status update are untouched (addition 3 adds ONE read of the resident's
// other invoices and, where one exists, their arrangement). facility_type='main'
// invoices with nothing past due render byte-for-byte as before (the masked
// names collapse back to the original fromName/fromAddr).
//
// ⚠️ Reconcile this against the deployed render-invoice-pdf before
// `supabase functions deploy render-invoice-pdf` (this file is committed from a
// pasted copy of live).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import { loadArrearsBlock, money as arrearsMoney } from "../_shared/invoiceArrears.ts";

const GREEN = rgb(0.176, 0.424, 0.302);
const DARK  = rgb(0.13, 0.13, 0.13);
const GRAY  = rgb(0.45, 0.45, 0.45);
const LIGHT = rgb(0.92, 0.95, 0.93);

const money = (n: number | null | undefined) =>
  "$" + Number(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const termsLabel = (d: number | null | undefined) =>
  d == null ? "" : d === 0 ? "Due on receipt" : `Net ${d}`;

Deno.serve(async (req) => {
  try {
    const body = await req.json().catch(() => ({}));
    const invoice_id = (body as any).invoice_id;
    if (!invoice_id) return json({ ok: false, error: "invoice_id required" }, 400);

    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: inv, error: e1 } = await supa
      .from("accounting_invoice").select("*").eq("id", invoice_id).single();
    if (e1 || !inv) return json({ ok: false, error: e1?.message ?? "invoice not found" }, 404);

    const { data: items } = await supa
      .from("invoice_line_item").select("*").eq("invoice_id", invoice_id)
      .order("period_start", { ascending: true });

    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).single()).data : null;
    const res    = await fetchOne("resident", inv.resident_id);
    const fac     = await fetchOne("facility", inv.facility_id);
    const pa      = await fetchOne("payer_alias", inv.payer_alias_id);
    const prof    = await fetchOne("billing_profile", inv.billing_profile_id);
    const entity  = prof?.billing_entity_id ? await fetchOne("billing_entity", prof.billing_entity_id) : null;
    const llc     = inv.llc_id ? (await supa.from("llc").select("*").eq("llc_id", inv.llc_id).single()).data : null;

    const facilityName = (fac?.name ?? "").replace(/^#\d+\s*/, "");
    const fromName     = facilityName || llc?.name || entity?.legal_name || entity?.display_name || "Sacramento Senior Care";
    const fromAddr     = fac?.address ?? llc?.principal_address ?? "";

    // ── Bed-lease billing-identity masking (LLC-0013) ─────────────────────────
    // Bed-lease homes bill under the Sacramento Senior Care umbrella: the physical
    // home appears ONLY on the line-item descriptions, NEVER on the letterhead,
    // FROM block, or remit line. Detection uses facility_type from the facility
    // record — never the name string. Mirrors src/lib/invoicePdfGenerator.js.
    const isBedLease = fac?.facility_type === "bed_lease";
    const entityAddr = (be: any): string => {
      if (!be) return "";
      const single = be.mailing_address || be.remit_address || be.address;
      if (single) return String(single).trim();
      const cityState = [be.address_city, be.address_state].filter(Boolean).join(", ");
      return [be.address_street, cityState, be.address_zip].filter(Boolean).join(" ").trim();
    };
    const letterheadName = isBedLease ? "Sacramento Senior Care — Bed Lease" : fromName;
    // Grey-strip FACILITY field: masked for bed-lease (umbrella label), home name
    // for main. The line-item descriptions are NOT touched — the real physical
    // home still prints there.
    const stripFacilityName = isBedLease ? "Sacramento Senior Care — Bed Lease" : facilityName;
    const remitName      = isBedLease
      ? (entity?.display_name || entity?.legal_name || llc?.name || "Sacramento Senior Care LLC")
      : fromName;
    const remitAddr      = isBedLease ? entityAddr(entity) : fromAddr;

    // ── Corrected-invoice banner flag ─────────────────────────────────────────
    // Renders only when correction_note is set; the column's exact text IS the
    // banner. Normal invoices (null/empty) are unaffected.
    const correctionNote = String(inv.correction_note ?? "").trim();
    const hasCorrection  = correctionNote.length > 0;

    const residentName = res ? `${res.first_name ?? ""} ${res.last_name ?? ""}`.trim() : "";
    let   payerName    = prof?.payer_name ?? pa?.canonical ?? "";
    if (pa?.canonical === "mastercare_long_term" || pa?.canonical === "mastercare_recuperative") payerName = "MasterCare";
    let   contactName  = prof?.billing_contact_name ?? "";
    if (contactName && (contactName === payerName || /mastercare/i.test(contactName))) contactName = "";
    const contactEmail = prof?.billing_contact_email ?? prof?.payer_email ?? res?.responsible_party_email ?? "";
    const terms        = termsLabel(pa?.payment_terms_days);
    const isSutter     = pa?.canonical === "sutter";

    const pdf  = await PDFDocument.create();
    // `page` is mutable ONLY so the past-due section can spill onto a second
    // sheet when a resident is many invoices behind. Everything above it still
    // draws on the first page, in the same coordinates as before.
    let   page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const W = 612, M = 50;
    const t = (s: string, x: number, y: number, size = 10, f = font, color = DARK) =>
      page.drawText(String(s ?? ""), { x, y, size, font: f, color });
    /** Start a fresh sheet and return the y to carry on from. */
    const nextPage = () => { page = pdf.addPage([612, 792]); return 742; };
    /** Wrap `text` to `width` at `size`, using the real glyph widths. */
    const wrap = (text: string, width: number, size: number, f = font): string[] => {
      const words = String(text ?? "").split(/\s+/).filter(Boolean);
      const lines: string[] = [];
      let line = "";
      for (const word of words) {
        const candidate = line ? line + " " + word : word;
        if (f.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue; }
        if (line) lines.push(line);
        line = word;
      }
      if (line) lines.push(line);
      return lines;
    };

    page.drawRectangle({ x: 0, y: 742, width: W, height: 50, color: GREEN });
    t(letterheadName, M, 760, 16, bold, rgb(1, 1, 1));
    t("INVOICE", W - M - bold.widthOfTextAtSize("INVOICE", 18), 758, 18, bold, rgb(1, 1, 1));

    // High-contrast corrected-invoice banner, abutting the bottom of the green
    // letterhead. Auto-fits the column text to one line; shifts the body down so
    // it clears the banner. Only drawn when correction_note is populated.
    const BANNER_H = 30;
    if (hasCorrection) {
      page.drawRectangle({ x: 0, y: 742 - BANNER_H, width: W, height: BANNER_H, color: rgb(0.74, 0.11, 0.11) });
      let bsize = 11;
      while (bsize > 6 && bold.widthOfTextAtSize(correctionNote, bsize) > W - 2 * M) bsize--;
      const tw = bold.widthOfTextAtSize(correctionNote, bsize);
      const tx = tw <= W - 2 * M ? (W - tw) / 2 : M;
      t(correctionNote, tx, 742 - BANNER_H + (BANNER_H - bsize) / 2 + 1, bsize, bold, rgb(1, 1, 1));
    }

    let y = hasCorrection ? 742 - BANNER_H - 18 : 715;
    const metaX = W - M - 200;
    const meta: [string, string][] = [
      ["Invoice #", inv.number ?? ""], ["Date", inv.date ?? ""], ["Due", inv.due_date ?? ""],
      ["Terms", terms], ["Status", (inv.status ?? "").toUpperCase()],
    ];
    let my = y;
    for (const [k, v] of meta) { t(k, metaX, my, 9, bold, GRAY); t(v, metaX + 70, my, 9, font, DARK); my -= 15; }

    t("FROM", M, y, 9, bold, GRAY); y -= 14;
    t(remitName, M, y, 10, font); y -= 13;
    if (remitAddr) { t(remitAddr, M, y, 9, font, GRAY); y -= 12; }
    y -= 8;
    t("BILL TO", M, y, 9, bold, GRAY); y -= 14;
    t(payerName, M, y, 10, font); y -= 13;
    if (contactName)  { t(contactName, M, y, 9, font, GRAY); y -= 12; }
    if (contactEmail) { t(contactEmail, M, y, 9, font, GRAY); y -= 12; }

    const stripTop = Math.min(y, my) - 26;
    const stripH = 38;
    page.drawRectangle({ x: M, y: stripTop - stripH, width: W - 2 * M, height: stripH, color: LIGHT });
    t("RESIDENT", M + 10, stripTop - 14, 8, bold, GRAY);  t(residentName, M + 10, stripTop - 28, 10, font);
    t("FACILITY", M + 200, stripTop - 14, 8, bold, GRAY); t(stripFacilityName, M + 200, stripTop - 28, 10, font);
    t("PERIOD", M + 380, stripTop - 14, 8, bold, GRAY);
    t(`${inv.period_start ?? "—"} to ${inv.period_end ?? "—"}`, M + 380, stripTop - 28, 9, font);
    y = stripTop - stripH - 22;

    const colDesc = M, colQty = M + 300, colUnit = M + 370, colAmt = W - M - 80;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: GREEN }); y -= 14;
    t("DESCRIPTION", colDesc, y, 8, bold, GRAY); t("QTY", colQty, y, 8, bold, GRAY);
    t("UNIT", colUnit, y, 8, bold, GRAY); t("AMOUNT", colAmt, y, 8, bold, GRAY); y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: GRAY }); y -= 16;
    for (const it of items ?? []) {
      t(String(it.description ?? "").slice(0, 60), colDesc, y, 9, font);
      t(String(it.quantity ?? ""), colQty, y, 9, font);
      t(money(it.unit_price), colUnit, y, 9, font);
      t(money(it.amount), colAmt, y, 9, font);
      y -= 16; if (y < 190) break;
    }
    y -= 6;
    page.drawLine({ start: { x: colUnit, y }, end: { x: W - M, y }, thickness: 0.5, color: GRAY }); y -= 16;
    const totals: [string, number][] = [
      ["Subtotal", Number(inv.subtotal ?? 0)], ["Tax", Number(inv.tax ?? 0)],
      ["Total", Number(inv.total ?? 0)], ["Amount Paid", Number(inv.amount_paid ?? 0)],
      ["Balance Due", Number(inv.balance ?? 0)],
    ];
    for (const [k, v] of totals) {
      const isBal = k === "Balance Due"; const f = isBal ? bold : font; const sz = isBal ? 11 : 9;
      t(k, colUnit, y, sz, f, isBal ? GREEN : DARK);
      const vs = money(v); t(vs, W - M - f.widthOfTextAtSize(vs, sz), y, sz, f, isBal ? GREEN : DARK);
      y -= 16;
    }
    if (isSutter) {
      y -= 10;
      t("Approver: " + (prof?.approver_name ?? "—"), M, y, 9, font, GRAY); y -= 13;
      t("PO #: " + (prof?.purchase_order_number ?? "—"), M, y, 9, font, GRAY); y -= 13;
    }

    // ── WHAT IS OWED — the past-due section ───────────────────────────────────
    // Renders only where this resident has OLDER unpaid invoices for this payer.
    // Three figures the payer cannot otherwise reconcile: what this period is,
    // what is behind, and what is expected now. Nothing here changes the totals
    // block above — an instalment named here is collected by
    // cascade_payment_to_oldest(), never by a charge on this invoice.
    const arrears = await loadArrearsBlock(supa, inv);
    if (arrears) {
      const COL_R = W - M;
      const need = 60 + arrears.rows.length * 15 + (arrears.totalRow ? 20 : 0)
                 + arrears.invoices.length * 12;
      y -= 16;
      if (y - need < 70) y = nextPage() - 30;

      t(arrears.heading, M, y, 8, bold, GRAY); y -= 6;
      page.drawLine({ start: { x: M, y }, end: { x: COL_R, y }, thickness: 0.5, color: GRAY });
      y -= 15;

      for (const r of arrears.rows) {
        t(r.label, M, y, 9, font, DARK);
        const v = r.amount == null ? "—" : arrearsMoney(r.amount);
        t(v, COL_R - font.widthOfTextAtSize(v, 9), y, 9, font, DARK);
        y -= 15;
      }
      if (arrears.totalRow) {
        y += 2;
        page.drawLine({ start: { x: M + 260, y: y + 8 }, end: { x: COL_R, y: y + 8 }, thickness: 0.5, color: GRAY });
        t(arrears.totalRow.label, M, y, 11, bold, GREEN);
        const tv = arrears.totalRow.amount == null ? "—" : arrearsMoney(arrears.totalRow.amount);
        t(tv, COL_R - bold.widthOfTextAtSize(tv, 11), y, 11, bold, GREEN);
        y -= 18;
      }

      for (const line of wrap(arrears.note, W - 2 * M, 8.5)) {
        if (y < 70) y = nextPage() - 30;
        t(line, M, y, 8.5, font, GRAY); y -= 11;
      }

      y -= 6;
      if (y < 90) y = nextPage() - 30;
      t("PAST DUE INVOICES", M, y, 8, bold, GRAY); y -= 13;
      for (const pd of arrears.invoices) {
        if (y < 70) y = nextPage() - 30;
        t(pd.number, M, y, 9, font, DARK);
        t(pd.period, M + 140, y, 8.5, font, GRAY);
        const bv = arrearsMoney(pd.balance);
        t(bv, COL_R - font.widthOfTextAtSize(bv, 9), y, 9, font, DARK);
        y -= 12;
      }
      y -= 4;
    }

    // Payee name + mailing address for check payments. Address comes from
    // llc.remit_to_address and NEVER llc.principal_address (licensee/legal
    // address; a private residence for several LLCs). Umbrella masking is
    // preserved: when the LLC remit columns are unset we fall back to
    // remitName/remitAddr, already masked for bed_lease and room_and_board.
    const remitToName = String(llc?.remit_to_name ?? "").trim() || remitName;
    const remitToAddr = String(llc?.remit_to_address ?? "").trim() || remitAddr;
    const remitNote   = String(llc?.remit_instructions ?? "").trim();

    y -= 18;
    // Without a past-due section the clamp is the original one, so an invoice
    // with nothing behind it lays out exactly as before. WITH one, clamping
    // upward would draw the remit block on top of rows already on the page, so
    // it carries to a fresh sheet instead.
    if (y < 108) y = arrears ? nextPage() - 30 : 108;
    page.drawLine({ start: { x: M, y: y + 12 }, end: { x: M + 220, y: y + 12 }, thickness: 0.5, color: GRAY });
    t("REMIT PAYMENT TO", M, y, 8, bold, GRAY); y -= 14;
    t(remitToName, M, y, 10, bold, DARK); y -= 13;
    if (remitToAddr) { t(remitToAddr, M, y, 9, font, GRAY); y -= 12; }
    if (remitNote)   { t(remitNote,   M, y, 9, font, GRAY); y -= 12; }

    t("Questions: billing@sacseniorcarecrm.com", M, 48, 8, font, GRAY);

    const bytes = await pdf.save();
    const path = `${invoice_id}.pdf`;
    const up = await supa.storage.from("invoices").upload(path, bytes, {
      contentType: "application/pdf", upsert: true,
    });
    if (up.error) return json({ ok: false, error: "upload failed: " + up.error.message }, 500);

    await supa.from("accounting_invoice")
      .update({ pdf_url: path, last_edited_at: new Date().toISOString() })
      .eq("id", invoice_id);

    return json({ ok: true, path, number: inv.number });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
