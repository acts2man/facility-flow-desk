/**
 * processInvoiceDelivery (Supabase Edge Function)
 *
 * Generates the invoice PDF and emails it (via Resend) to the invoice's delivery
 * address, then stamps delivery_status. NEW in this PR: just before building the
 * email it ensures a Stripe Payment Link exists for the invoice's exact balance
 * (on that invoice's LLC connected account) and renders a "Pay Online (card or
 * bank)" button in the email near the amount due. The CRM remains the source of
 * truth for the invoice document — Stripe is only the pay rail.
 *
 * ⚠️ RECONSTRUCTION NOTE (read before deploying):
 *   The original processInvoiceDelivery was a Base44 function
 *   (base44/functions/processInvoiceDelivery/entry.ts) that was DELETED from git
 *   in commit 9877260 during the Supabase strangler migration. Its live successor
 *   runs deployed-only on Supabase (like crm-send-messages / send-mc-notification,
 *   whose sources are also not tracked in this repo). This file is a FAITHFUL PORT
 *   of that deleted Base44 source (commit 266eb45) to the Supabase Edge idiom
 *   (matching supabase/functions/submit-wrap-packet/index.ts) PLUS the Stripe
 *   additions. It has NOT been reconciled against the live deployed version and is
 *   UNVERIFIED at runtime here. Before `supabase functions deploy`, diff this
 *   against the deployed function and port ONLY the two clearly marked Stripe
 *   blocks ("STRIPE PAY LINK" + "PAY ONLINE BUTTON") into the live source so no
 *   existing delivery behavior is lost.
 *
 * HARD CONSTRAINTS honored: this function changes NO invoice amount, schedule, or
 * status math; it only adds pay-rail metadata + a button. It is a graceful no-op
 * for any LLC without a stripe_connect_account_id (delivers exactly as before, no
 * button, no error). stripe_payment_status is NOT a settlement signal — final
 * paid status belongs to the separate payment-received webhook lane.
 *
 * Auth/secrets (Supabase Edge env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected service role.
 *   RESEND_API_KEY — Resend send key.
 *   STRIPE_SECRET_KEY — platform key; per-LLC connected account via Stripe-Account.
 *   TEST_MODE / TEST_EMAIL_OVERRIDE — optional email redirect for testing.
 *
 * CONTRACT:
 *   Request  body : { invoice_id: uuid, delivery_email?: string }
 *   Response body (HTTP 200): { success: boolean, invoice_id, delivery_status?,
 *                               email?, messageId?, reason?, error? }
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { jsPDF } from "npm:jspdf@4.0.0";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Always answer 200 + JSON so callers read { success, error } instead of a
// generic non-2xx FunctionsHttpError (repo convention — see submit-wrap-packet).
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function formatFacilityDisplayName(rawName: string): string {
  if (!rawName) return "";
  return rawName.replace(/^#\d+\s*/, "").trim();
}

function cleanNameForPayable(rawName: string): string {
  if (!rawName) return "";
  return rawName
    .replace(/^#\d+\s*/, "")
    .replace(/\s+(I{1,3}|IV|V?I{0,3}|VI{0,3}|I?X)$/i, "")
    .trim();
}

async function markFailed(
  supabase: ReturnType<typeof createClient>,
  invoice_id: string,
  reason: string,
  currentAttempts = 0,
) {
  console.error(`[processInvoiceDelivery] FAILED invoice ${invoice_id}: ${reason}`);
  try {
    await supabase
      .from("accounting_invoice")
      .update({
        delivery_status: "failed",
        delivery_attempts: (currentAttempts || 0) + 1,
        last_delivery_attempted_at: new Date().toISOString(),
        last_delivery_error: String(reason).slice(0, 500),
        notes: `Delivery failed: ${reason}`,
      })
      .eq("id", invoice_id);
  } catch {
    // best-effort
  }
}

// ─── STRIPE PAY LINK (keep in sync with createInvoicePaymentLink/index.ts) ────
//
// Create a one-off Price + Payment Link on a connected account. Returns
// { url, id } or throws. Pure network + arithmetic; no DB writes. This is an
// inlined copy because this codebase deliberately avoids inter-function calls
// (each edge function is self-contained and separately deployed).
async function createStripePaymentLink(opts: {
  stripeSecretKey: string;
  connectedAccountId: string;
  amountDue: number; // dollars
  invoiceNumber: string;
  invoiceId: string;
  llcId: string;
  residentId: string | null;
}): Promise<{ url: string; id: string }> {
  const unitAmount = Math.round(opts.amountDue * 100); // cents
  if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
    throw new Error(`Invalid amount due for Stripe link: ${opts.amountDue}`);
  }
  const stripeHeaders = {
    Authorization: `Bearer ${opts.stripeSecretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
    "Stripe-Account": opts.connectedAccountId,
  };

  const priceBody = new URLSearchParams();
  priceBody.set("currency", "usd");
  priceBody.set("unit_amount", String(unitAmount));
  priceBody.set(
    "product_data[name]",
    `Invoice ${opts.invoiceNumber || opts.invoiceId} — Amount Due`,
  );
  const priceResp = await fetch("https://api.stripe.com/v1/prices", {
    method: "POST",
    headers: stripeHeaders,
    body: priceBody.toString(),
  });
  if (!priceResp.ok) {
    const detail = await priceResp.text().catch(() => "");
    throw new Error(`Stripe price create failed (HTTP ${priceResp.status}): ${detail.slice(0, 300)}`);
  }
  const price = await priceResp.json();
  if (!price?.id) throw new Error("Stripe price create returned no id");

  const linkBody = new URLSearchParams();
  linkBody.set("line_items[0][price]", price.id);
  linkBody.set("line_items[0][quantity]", "1");
  linkBody.set("payment_method_types[0]", "card");
  linkBody.set("payment_method_types[1]", "us_bank_account");
  linkBody.set("metadata[invoice_id]", opts.invoiceId);
  linkBody.set("metadata[invoice_number]", opts.invoiceNumber || "");
  linkBody.set("metadata[llc_id]", opts.llcId || "");
  linkBody.set("metadata[resident_id]", opts.residentId || "");
  const linkResp = await fetch("https://api.stripe.com/v1/payment_links", {
    method: "POST",
    headers: stripeHeaders,
    body: linkBody.toString(),
  });
  if (!linkResp.ok) {
    const detail = await linkResp.text().catch(() => "");
    throw new Error(`Stripe payment link create failed (HTTP ${linkResp.status}): ${detail.slice(0, 300)}`);
  }
  const link = await linkResp.json();
  if (!link?.url || !link?.id) throw new Error("Stripe payment link create returned no url/id");
  return { url: link.url, id: link.id };
}
// ─── END STRIPE PAY LINK ──────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
  }
  const supabase = createClient(supabaseUrl, serviceKey);

  let invoice_id: string | null = null;
  try {
    const body = await req.json().catch(() => ({}));
    invoice_id = body.invoice_id;
    const delivery_email = body.delivery_email;
    if (!invoice_id) return json({ success: false, error: "Missing invoice_id" });

    console.log(`[processInvoiceDelivery] START invoice=${invoice_id}`);

    // ── Fetch the invoice ───────────────────────────────────────────────────────
    const { data: invoice, error: invErr } = await supabase
      .from("accounting_invoice")
      .select("*")
      .eq("id", invoice_id)
      .maybeSingle();
    if (invErr) throw invErr;
    if (!invoice) return json({ success: false, error: `Invoice not found: ${invoice_id}`, invoice_id });

    // Skip portal-required invoices
    if (invoice.delivery_status === "portal_required") {
      console.log(`[processInvoiceDelivery] SKIP invoice=${invoice_id} reason=portal_required`);
      return json({ success: false, reason: "Portal upload required", invoice_id });
    }

    // Skip invoices whose payer alias requires manual portal upload
    let payerAlias: Record<string, unknown> | null = null;
    if (invoice.payer_alias_id) {
      const { data: alias } = await supabase
        .from("payer_alias")
        .select("*")
        .eq("id", invoice.payer_alias_id)
        .maybeSingle();
      payerAlias = alias || null;
      if (payerAlias?.requires_manual_portal_upload || payerAlias?.manual_only) {
        console.log(`[processInvoiceDelivery] SKIP invoice=${invoice_id} reason=payer requires manual portal upload`);
        return json({
          success: false,
          reason: "Payer requires manual portal upload — email delivery skipped",
          invoice_id,
        });
      }
    }

    // TEST_MODE: redirect all emails to internal override address
    const testMode = Deno.env.get("TEST_MODE") === "true";
    const testEmailOverride = Deno.env.get("TEST_EMAIL_OVERRIDE") || null;

    // Resolve delivery email
    const resolvedEmail = delivery_email || invoice.delivery_email;
    const emailToUse = testMode && testEmailOverride ? testEmailOverride : resolvedEmail;
    const emailSource = (testMode && testEmailOverride)
      ? "test_override"
      : delivery_email
        ? "explicit_param"
        : "invoice_stored";

    if (!emailToUse || !emailToUse.includes("@")) {
      const reason = emailToUse ? `Invalid email address: "${emailToUse}"` : "No delivery email set on invoice";
      await markFailed(supabase, invoice_id, reason, invoice.delivery_attempts || 0);
      return json({ success: false, error: reason, invoice_id });
    }

    // Mark sending
    await supabase
      .from("accounting_invoice")
      .update({ delivery_status: "sending", last_delivery_attempted_at: new Date().toISOString() })
      .eq("id", invoice_id)
      .then(() => {}, () => {});

    // ── Resolve display data ────────────────────────────────────────────────────
    let facilityName = "";
    let facilityAddress = "";
    let facilityContact = "";
    let billingEntityDisplayName = "";
    let residentName = "Resident";
    const payerName = "Valued Client";

    if (invoice.facility_id) {
      const { data: facility } = await supabase
        .from("facility")
        .select("*")
        .eq("id", invoice.facility_id)
        .maybeSingle();
      if (facility) {
        facilityName = facility.name || "";
        facilityAddress = facility.address || "";
        facilityContact = facility.administrator_contact || "";
        if (facility.billing_entity_id) {
          const { data: be } = await supabase
            .from("billing_entity")
            .select("*")
            .eq("id", facility.billing_entity_id)
            .maybeSingle();
          if (be) billingEntityDisplayName = be.display_name || "";
        }
      }
    }

    if (invoice.resident_id) {
      const { data: resident } = await supabase
        .from("resident")
        .select("*")
        .eq("id", invoice.resident_id)
        .maybeSingle();
      if (resident) {
        residentName = `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Resident";
      }
    }

    const { data: lineItemsData } = await supabase
      .from("invoice_line_item")
      .select("*")
      .eq("invoice_id", invoice_id);
    const lineItems = lineItemsData || [];

    const displayFacilityName = formatFacilityDisplayName(facilityName);

    // Sutter-specific routing flags + approver/PO lookup.
    const isSutter = payerAlias?.canonical === "sutter";
    let approverName = "Valentino Walker";
    let poNumber: string | null = null;
    if (isSutter && invoice.billing_profile_id) {
      const { data: bp } = await supabase
        .from("billing_profile")
        .select("*")
        .eq("id", invoice.billing_profile_id)
        .maybeSingle();
      if (bp?.approver_name?.trim()) approverName = bp.approver_name.trim();
      poNumber = bp?.purchase_order_number?.trim() || null;
    }

    // ── PDF (inlined jsPDF — faithful to the deleted Base44 generator) ───────────
    const pdf = new jsPDF();
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 15;
    let yPos = margin;

    pdf.setFontSize(20);
    pdf.setTextColor(0, 51, 102);
    pdf.text(displayFacilityName || "Care Facility", margin, yPos);
    yPos += 10;

    pdf.setFontSize(10);
    pdf.setTextColor(100, 100, 100);
    if (facilityAddress) pdf.text(facilityAddress, margin, yPos);
    yPos += 5;
    if (facilityContact) pdf.text(`Contact: ${facilityContact}`, margin, yPos);
    yPos += 8;

    pdf.setDrawColor(200, 200, 200);
    pdf.line(margin, yPos, pageWidth - margin, yPos);
    yPos += 8;

    pdf.setFontSize(16);
    pdf.setTextColor(0, 0, 0);
    pdf.text("INVOICE", margin, yPos);
    yPos += 10;

    const rightX = pageWidth - margin - 50;
    pdf.setFontSize(10);
    pdf.text(`Invoice #: ${invoice.number || "N/A"}`, rightX, yPos); yPos += 5;
    pdf.text(`Date: ${invoice.date || "N/A"}`, rightX, yPos); yPos += 5;
    pdf.text(`Due Date: ${invoice.due_date || "N/A"}`, rightX, yPos); yPos += 8;

    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text("BILL TO:", margin, yPos);
    yPos += 5;

    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    if (isSutter) {
      const billToLines = [
        "Alta Bates Summit Medical Center",
        `Attn: ${approverName}`,
        "c/o Sutter Support Services (Invoices)",
        "P.O. Box 619110",
        "Roseville, CA 95661",
      ];
      for (const line of billToLines) {
        pdf.text(line, margin, yPos);
        yPos += 5;
      }
      yPos += 3;
    } else {
      pdf.text(invoice.delivery_email || "Email not provided", margin, yPos);
      yPos += 8;
    }

    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text("RESIDENT:", margin, yPos);
    yPos += 5;
    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    pdf.text(residentName, margin, yPos);
    yPos += 10;

    const isILS = payerAlias?.canonical === "ils";
    const col1 = margin;
    if (isILS) {
      pdf.setFillColor(240, 245, 255);
      pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 22, "F");
      pdf.setDrawColor(0, 51, 102);
      pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 22, "S");
      pdf.setFontSize(9);
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(0, 51, 102);
      pdf.text("ILS BILLING INFORMATION", col1, yPos);
      yPos += 6;
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(0, 0, 0);
      pdf.text("Service Code: H2022", col1, yPos);
      pdf.text("Modifier: U5", col1 + 60, yPos);
      yPos += 5;
      pdf.text("Place of Service: 13", col1, yPos);
      pdf.text("DX Code: R69", col1 + 60, yPos);
      yPos += 5;
      pdf.setFontSize(8);
      pdf.setTextColor(90, 90, 90);
      pdf.text("Submission deadline: within 90 days of date of service", col1, yPos);
      yPos += 8;
      pdf.setFont("helvetica", "normal");
    }

    pdf.setFontSize(10);
    pdf.setTextColor(255, 255, 255);
    pdf.setFillColor(0, 51, 102);
    const col2 = pageWidth - margin - 60;
    const col3 = pageWidth - margin - 38;
    const col4 = pageWidth - margin;
    const descMaxWidth = col2 - col1 - 6;

    pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 6, "F");
    pdf.text("Description", col1, yPos);
    pdf.text("Days", col2, yPos);
    pdf.text("Rate", col3, yPos);
    pdf.text("Amount", col4, yPos, { align: "right" });
    yPos += 7;

    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);

    if (Array.isArray(lineItems)) {
      for (let i = 0; i < lineItems.length; i++) {
        const item = lineItems[i];
        const amount = (item.quantity || 1) * (item.unit_price || 0);

        const rawDesc = item.description || "";
        const sepIdx = rawDesc.indexOf(" | ");
        const mainLabel = formatFacilityDisplayName(
          sepIdx !== -1 ? rawDesc.slice(0, sepIdx).trim() : rawDesc,
        );
        const periodLabel = sepIdx !== -1 ? rawDesc.slice(sepIdx + 3).trim() : null;

        const lineH = 5;
        const mainLines = pdf.splitTextToSize(mainLabel, descMaxWidth);
        const periodLines = periodLabel ? pdf.splitTextToSize(periodLabel, descMaxWidth) : [];
        const rowHeight = (mainLines.length + periodLines.length) * lineH + 4;

        if (yPos + rowHeight > pageHeight - 40) { pdf.addPage(); yPos = margin; }

        if (i % 2 === 0) {
          pdf.setFillColor(248, 249, 250);
          pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, rowHeight, "F");
        }

        pdf.setTextColor(0, 0, 0);
        pdf.setFontSize(9);
        pdf.text(mainLines, col1, yPos);

        if (periodLines.length > 0) {
          pdf.setTextColor(90, 90, 90);
          pdf.setFontSize(8);
          pdf.text(periodLines, col1, yPos + mainLines.length * lineH);
          pdf.setFontSize(9);
          pdf.setTextColor(0, 0, 0);
        }

        pdf.text(String(item.quantity || 1), col2, yPos);
        pdf.text(`$${(item.unit_price || 0).toFixed(2)}`, col3, yPos);
        pdf.text(`$${amount.toFixed(2)}`, col4, yPos, { align: "right" });

        yPos += rowHeight;
      }
    }

    yPos += 5;
    pdf.setDrawColor(200, 200, 200);
    pdf.line(col3 - 5, yPos, pageWidth - margin, yPos);
    yPos += 5;

    const labelCol = col3;
    const amountCol = pageWidth - margin;

    pdf.setFontSize(10);
    pdf.text("Subtotal:", labelCol, yPos);
    pdf.text(`$${(invoice.subtotal || 0).toFixed(2)}`, amountCol, yPos, { align: "right" });
    yPos += 6;

    if (invoice.tax) {
      pdf.text("Tax:", labelCol, yPos);
      pdf.text(`$${invoice.tax.toFixed(2)}`, amountCol, yPos, { align: "right" });
      yPos += 6;
    }

    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text("TOTAL DUE:", labelCol, yPos);
    pdf.setTextColor(0, 0, 0);
    pdf.text(`$${(invoice.total || 0).toFixed(2)}`, amountCol, yPos, { align: "right" });
    yPos += 10;

    const payableTo = billingEntityDisplayName || cleanNameForPayable(facilityName);
    if (payableTo) {
      pdf.setFontSize(10);
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(64, 64, 64);
      pdf.text("Make checks payable to:", margin, yPos);
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(0, 0, 0);
      pdf.text(payableTo, margin, yPos + 5);
      yPos += 14;
    }

    yPos = pageHeight - 15;
    pdf.setFontSize(8);
    pdf.setTextColor(150, 150, 150);
    pdf.text("Thank you for your business.", margin, yPos);
    pdf.text(`Generated ${new Date().toLocaleString()}`, pageWidth - margin - 70, yPos);

    const pdfBase64 = pdf.output("datauristring").split(",")[1];
    const invoiceNumber = invoice.number || "Draft";
    const total = invoice.total ?? 0;

    // ── STRIPE PAY LINK: ensure a current link exists, then build the button ─────
    // GRACEFUL NO-OP: any LLC without a connected account, or any invoice with no
    // positive balance, simply yields no button. A Stripe failure here is logged
    // and swallowed — it must NEVER block invoice delivery.
    let stripePayUrl: string | null =
      (invoice.stripe_payment_url as string | null) || null;
    try {
      const balance = Number(invoice.balance ?? 0);
      const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
      const hasValidExistingLink =
        !!invoice.stripe_payment_url &&
        invoice.stripe_link_amount != null &&
        Number(invoice.stripe_link_amount) === balance;

      if (stripeSecretKey && balance > 0 && !hasValidExistingLink && invoice.llc_id) {
        // Resolve the LLC connected account (llc_id is the TEXT code, e.g.
        // 'LLC-0001', on both accounting_invoice and the llc table's llc_id column).
        const { data: llc } = await supabase
          .from("llc")
          .select("stripe_connect_account_id")
          .eq("llc_id", invoice.llc_id)
          .maybeSingle();
        const connectedAccountId = llc?.stripe_connect_account_id || null;

        if (connectedAccountId) {
          const { url, id } = await createStripePaymentLink({
            stripeSecretKey,
            connectedAccountId,
            amountDue: balance,
            invoiceNumber: invoice.number || "",
            invoiceId: invoice_id,
            llcId: invoice.llc_id,
            residentId: invoice.resident_id || null,
          });
          stripePayUrl = url;
          // Additive write of pay-rail metadata ONLY — no amount/schedule/status.
          await supabase
            .from("accounting_invoice")
            .update({
              stripe_payment_url: url,
              stripe_payment_link_id: id,
              stripe_link_amount: balance,
              stripe_payment_status: "unpaid",
            })
            .eq("id", invoice_id);
        }
        // No connected account → leave stripePayUrl as-is (likely null): no button.
      }
    } catch (stripeErr) {
      console.warn(`[processInvoiceDelivery] Stripe link skipped (non-blocking): ${stripeErr}`);
      // Fall through: deliver the invoice exactly as before, no button.
    }

    // ── PAY ONLINE BUTTON (keep in sync with the link logic above) ──────────────
    // Rendered only when a current pay URL exists. ACH (us_bank_account) returns
    // "processing", not settled — the button is for collection, not confirmation.
    const payOnlineButtonHtml = stripePayUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;">
  <tr><td style="border-radius:6px; background:#0f766e;">
    <a href="${stripePayUrl}" target="_blank"
       style="display:inline-block; padding:12px 28px; font-family:Arial,sans-serif; font-size:15px; font-weight:bold; color:#ffffff; text-decoration:none; border-radius:6px;">
      Pay Online (card or bank)
    </a>
  </td></tr>
  <tr><td style="padding-top:6px; font-family:Arial,sans-serif; font-size:11px; color:#666;">
    Secure payment via Stripe — pay by card or US bank account (ACH).
  </td></tr>
</table>`
      : "";

    // ── Build email ──────────────────────────────────────────────────────────────
    const emailSubject = isSutter
      ? `Invoice ${invoiceNumber} — ${residentName} — Sutter Health LOA`
      : `Invoice ${invoiceNumber} from ${displayFacilityName}`;

    let emailHtml: string;
    if (isSutter) {
      emailHtml = `<html><body style="font-family: Arial, sans-serif; font-size: 14px; color: #222;">
<p>Dear Sutter Health Accounts Payable,</p>
<p>Please find attached Invoice <strong>${invoiceNumber}</strong> for LOA services rendered.</p>
<table style="border-collapse: collapse; width: 100%; max-width: 500px; margin-bottom: 16px;">
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Resident</td><td style="padding: 6px 12px;">${residentName}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Sutter Health Location</td><td style="padding: 6px 12px;">${displayFacilityName}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Approver</td><td style="padding: 6px 12px;">${approverName}</td></tr>
  ${poNumber ? `<tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">PO Number</td><td style="padding: 6px 12px;">${poNumber}</td></tr>` : ""}
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Invoice #</td><td style="padding: 6px 12px;">${invoiceNumber}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Invoice Date</td><td style="padding: 6px 12px;">${invoice.date || "N/A"}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Due Date</td><td style="padding: 6px 12px;">${invoice.due_date || "N/A"}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Amount Due</td><td style="padding: 6px 12px;"><strong>$${(total || 0).toFixed(2)}</strong></td></tr>
</table>
${payOnlineButtonHtml}
<p>The invoice PDF is attached as a separate file. Please do not send password-protected files in reply.</p>
<p>Submission is within 90 days of date of service per Sutter Health requirements.</p>
<p>Please contact us with any questions.</p>
<p>Best regards,<br><strong>${displayFacilityName}</strong><br>Sacramento Senior Care</p>
</body></html>`;
    } else {
      const plain = `Dear ${payerName},

Please find your invoice summary below for ${residentName} from ${displayFacilityName}.

Invoice #: ${invoiceNumber}
Date: ${invoice.date || "N/A"}
Due Date: ${invoice.due_date || "N/A"}
Amount Due: $${(total || 0).toFixed(2)}`.trim();
      const closing = `Please contact us if you have any questions.

Best regards,
${displayFacilityName}`.trim();
      // Amount-due block, then the Pay Online button, then the closing — so the
      // button sits right next to the amount due.
      emailHtml = `<html><body style="font-family: Arial, sans-serif; font-size: 14px; color: #222;">`
        + plain.replace(/\n/g, "<br>")
        + payOnlineButtonHtml
        + `<br>` + closing.replace(/\n/g, "<br>")
        + `</body></html>`;
    }

    // ── Attachments ──────────────────────────────────────────────────────────────
    const attachments: { filename: string; content: string; contentType: string }[] = [
      { filename: `Invoice-${invoiceNumber}.pdf`, content: pdfBase64, contentType: "application/pdf" },
    ];

    if (Array.isArray(invoice.attachment_urls) && invoice.attachment_urls.length > 0) {
      for (const url of invoice.attachment_urls) {
        try {
          let fetchUrl = url;
          if (url.includes("/storage/v1/object/")) {
            const storageMatch = url.match(/\/storage\/v1\/object\/(?:public\/)?([^/]+)\/(.+)/);
            if (storageMatch) {
              const bucket = storageMatch[1];
              const path = storageMatch[2].split("?")[0];
              const { data: signedData, error: signErr } = await supabase.storage
                .from(bucket)
                .createSignedUrl(path, 300);
              if (!signErr && signedData?.signedUrl) fetchUrl = signedData.signedUrl;
            }
          }
          const attachRes = await fetch(fetchUrl);
          if (attachRes.ok) {
            const buffer = await attachRes.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            let binary = "";
            const chunkSize = 8192;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            const base64 = btoa(binary);
            const cleanUrl = url.split("?")[0];
            const filename = decodeURIComponent(cleanUrl.split("/").pop()) || "attachment";
            attachments.push({
              filename,
              content: base64,
              contentType: attachRes.headers.get("content-type") || "application/octet-stream",
            });
          } else {
            console.warn(`[processInvoiceDelivery] Attachment fetch failed (${attachRes.status}): ${url}`);
          }
        } catch (err) {
          console.warn(`[processInvoiceDelivery] Attachment error: ${(err as Error).message} — ${url}`);
        }
      }
    }

    // ── Send via Resend ──────────────────────────────────────────────────────────
    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    if (!resendApiKey) {
      const reason = "RESEND_API_KEY not configured";
      await markFailed(supabase, invoice_id, reason, invoice.delivery_attempts || 0);
      return json({ success: false, error: reason, invoice_id });
    }

    if (testMode) {
      console.log(`[processInvoiceDelivery] TEST_MODE — redirecting email from ${resolvedEmail} to ${emailToUse}`);
    }
    console.log(`[processInvoiceDelivery] Sending invoice=${invoice_id} to ${emailToUse} (source: ${emailSource})`);

    const fromDisplayName = displayFacilityName || "Sacramento Senior Care";
    const resendPayload = {
      from: `${fromDisplayName} <Billing@sacseniorcarecrm.com>`,
      to: emailToUse,
      subject: emailSubject,
      html: emailHtml,
      attachments: attachments.map((att) => ({ filename: att.filename, content: att.content })),
    };

    const sendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${resendApiKey}` },
      body: JSON.stringify(resendPayload),
    });

    if (!sendRes.ok) {
      const errorText = await sendRes.text();
      const reason = `Email provider error: HTTP ${sendRes.status} — ${errorText.slice(0, 300)}`;
      await markFailed(supabase, invoice_id, reason, invoice.delivery_attempts || 0);
      return json({ success: false, error: reason, invoice_id });
    }

    const responseData = await sendRes.json();
    const nowIso = new Date().toISOString();

    // Mark sent and clear stale error notes
    await supabase
      .from("accounting_invoice")
      .update({
        delivery_status: "sent",
        delivery_attempts: (invoice.delivery_attempts || 0) + 1,
        last_delivery_attempted_at: nowIso,
        last_delivery_error: null,
        delivered_at: nowIso,
        delivery_method: "email",
        scheduled_send_at: null,
        delivery_email: emailToUse,
        notes: null,
      })
      .eq("id", invoice_id);

    // Audit: invoice delivered (best-effort)
    try {
      await supabase.from("billing_audit_log").insert({
        resident_id: invoice.resident_id || null,
        entity_type: "Invoice",
        entity_id: invoice_id,
        action: "edited",
        field_changes: JSON.stringify({
          action: "invoice_delivered",
          delivery_email: emailToUse,
          invoice_number: invoice.number,
          message_id: responseData.id,
          stripe_payment_url: stripePayUrl || null,
        }),
        performed_by: (body.performed_by as string) || "Automation: processInvoiceDelivery",
        performed_at: new Date().toISOString(),
        notes: `Invoice ${invoice.number} delivered to ${emailToUse}`,
      });
    } catch { /* best-effort */ }

    console.log(`[processInvoiceDelivery] SUCCESS invoice=${invoice_id} sent to ${emailToUse} — Message ID: ${responseData.id}`);

    return json({
      success: true,
      invoice_id,
      delivery_status: "sent",
      email: emailToUse,
      messageId: responseData.id,
    });
  } catch (error) {
    console.error(`[processInvoiceDelivery] UNEXPECTED ERROR invoice=${invoice_id}: ${(error as Error).message}`);
    if (invoice_id) {
      let attempts = 0;
      try {
        const { data: fetched } = await supabase
          .from("accounting_invoice")
          .select("delivery_attempts")
          .eq("id", invoice_id)
          .maybeSingle();
        attempts = fetched?.delivery_attempts || 0;
      } catch { /* best-effort */ }
      await markFailed(supabase, invoice_id, (error as Error).message, attempts);
    }
    return json({ success: false, error: (error as Error).message, invoice_id });
  }
});
