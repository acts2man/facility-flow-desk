// render-payment-receipt (Supabase Edge Function) — payment receipt PDF, with
// optional email delivery.
//
// Renders a printable receipt for one AccountingPayment (or, when grouping is
// requested, one combined receipt covering a split-check: all live payments that
// share the same resident + reference_number + payment_date). Modeled on
// render-invoice-pdf: same pdf-lib renderer, the same green-letterhead branding,
// and the same self-contained edge-function shape.
//
// ⚠️ This function performs NO DATABASE writes of any kind — no inserts, no
// updates, no deletes, and (unlike render-invoice-pdf) NO storage upload. It only
// reads the payment/invoice/facility/resident/payer rows.
//   • WITHOUT `email_to`: returns the PDF inline as base64 JSON, so the caller
//     reuses the exact base64 -> blob -> open path the invoice PDF already uses
//     (InvoiceList.handleViewInvoicePDF). This path is byte-for-byte unchanged
//     and remains fully read-only.
//   • WITH `email_to`: renders the SAME PDF, then sends it via Resend as an
//     attachment (a network side-effect only) and returns a JSON delivery result.
//     No DB state is touched on this path either — it is fire-and-report. The
//     Resend + sandbox mechanism is copied verbatim from send-invoices: sandbox
//     is read from app_config.email_sandbox, and when ON every receipt email is
//     redirected to the BOOKKEEPING inbox regardless of the requested recipient.
//
// Locked codebase rules honored here:
//   • Facility is resolved from the INVOICE (invoice.facility_id), NEVER from the
//     resident. (CLAUDE.md source-of-truth map.)
//   • Facility display name strips the UI-only "#NN " prefix. (CLAUDE.md rule #8.)
//   • Soft-deleted payments (is_soft_deleted = true) are excluded — the single
//     payment is refused, and grouped siblings are filtered out.
//   • No new sequence/counter: the receipt number is derived from the payment id.
//   • Received From prints a PERSON, not a payer-category label: when the resolved
//     payer is a Private Pay / Resident's Portion category, the resident's name is
//     used instead. Real org payers (Kaiser, Sutter, MasterCare, ...) are kept.
//
// CONTRACT:
//   Request  body : { payment_id: uuid, group_by_reference?: boolean, email_to?: string }
//   Response body (HTTP 200):
//     render  : { ok: true, pdf_base64, filename, receipt_no, payment_ids }   (no email_to)
//     email   : { ok: true, sent: true, to: string[], sandboxed: boolean }    (email_to given)
//     error   : { ok: false, error: string }
//
// WHO MAY CALL (owner decision 2026-11-29; rules in ../_shared/receiptAccess.ts):
//   only a signed-in, active login for which public.can_use_billing_money_tables()
//   is true when called AS THAT USER. Anyone else - no token, the public anon key,
//   a forged token, no profile, an inactive login, or a seat the database refuses -
//   gets { ok: false, error: "not allowed" } (HTTP 200, the same convention). That
//   check runs on a client built from the caller's own token; the service-role
//   client is created only after it passes. The email_to path sits behind the same
//   check and also refuses while app_config.email_sandbox is off (see receiptAccess.ts).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import { isCarePayment } from "../_shared/paymentKind.ts";
import {
  authorizeReceiptCaller,
  emailDeliveryDecision,
  EMAIL_NOT_ENABLED_BODY,
  NOT_ALLOWED_BODY,
} from "../_shared/receiptAccess.ts";

// Branding mirrors render-invoice-pdf verbatim so a receipt reads as the same
// document family as the invoice.
const GREEN = rgb(0.176, 0.424, 0.302);
const DARK  = rgb(0.13, 0.13, 0.13);
const GRAY  = rgb(0.45, 0.45, 0.45);
const LIGHT = rgb(0.92, 0.95, 0.93);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Always answer 200 + JSON so the caller reads the body's `ok` flag instead of a
// generic non-2xx FunctionsHttpError (same convention as createInvoicePaymentLink).
const json = (b: Record<string, unknown>) =>
  new Response(JSON.stringify(b), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });

const money = (n: number | null | undefined) =>
  "$" + Number(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const METHOD_LABELS: Record<string, string> = {
  check: "Check", ach: "ACH", wire: "Wire", credit_card: "Credit Card",
  cash: "Cash", other: "Other", eft: "EFT",
};
const methodLabel = (m: string | null | undefined) =>
  m ? (METHOD_LABELS[m] || String(m)) : "—";

// Clean facility display name — strip the UI-only "#NN " prefix (CLAUDE.md #8).
const cleanFacilityName = (name: string | null | undefined) =>
  String(name ?? "").replace(/^#\d+\s*/, "").trim();

// ── Email delivery constants — copied VERBATIM from send-invoices so receipt
//    mail behaves identically (same sandbox redirect target, same from-address).
//    See send-invoices/index.ts lines 19-20. ──────────────────────────────────
const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM_ADDRESS = "billing@sacseniorcarecrm.com";

// Plausible-email guard for the caller-supplied recipient (mirrors a standard
// single-address check; the send-invoices path trusts stored emails, this path
// validates the free-typed UI input before ever calling Resend).
const isPlausibleEmail = (s: unknown): boolean =>
  typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

// A "payer-category" label is a billing bucket, not a real payer org: Private Pay
// (Full), Private Pay (Resident's Portion), etc. For these, Received From must
// print the RESIDENT, not the category. Tests BOTH the canonical (authoritative)
// and the display string (defensive), case-insensitive. Real org payers (Kaiser,
// Sutter, MasterCare, ASC, ILS, Alta, ...) return false and keep their name.
const isPayerCategoryLabel = (canonical: string, displayName: string): boolean => {
  const canon = String(canonical ?? "").toLowerCase();
  if (canon === "private_pay" || canon === "private_pay_full_private_pay") return true;
  return /private\s*pay|resident'?s\s+portion/i.test(String(displayName ?? ""));
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    // ── Caller check. Runs BEFORE the body is read and BEFORE the service-role
    //    client exists, on a client that carries only the caller's own token. ────
    const access = await authorizeReceiptCaller({
      authHeader: req.headers.get("Authorization"),
      userClientFor: (token) => createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        {
          global: { headers: { Authorization: `Bearer ${token}` } },
          auth: { persistSession: false, autoRefreshToken: false },
        },
      ) as any,
    });
    if (!access.ok) return json({ ...NOT_ALLOWED_BODY });

    const body = await req.json().catch(() => ({}));
    const payment_id = (body as any).payment_id;
    const group_by_reference = (body as any).group_by_reference === true;
    // Optional delivery param. When absent → render-only (unchanged, read-only).
    const emailToRaw = (body as any).email_to;
    const wantsEmail = emailToRaw !== undefined && emailToRaw !== null && emailToRaw !== "";
    if (!payment_id) return json({ ok: false, error: "payment_id required" });
    // Validate the recipient up front, before any rendering work, so a bad
    // address fails fast with a clear message and never reaches Resend.
    if (wantsEmail && !isPlausibleEmail(emailToRaw)) {
      return json({ ok: false, error: "A valid recipient email is required" });
    }

    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── Email preflight: refuse BEFORE reading any payment data when the sandbox is
    //    off and live sending has not been approved in writing. The value read here
    //    is the one the send block below uses. ──────────────────────────────────────
    let emailSandboxOn = true;
    if (wantsEmail) {
      const { data: cfg } = await supa
        .from("app_config").select("value").eq("key", "email_sandbox").maybeSingle();
      const decision = emailDeliveryDecision(cfg?.value);
      if (!decision.allowed) return json({ ...EMAIL_NOT_ENABLED_BODY });
      emailSandboxOn = decision.sandbox;
    }

    // ── Load the anchor payment. Exclude soft-deleted rows (is_soft_deleted is
    //    the only soft-delete flag on accounting_payment — confirmed against the
    //    schema and every read path in the app). ──────────────────────────────
    const { data: anchor, error: pErr } = await supa
      .from("accounting_payment").select("*").eq("id", payment_id).maybeSingle();
    if (pErr) throw pErr;
    if (!anchor) return json({ ok: false, error: "payment not found" });
    if (anchor.is_soft_deleted) return json({ ok: false, error: "payment is voided" });

    // ── Assemble the payment set for this receipt. ────────────────────────────
    // Grouped (split-check) receipt: all LIVE payments for the same resident that
    // share this exact reference_number and payment_date. Otherwise just the one.
    let paymentRows: any[] = [anchor];
    const ref = String(anchor.reference_number ?? "").trim();
    if (group_by_reference && ref && anchor.resident_id) {
      const { data: siblings, error: sErr } = await supa
        .from("accounting_payment")
        .select("*")
        .eq("resident_id", anchor.resident_id)
        .eq("reference_number", anchor.reference_number)
        .eq("payment_date", anchor.payment_date);
      if (sErr) throw sErr;
      // PR2: a surcharge / processing-fee row is a SIBLING by every field this
      // query matches on — same resident, same reference_number (the invoice
      // number), same payment_date — because stripe-webhook writes it that way.
      // It is NOT part of the payment the family made, and the receipt total is
      // a plain sum of these rows, so leaving it in would print an "Amount
      // received" that overstates what was applied to care. Fee rows are
      // excluded here by design; the fee is disclosed at checkout, not on the
      // care receipt.
      const live = (siblings ?? []).filter((r) => !r.is_soft_deleted && isCarePayment(r));
      if (live.length) {
        // Anchor first, then the remaining siblings (stable, deterministic order).
        const rest = live.filter((r) => r.id !== anchor.id);
        rest.sort((a, b) => String(a.id).localeCompare(String(b.id)));
        paymentRows = [anchor, ...rest];
      }
    }

    // ── Batch-resolve invoices for every payment, then facilities from those
    //    invoices (facility derives from the INVOICE, never the resident). ──────
    const invoiceIds = [...new Set(paymentRows.map((p) => p.invoice_id).filter(Boolean))] as string[];
    const invoiceById: Record<string, any> = {};
    if (invoiceIds.length) {
      const { data: invs } = await supa
        .from("accounting_invoice").select("*").in("id", invoiceIds);
      for (const inv of invs ?? []) invoiceById[inv.id] = inv;
    }
    const facilityIds = [
      ...new Set(Object.values(invoiceById).map((i: any) => i.facility_id).filter(Boolean)),
    ] as string[];
    const facilityById: Record<string, any> = {};
    if (facilityIds.length) {
      const { data: facs } = await supa
        .from("facility").select("*").in("id", facilityIds);
      for (const f of facs ?? []) facilityById[f.id] = f;
    }

    // Header facility: from the anchor payment's invoice, else the first payment
    // in the set that resolves to a facility. NEVER from the resident.
    const facilityForPayment = (p: any) => {
      const inv = p.invoice_id ? invoiceById[p.invoice_id] : null;
      return inv?.facility_id ? facilityById[inv.facility_id] : null;
    };
    let headerFacility = facilityForPayment(anchor);
    if (!headerFacility) {
      for (const p of paymentRows) {
        const f = facilityForPayment(p);
        if (f) { headerFacility = f; break; }
      }
    }
    const facilityName = cleanFacilityName(headerFacility?.name) || "Sacramento Senior Care";
    const facilityAddr = headerFacility?.address ?? "";

    // ── Resident + payer display names. ───────────────────────────────────────
    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).maybeSingle()).data : null;
    const resident = await fetchOne("resident", anchor.resident_id);
    const payerAlias = await fetchOne("payer_alias", anchor.payer_alias_id);

    const residentName = resident
      ? `${resident.first_name ?? ""} ${resident.last_name ?? ""}`.trim()
      : "";
    // payer_alias.alias is the human display label; canonical is the machine key.
    // MasterCare's two canonicals collapse to a single friendly "MasterCare".
    let payerName = String(payerAlias?.alias ?? "").trim();
    if (!payerName) {
      const canon = String(payerAlias?.canonical ?? "");
      if (canon === "mastercare_long_term" || canon === "mastercare_recuperative") payerName = "MasterCare";
      else payerName = canon;
    }

    // RECEIVED FROM must name a PERSON or a real org — never a payer-category
    // bucket. For resident-paid payments the payer alias is "Private Pay
    // (Resident's Portion)" / "Private Pay (Full)" (canonical private_pay /
    // private_pay_full_private_pay), which would print a category label instead
    // of who actually paid. In that case use the resident's own name. Real org
    // payers (Kaiser, Sutter, MasterCare, ASC, ILS, Alta, ...) keep their name.
    let receivedFromName = payerName;
    if (isPayerCategoryLabel(payerAlias?.canonical, payerName)) {
      receivedFromName = residentName || payerName;
    }
    if (!receivedFromName) receivedFromName = residentName; // final fallback per spec

    // ── Receipt identity + money. ─────────────────────────────────────────────
    const receiptNo = "RCPT-" + String(anchor.id).replace(/-/g, "").slice(0, 8).toUpperCase();
    const dateReceived = anchor.payment_date ?? "";
    const total = paymentRows.reduce((s, p) => s + Number(p.amount ?? 0), 0);
    const isMulti = paymentRows.length > 1;

    // One "Applied To" line per payment: its invoice number + the amount applied
    // to that invoice (1 payment = 1 invoice, so amount applied === payment.amount).
    const appliedLines = paymentRows.map((p) => {
      const inv = p.invoice_id ? invoiceById[p.invoice_id] : null;
      return {
        invoice_number: inv?.number || (p.invoice_id ? "—" : "Cash on account"),
        amount: Number(p.amount ?? 0),
      };
    });

    // ── Render (pdf-lib, same layout primitives as render-invoice-pdf). ────────
    const pdf  = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const W = 612, M = 50;
    const t = (s: string, x: number, y: number, size = 10, f = font, color = DARK) =>
      page.drawText(String(s ?? ""), { x, y, size, font: f, color });

    // Green letterhead: facility (DBA/display) name on the left, RECEIPT on the right.
    page.drawRectangle({ x: 0, y: 742, width: W, height: 50, color: GREEN });
    t(facilityName, M, 760, 16, bold, rgb(1, 1, 1));
    t("RECEIPT", W - M - bold.widthOfTextAtSize("RECEIPT", 18), 758, 18, bold, rgb(1, 1, 1));

    let y = 715;
    // Meta block (right column): receipt no, date received, method, reference.
    const metaX = W - M - 200;
    const refLabel = anchor.method === "check" ? "Check #" : "Reference #";
    const meta: [string, string][] = [
      ["Receipt No", receiptNo],
      ["Date Received", dateReceived],
      ["Method", methodLabel(anchor.method)],
      [refLabel, ref || "—"],
    ];
    let my = y;
    for (const [k, v] of meta) { t(k, metaX, my, 9, bold, GRAY); t(v, metaX + 78, my, 9, font, DARK); my -= 15; }

    // FROM: the receiving facility (DBA/display name + address).
    t("FROM", M, y, 9, bold, GRAY); y -= 14;
    t(facilityName, M, y, 10, font); y -= 13;
    if (facilityAddr) { t(facilityAddr, M, y, 9, font, GRAY); y -= 12; }
    y -= 8;

    // RECEIVED FROM: payer org, or the resident for payer-category labels.
    t("RECEIVED FROM", M, y, 9, bold, GRAY); y -= 14;
    t(receivedFromName || "—", M, y, 10, font); y -= 13;

    // Resident strip.
    const stripTop = Math.min(y, my) - 20;
    const stripH = 38;
    page.drawRectangle({ x: M, y: stripTop - stripH, width: W - 2 * M, height: stripH, color: LIGHT });
    t("RESIDENT", M + 10, stripTop - 14, 8, bold, GRAY);
    t(residentName || "—", M + 10, stripTop - 28, 10, font);
    t("DATE RECEIVED", M + 300, stripTop - 14, 8, bold, GRAY);
    t(dateReceived || "—", M + 300, stripTop - 28, 10, font);
    y = stripTop - stripH - 26;

    // APPLIED TO table: one line per invoice (invoice #, amount applied).
    t("APPLIED TO", M, y, 9, bold, GRAY); y -= 12;
    const colInv = M, colAmt = W - M - 90;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: GREEN }); y -= 14;
    t("INVOICE", colInv, y, 8, bold, GRAY);
    const appliedHdr = "AMOUNT APPLIED";
    t(appliedHdr, W - M - bold.widthOfTextAtSize(appliedHdr, 8), y, 8, bold, GRAY);
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: GRAY }); y -= 16;
    for (const line of appliedLines) {
      t(String(line.invoice_number).slice(0, 48), colInv, y, 9, font);
      const vs = money(line.amount);
      t(vs, W - M - font.widthOfTextAtSize(vs, 9), y, 9, font);
      y -= 16; if (y < 160) break;
    }
    // TOTAL row only when there is more than one applied line.
    if (isMulti) {
      y -= 2;
      page.drawLine({ start: { x: colAmt - 40, y }, end: { x: W - M, y }, thickness: 0.5, color: GRAY }); y -= 16;
      t("TOTAL", colAmt - 40, y, 10, bold, DARK);
      const ts = money(total);
      t(ts, W - M - bold.widthOfTextAtSize(ts, 10), y, 10, bold, DARK);
      y -= 20;
    } else {
      y -= 6;
    }

    // AMOUNT RECEIVED — prominent.
    y -= 10;
    page.drawRectangle({ x: M, y: y - 8, width: W - 2 * M, height: 34, color: LIGHT });
    t("AMOUNT RECEIVED", M + 10, y + 8, 11, bold, GREEN);
    const amtStr = money(total);
    t(amtStr, W - M - 10 - bold.widthOfTextAtSize(amtStr, 16), y + 3, 16, bold, GREEN);
    y -= 40;

    // Footer block — auto-filled, no blank signature lines.
    t("Received By:", M, y, 9, bold, GRAY); t(facilityName, M + 70, y, 9, font, DARK); y -= 14;
    t("Date:", M, y, 9, bold, GRAY);        t(dateReceived || "—", M + 70, y, 9, font, DARK); y -= 24;

    // Footnote.
    t("Please retain this receipt for your records.", M, Math.max(y, 60), 8, font, GRAY);

    const bytes = await pdf.save();
    // base64-encode without blowing the call stack on large byte arrays.
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const pdf_base64 = btoa(binary);

    // ── Email delivery (only when email_to was supplied). ─────────────────────
    // Renders the SAME PDF above, then sends it via Resend. The sandbox + from
    // mechanism is copied verbatim from send-invoices: sandbox is read from
    // app_config.email_sandbox (default "on"), and when ON the recipient is
    // OVERRIDDEN to the BOOKKEEPING inbox regardless of the requested address.
    // NO database writes happen here — this is fire-and-report.
    if (wantsEmail) {
      const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
      if (!RESEND) return json({ ok: false, error: "Resend key missing" });

      // Sandbox flag — the value read by the preflight above (value !== "off" ⇒ on,
      // the same reading send-invoices uses).
      const sandbox = emailSandboxOn;

      const requestedTo = String(emailToRaw).trim();
      const to = sandbox ? BOOKKEEPING : [requestedTo];

      // Sender name mirrors send-invoices: bed-lease facilities send as
      // "Sacramento Senior Care"; all others as the clean facility name.
      const senderName = headerFacility?.facility_type === "bed_lease"
        ? "Sacramento Senior Care"
        : (facilityName || "Sacramento Senior Care");
      const fromHeader = `"${senderName.replace(/"/g, "")}" <${FROM_ADDRESS}>`;

      const invoiceNumbers = appliedLines
        .map((l) => l.invoice_number)
        .filter((n) => n && n !== "—");
      const invoiceLabel = invoiceNumbers.length ? invoiceNumbers.join(", ") : "—";
      const subject =
        (sandbox ? "[SANDBOX] " : "") +
        `Payment Receipt — ${facilityName} — ${dateReceived || ""}`.trim();

      // Short, plain body — receipt attached, amount, invoice number(s), facility.
      const html =
        `<p>Attached is your payment receipt from <b>${facilityName}</b>.</p>` +
        `<p>Amount received: <b>${money(total)}</b><br>` +
        `Invoice${invoiceNumbers.length > 1 ? "s" : ""}: ${invoiceLabel}<br>` +
        `Date received: ${dateReceived || "—"}</p>` +
        `<p>Please retain this receipt for your records.</p>` +
        (sandbox
          ? `<hr><p style="color:#888">SANDBOX — in production this would go to: ${requestedTo}</p>`
          : "");

      const payload: Record<string, unknown> = {
        from: fromHeader,
        to,
        subject,
        html,
        attachments: [{ filename: `${receiptNo}.pdf`, content: pdf_base64 }],
      };
      if (!sandbox) payload.bcc = BOOKKEEPING;

      const send = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const sj = await send.json().catch(() => ({}));
      if (!send.ok) return json({ ok: false, error: "resend error: " + JSON.stringify(sj) });

      return json({ ok: true, sent: true, to, sandboxed: sandbox });
    }

    return json({
      ok: true,
      pdf_base64,
      filename: `${receiptNo}.pdf`,
      receipt_no: receiptNo,
      payment_ids: paymentRows.map((p) => p.id),
    });
  } catch (err) {
    return json({ ok: false, error: String((err as Error)?.message ?? err) });
  }
});
