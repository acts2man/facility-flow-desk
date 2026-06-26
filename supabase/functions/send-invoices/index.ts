// send-invoices (Supabase Edge Function) — the live invoice sender.
//
// Builds the Resend invoice email (PDF via the render-invoice-pdf edge function)
// and sends it, then stamps delivery_status. This file is the deployed live
// source PLUS the Stripe "Pay Online" additions for this PR — the only changes
// versus the live source are the two clearly marked blocks:
//   1) STRIPE PAY LINK helper (module top)
//   2) the per-invoice "ensure link + render button" block inside the loop
// Everything else is the live source verbatim.
//
// The CRM stays the source of truth for the invoice document; Stripe is only the
// pay rail. The button is a GRACEFUL NO-OP for any LLC without a
// stripe_connect_account_id (email is sent exactly as before, no button, no
// error). Stripe failures are logged and swallowed — they never block delivery.
// stripe_payment_status is NOT a settlement signal (ACH returns "processing",
// not settled) — final paid status is the separate webhook lane's job.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM_ADDRESS = "billing@sacseniorcarecrm.com";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

// ─── STRIPE PAY LINK (keep in sync with createInvoicePaymentLink/index.ts) ────
//
// Create a one-off Price + Payment Link on a connected account. Returns
// { url, id } or throws. Pure network + arithmetic; no DB writes (the caller
// persists). Inlined because this codebase avoids inter-function calls — each
// edge function is self-contained and separately deployed.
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
  priceBody.set("product_data[name]", `Invoice ${opts.invoiceNumber || opts.invoiceId} — Amount Due`);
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
  try {
    const body = await req.json().catch(() => ({}));
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!RESEND) return json({ ok: false, error: "Resend key missing" }, 500);

    const supa = createClient(SUPA_URL, SVC);

    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const forceReal = (body as any).force_real === true;
    const singleId = (body as any).invoice_id ?? null;
    const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;

    if (forceReal && !singleId && !idList) {
      return json({ ok: false, error: "force_real requires invoice_id or invoice_ids — refusing to real-send a blanket sweep" }, 400);
    }

    let q = supa.from("accounting_invoice").select("*");
    if (singleId) q = q.eq("id", singleId);
    else if (idList) q = q.in("id", idList);
    else q = q.eq("delivery_status", "queued").lte("scheduled_send_at", new Date().toISOString());
    const { data: invs, error: e1 } = await q.limit(200);
    if (e1) return json({ ok: false, error: e1.message }, 500);
    if (!invs || invs.length === 0) return json({ ok: true, sandbox, force_real: forceReal, sent: 0, failed: 0, note: "nothing to send" });

    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).single()).data : null;

    const results: any[] = [];
    let sent = 0, failed = 0;

    for (const inv of invs) {
      try {
        let path = inv.pdf_url ?? `${inv.id}.pdf`;
        try {
          const gen = await fetch(`${SUPA_URL}/functions/v1/render-invoice-pdf`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SVC}` },
            body: JSON.stringify({ invoice_id: inv.id }),
          });
          const gj = await gen.json();
          if (gj?.path) path = gj.path;
        } catch (_) { /* use stored path */ }

        const dl = await supa.storage.from("invoices").download(path);
        if (dl.error || !dl.data) throw new Error("pdf download failed");
        const b64 = toBase64(new Uint8Array(await dl.data.arrayBuffer()));

        const pa = await fetchOne("payer_alias", inv.payer_alias_id);
        const prof = await fetchOne("billing_profile", inv.billing_profile_id);
        const res = await fetchOne("resident", inv.resident_id);
        const fac = await fetchOne("facility", inv.facility_id);

        // Sender name: bed-lease invoices come from Sacramento Senior Care; all others from the facility.
        const facilityName = (fac?.name ?? "").replace(/^#\d+\s*/, "").trim();
        const senderName = (fac?.facility_type === "bed_lease")
          ? "Sacramento Senior Care"
          : (facilityName || "Sacramento Senior Care");
        const fromHeader = `"${senderName.replace(/"/g, "")}" <${FROM_ADDRESS}>`;

        const stored = inv.delivery_email ? String(inv.delivery_email).trim() : "";
        const realTo = stored
          ? [stored]
          : (pa?.canonical === "sutter"
              ? ["S3vendorinvoices@sutterhealth.org"]
              : [prof?.billing_contact_email ?? prof?.payer_email ?? pa?.invoice_email ?? res?.responsible_party_email].filter(Boolean) as string[]);

        const effectiveSandbox = sandbox && !forceReal;

        if (!effectiveSandbox && realTo.length === 0) {
          await supa.from("accounting_invoice").update({ delivery_status: "manual_delivery_required" }).eq("id", inv.id);
          results.push({ number: inv.number, status: "no_recipient" }); failed++; continue;
        }

        const to = effectiveSandbox ? BOOKKEEPING : realTo;
        const residentName = res ? `${res.first_name ?? ""} ${res.last_name ?? ""}`.trim() : "";
        const subject = (effectiveSandbox ? "[SANDBOX] " : "") + `Invoice ${inv.number} — ${residentName}`;

        // ── STRIPE PAY LINK: ensure a current "Pay Online" link for this invoice ──
        // amountDue mirrors the email's "Amount due" value (balance, falling back
        // to total) so the pay page always charges exactly what the email states.
        // GRACEFUL NO-OP: any LLC without a connected account, or any non-positive
        // amount, yields no button; a Stripe error is logged and swallowed so it
        // can never block delivery. Idempotent: reuses the existing link while
        // stripe_link_amount still equals the current amount due.
        const amountDue = Number(inv.balance ?? inv.total ?? 0);
        let stripePayUrl: string | null = inv.stripe_payment_url ?? null;
        try {
          const STRIPE = Deno.env.get("STRIPE_SECRET_KEY");
          const hasValidLink = !!inv.stripe_payment_url
            && inv.stripe_link_amount != null
            && Number(inv.stripe_link_amount) === amountDue;
          if (STRIPE && amountDue > 0 && !hasValidLink && inv.llc_id) {
            // llc_id is the TEXT code (e.g. 'LLC-0001') on both accounting_invoice
            // and the llc table's llc_id column (NOT its uuid id PK).
            const llcRow = (await supa.from("llc")
              .select("stripe_connect_account_id")
              .eq("llc_id", inv.llc_id)
              .maybeSingle()).data;
            const acct = llcRow?.stripe_connect_account_id ?? null;
            if (acct) {
              const link = await createStripePaymentLink({
                stripeSecretKey: STRIPE,
                connectedAccountId: acct,
                amountDue,
                invoiceNumber: inv.number ?? "",
                invoiceId: inv.id,
                llcId: inv.llc_id,
                residentId: inv.resident_id ?? null,
              });
              stripePayUrl = link.url;
              // Additive write of pay-rail metadata ONLY — no amount/schedule/status.
              await supa.from("accounting_invoice").update({
                stripe_payment_url: link.url,
                stripe_payment_link_id: link.id,
                stripe_link_amount: amountDue,
                stripe_payment_status: "unpaid",
              }).eq("id", inv.id);
            }
            // No connected account → leave stripePayUrl null: deliver with no button.
          }
        } catch (stripeErr) {
          console.warn(`[send-invoices] Stripe link skipped (non-blocking) for ${inv.number}: ${stripeErr}`);
        }

        // Pay Online button — rendered only when a current pay URL exists.
        const payButton = stripePayUrl
          ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0;">` +
            `<tr><td style="border-radius:6px;background:#0f766e;">` +
            `<a href="${stripePayUrl}" target="_blank" style="display:inline-block;padding:12px 28px;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">Pay Online (card or bank)</a>` +
            `</td></tr>` +
            `<tr><td style="padding-top:6px;font-family:Arial,sans-serif;font-size:11px;color:#666;">Secure payment via Stripe — pay by card or US bank account (ACH).</td></tr>` +
            `</table>`
          : "";
        // ── END STRIPE PAY LINK ──────────────────────────────────────────────────

        const html =
          `<p>Please find attached invoice <b>${inv.number}</b> for ${residentName}.</p>` +
          `<p>Amount due: <b>$${Number(inv.balance ?? inv.total ?? 0).toFixed(2)}</b> &middot; Due ${inv.due_date ?? ""}</p>` +
          payButton +
          (effectiveSandbox ? `<hr><p style="color:#888">SANDBOX — in production this would go to: ${realTo.join(", ") || "(no email on file)"}</p>` : "");

        const payload: any = {
          from: fromHeader, to, subject, html,
          attachments: [{ filename: `invoice-${inv.number}.pdf`, content: b64 }],
        };
        if (!effectiveSandbox) payload.bcc = BOOKKEEPING;

        const send = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const sj = await send.json();
        if (!send.ok) throw new Error("resend error: " + JSON.stringify(sj));
        const resendId = sj?.id ?? null;

        await supa.from("accounting_invoice")
          .update({ delivery_status: "sent", delivered_at: new Date().toISOString(), resend_id: resendId })
          .eq("id", inv.id);
        results.push({ number: inv.number, status: "sent", from: fromHeader, to, bcc: (!effectiveSandbox ? BOOKKEEPING : null), resend_id: resendId });
        sent++;
      } catch (err) {
        results.push({ number: inv.number, status: "failed", error: String(err) });
        failed++;
      }
    }

    return json({ ok: true, sandbox, force_real: forceReal, sent, failed, results });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
