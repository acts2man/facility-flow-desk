// render-invoice-pdf (Supabase Edge Function) — the live invoice PDF renderer,
// now tracked. This is the deployed live source VERBATIM plus two contained
// additions inside the existing layout:
//   1) Umbrella billing-identity masking for bed_lease (LLC-0013) AND
//      room_and_board: the letterhead, FROM block, remit line, and grey-strip
//      FACILITY field show the Sacramento Senior Care umbrella entity instead of
//      the physical home ("Sacramento Senior Care — Bed Lease" for bed_lease,
//      plain "Sacramento Senior Care" for room_and_board). Detection uses
//      facility.facility_type — never the name. The physical home stays on the
//      line-item descriptions (unchanged). Mirrors the in-app preview generator
//      src/lib/invoicePdfGenerator.js.
//   2) Corrected-invoice banner driven off the existing accounting_invoice
//      .correction_note text column: renders only when the column is non-empty,
//      using its exact contents as the banner text. Normal invoices unaffected.
// Nothing else changed — data fetches, layout coordinates, upload, and status
// update are untouched. facility_type='main' invoices render byte-for-byte as
// before (the masked names collapse back to the original fromName/fromAddr).
//
// ⚠️ Reconcile this against the deployed render-invoice-pdf before
// `supabase functions deploy render-invoice-pdf` (this file is committed from a
// pasted copy of live).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";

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

    // ── Facility-type billing-identity masking (bed_lease + room_and_board) ───
    // Bed-lease (LLC-0013) AND room-and-board homes bill under the Sacramento
    // Senior Care umbrella: the physical home appears ONLY on the line-item
    // descriptions, NEVER on the letterhead, FROM block, remit line, or grey-strip
    // FACILITY field. The displayed umbrella name differs by type ("— Bed Lease"
    // suffix for bed_lease, plain for room_and_board); address suppression and
    // remit resolution are identical for both. Detection uses facility_type from
    // the facility record — never the name string. Mirrors
    // src/lib/invoicePdfGenerator.js.
    const entityAddr = (be: any): string => {
      if (!be) return "";
      const single = be.mailing_address || be.remit_address || be.address;
      if (single) return String(single).trim();
      const cityState = [be.address_city, be.address_state].filter(Boolean).join(", ");
      return [be.address_street, cityState, be.address_zip].filter(Boolean).join(" ").trim();
    };
    // Shared special-case resolver: one map computes the umbrella display name,
    // and `isUmbrella` gates the (identical) address suppression and remit
    // resolution for both masked types. facility_type 'main' — or anything else /
    // null — is absent from the map, so every field collapses back to the
    // original fromName / facilityName / fromAddr, byte-for-byte unchanged.
    const UMBRELLA_DISPLAY: Record<string, string> = {
      bed_lease: "Sacramento Senior Care — Bed Lease",
      room_and_board: "Sacramento Senior Care",
    };
    const umbrellaName = UMBRELLA_DISPLAY[fac?.facility_type ?? ""];
    const isUmbrella   = umbrellaName !== undefined;

    const letterheadName = isUmbrella ? umbrellaName : fromName;
    // Grey-strip FACILITY field: masked umbrella label for the special types,
    // home name for main. The line-item descriptions are NOT touched — the real
    // physical home still prints there.
    const stripFacilityName = isUmbrella ? umbrellaName : facilityName;
    // Remit entity resolves per-type: bed_lease keeps its original billing-entity
    // chain (display_name → legal_name → llc name → "…LLC" literal, matching the
    // in-app generator); room_and_board always reads the hard "Sacramento Senior
    // Care" literal; main (and anything else / null) is the unmasked fromName.
    const remitName =
      fac?.facility_type === "room_and_board" ? "Sacramento Senior Care"
      : fac?.facility_type === "bed_lease"    ? (entity?.display_name || entity?.legal_name || llc?.name || "Sacramento Senior Care LLC")
      : fromName;
    const remitAddr      = isUmbrella ? entityAddr(entity) : fromAddr;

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
    const page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const W = 612, M = 50;
    const t = (s: string, x: number, y: number, size = 10, f = font, color = DARK) =>
      page.drawText(String(s ?? ""), { x, y, size, font: f, color });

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
      y -= 16; if (y < 120) break;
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
      t("PO #: " + (prof?.purchase_order_number ?? "—"), M, y, 9, font, GRAY);
    }
    t("Remit to " + remitName + ".  Questions: billing@sacseniorcarecrm.com", M, 60, 8, font, GRAY);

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
