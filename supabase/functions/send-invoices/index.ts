// send-invoices — the live invoice sender.
//
// THREE WORDINGS, one send path:
//   default        "Please find attached invoice …"
//   reminder:true  "This is a friendly reminder … due in N days"
//   past due       driven by accounting_invoice.pending_past_due_notice, which
//                  run_late_fees sets when it adds a fee.
//
// LATE-FEE LINE ON THE FINAL REMINDER — only where the fee is genuinely
// chargeable (profile has it enabled AND due_date >= late_fee_effective_from).
// Warning about a fee that will not be charged is a bluff, and the first time
// it is not charged every later warning stops meaning anything.
//
// ARREARS BLOCK — where the payer has older unpaid invoices, every send carries
// a WHAT IS OWED block: current period, past due balance, the plan instalment
// where there is one, and the past-due invoices listed. Presentation only; it
// changes no total and creates no second receivable.
//
// A REMINDER LEAVES THE INVOICE'S DELIVERY STATE AS IT FOUND IT.
// The claim below stamps delivery_status = 'sending' on every invoice it
// works on, reminders included. A reminder-only send never writes 'sent'
// (that would stamp a new delivered_at for an email that was not the
// invoice), so before this fix the invoice was left in 'sending' — and the
// blanket sweep re-emailed the ORIGINAL invoice 15 minutes later as a
// "stale send". A failed reminder was marked 'failed', which the sweep also
// retries with the original wording. Now the status (and the attempt count)
// captured before the claim is put back after the reminder, whether it was
// sent or not. The normal send path and the past-due notice are unchanged.
//
// The sweep's stale-'sending' retry also skips any invoice that already has
// delivered_at AND resend_id: it was delivered once, and a stuck claim on it
// is not a reason to email the payer the same invoice again.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { loadArrearsBlock, arrearsBlockHtml } from "../_shared/invoiceArrears.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...corsHeaders } });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM_ADDRESS = "billing@sacseniorcarecrm.com";
const PAY_PORTAL_BASE = (Deno.env.get("PAY_PORTAL_BASE_URL") ?? "https://sacseniorcarecrm.com").replace(/\/+$/, "");

const mintPayToken = (): string =>
  crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);

// PostgREST filter: true unless the invoice was already delivered once
// (delivered_at AND resend_id both set). Used only by the blanket sweep's
// stale-'sending' retry.
const NOT_PREVIOUSLY_DELIVERED = "or(delivered_at.is.null,resend_id.is.null)";

const money = (n: unknown) => Number(n ?? 0).toFixed(2);

const usDate = (d: string | null | undefined): string => {
  if (!d) return "";
  const m = String(d).slice(0, 10).split("-");
  return m.length === 3 ? `${m[1]}/${m[2]}/${m[0]}` : String(d);
};

const addDays = (d: string, n: number): string => {
  const dt = new Date(String(d).slice(0, 10) + "T00:00:00Z");
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
};

async function issuePayLinkToken(supa: any, inv: any): Promise<string | null> {
  const nowIso = new Date().toISOString();
  const { data: existing } = await supa.from("invoice_pay_link")
    .select("token").eq("invoice_id", inv.id).eq("status", "issued")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (existing?.token) {
    await supa.from("invoice_pay_link").update({ sent_at: nowIso }).eq("token", existing.token);
    return existing.token;
  }
  const token = mintPayToken();
  const { error } = await supa.from("invoice_pay_link").insert({
    token, invoice_id: inv.id, llc_id: inv.llc_id, status: "issued", sent_at: nowIso,
  });
  if (error) {
    console.warn(`[send-invoices] pay-link mint failed (non-blocking) for ${inv.number}: ${error.message}`);
    return null;
  }
  return token;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!RESEND) return json({ ok: false, error: "Resend key missing" }, 500);

    const supa = createClient(SUPA_URL, SVC);

    const isReminder = (body as any).reminder === true;
    const daysUntilDue = Number.isFinite(Number((body as any).days_until_due))
      ? Number((body as any).days_until_due) : null;

    let lateFeeFrom: string | null = null;
    try {
      const { data: lf } = await supa.from("app_config").select("value")
        .eq("key", "late_fee_effective_from").maybeSingle();
      lateFeeFrom = lf?.value ? String(lf.value).slice(0, 10) : null;
    } catch (_) { lateFeeFrom = null; }

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();

    let actorEmail: string | null = null;
    let actorId: string | null = null;
    let actorSource = "unknown";

    if (!jwt) actorSource = "none";
    else if (jwt === SVC) actorSource = "system_cron";
    else {
      try {
        const { data, error } = await supa.auth.getUser(jwt);
        if (!error && data?.user) {
          actorEmail = data.user.email ?? null; actorId = data.user.id ?? null; actorSource = "user";
        } else actorSource = "unresolved";
      } catch (_) { actorSource = "unresolved"; }
    }

    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const forceReal = (body as any).force_real === true;
    const singleId = (body as any).invoice_id ?? null;
    const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;

    if (forceReal && !singleId && !idList) {
      return json({ ok: false, error: "force_real requires invoice_id or invoice_ids — refusing to real-send a blanket sweep" }, 400);
    }

    const isBlanketSweep = !forceReal && !singleId && !idList;

    if (isBlanketSweep) {
      const cronToken = Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "";
      const supplied = typeof (body as any).cron_token === "string" ? (body as any).cron_token : "";
      if (!cronToken || supplied !== cronToken) {
        return json({ ok: false, error: "blanket sweep requires a valid cron_token" }, 401);
      }
      if (sandbox) return json({ ok: true, skipped: "sandbox_on", sandbox: true, sent: 0, failed: 0 });
    }

    const STALE_MS = 15 * 60 * 1000;
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - STALE_MS).toISOString();
    const isExplicit = Boolean(singleId || idList);

    let q = supa.from("accounting_invoice").select("*");
    if (singleId) q = q.eq("id", singleId);
    else if (idList) q = q.in("id", idList);
    else q = q.or(
      `and(delivery_status.eq.queued,scheduled_send_at.lte.${nowIso}),` +
      `and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso},${NOT_PREVIOUSLY_DELIVERED}),` +
      `and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5))`
    );
    const { data: invs, error: e1 } = await q.limit(isBlanketSweep ? 25 : 200);
    if (e1) return json({ ok: false, error: e1.message }, 500);
    if (!invs || invs.length === 0) return json({ ok: true, sandbox, force_real: forceReal, sent: 0, failed: 0, note: "nothing to send" });

    const requirePriorSend = (body as any).require_prior_send === true;
    if (requirePriorSend && singleId) {
      const target = invs[0];
      if (!Boolean(target?.resend_id || target?.delivered_at)) {
        return json({ ok: false, error: `Invoice ${target?.number ?? singleId} has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time, or upload it to the payer's portal.` }, 422);
      }
    }

    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).single()).data : null;

    const results: any[] = [];
    let sent = 0, failed = 0;

    for (const inv of invs) {
      let reminderRestore: (() => Promise<void>) | null = null;
      try {
        if (!isExplicit && (inv.delivery_attempts ?? 0) >= 5) {
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required",
            last_delivery_error: `delivery attempt cap reached (${inv.delivery_attempts} attempts) — manual delivery required`,
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "attempt_cap_reached" }); failed++; continue;
        }

        // Reminder-only sends must not change delivery state. Capture it
        // BEFORE the claim overwrites it; restoreAfterReminder() puts it back.
        // A past-due notice sent with reminder:true is a real notice and
        // keeps the normal path (it writes 'sent' and clears the flag).
        const reminderOnly = isReminder && inv.pending_past_due_notice !== true;
        const priorStatus = inv.delivery_status ?? null;
        const priorAttempts = inv.delivery_attempts ?? null;
        const restoreAfterReminder = async () => {
          // Only undo our own claim: if something else moved the row off
          // 'sending' meanwhile, leave it alone.
          const { error: restoreErr } = await supa.from("accounting_invoice").update({
            delivery_status: priorStatus, delivery_attempts: priorAttempts,
          }).eq("id", inv.id).eq("delivery_status", "sending");
          if (restoreErr) console.warn(`[send-invoices] reminder status restore failed for ${inv.number}: ${restoreErr.message}`);
        };

        let claimQ = supa.from("accounting_invoice").update({
          delivery_status: "sending",
          delivery_attempts: isExplicit ? 1 : (inv.delivery_attempts ?? 0) + 1,
          last_delivery_attempted_at: new Date().toISOString(),
        }).eq("id", inv.id);
        if (isExplicit) claimQ = claimQ.or(`delivery_status.neq.sending,last_delivery_attempted_at.lt.${staleIso},last_delivery_attempted_at.is.null`);
        else claimQ = claimQ.or(`delivery_status.eq.queued,and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso},${NOT_PREVIOUSLY_DELIVERED}),and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5))`);
        const { data: claimed } = await claimQ.select("id");
        if (!claimed || claimed.length === 0) {
          results.push({ number: inv.number, status: "skipped_already_claimed", reason: "already sending (claimed by another run within the last 15 minutes)" });
          continue;
        }
        // Claimed: from here on a reminder-only send restores on every exit.
        if (reminderOnly) reminderRestore = restoreAfterReminder;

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

        // Non-blocking: an invoice without the arrears block is a worse invoice,
        // but one that fails to render is a delivery that never happens.
        const arrears = await loadArrearsBlock(supa, inv);

        const facilityName = (fac?.name ?? "").replace(/^#\d+\s*/, "").trim();
        const senderName = (fac?.facility_type === "bed_lease") ? "Sacramento Senior Care" : (facilityName || "Sacramento Senior Care");
        const fromHeader = `"${senderName.replace(/"/g, "")}" <${FROM_ADDRESS}>`;

        const stored = inv.delivery_email ? String(inv.delivery_email).trim() : "";
        const realTo = stored ? [stored]
          : (pa?.canonical === "sutter" ? ["S3vendorinvoices@sutterhealth.org"]
             : [prof?.billing_contact_email ?? prof?.payer_email ?? pa?.invoice_email ?? res?.responsible_party_email].filter(Boolean) as string[]);

        const effectiveSandbox = sandbox && !forceReal;
        const noRecipient = realTo.length === 0;

        if (!effectiveSandbox && noRecipient) {
          if (reminderRestore) {
            await reminderRestore();
            results.push({ number: inv.number, status: "no_recipient", reminder: true }); failed++; continue;
          }
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required", last_delivery_error: "no recipient email resolved",
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "no_recipient" }); failed++; continue;
        }

        const to = effectiveSandbox ? BOOKKEEPING : realTo;
        const residentName = res ? `${res.first_name ?? ""} ${res.last_name ?? ""}`.trim() : "";
        const isPastDue = inv.pending_past_due_notice === true;

        const feeAmount = Number(prof?.late_fee_amount ?? 0);
        const graceDays = Number(prof?.grace_period_days ?? 5);
        const feeChargeable = Boolean(prof?.late_fee_enabled) && feeAmount > 0
          && Boolean(lateFeeFrom) && Boolean(inv.due_date)
          && String(inv.due_date).slice(0, 10) >= (lateFeeFrom as string);
        const feeAppliesAfter = feeChargeable && inv.due_date ? addDays(inv.due_date, graceDays) : null;

        const whenPhrase = daysUntilDue === null ? ""
          : daysUntilDue === 0 ? " — due today"
          : daysUntilDue === 1 ? " — due tomorrow"
          : ` — due in ${daysUntilDue} days`;

        const subject = (effectiveSandbox ? "[SANDBOX] " : "")
          + (isPastDue  ? `Past due: invoice ${inv.number} for ${residentName}`
           : isReminder ? `Reminder: invoice ${inv.number} for ${residentName}${whenPhrase}`
                        : `Invoice ${inv.number} — ${residentName}`);

        let payUrl: string | null = null;
        let hostedCheckout = false;
        try {
          const { data: llcRow } = await supa.from("llc").select("hosted_checkout_enabled").eq("llc_id", inv.llc_id).maybeSingle();
          if (llcRow?.hosted_checkout_enabled === true) {
            const payToken = await issuePayLinkToken(supa, inv);
            if (payToken) { payUrl = `${PAY_PORTAL_BASE}/pay/${payToken}`; hostedCheckout = true; }
          }
        } catch (hostedErr) {
          console.warn(`[send-invoices] hosted checkout skipped (non-blocking) for ${inv.number}: ${hostedErr}`);
        }

        if (!hostedCheckout) {
        try {
          const STRIPE = resolveStripeKey(inv.llc_id);
          if (STRIPE) {
            const needsLink = !inv.stripe_payment_url || Number(inv.stripe_link_amount) !== Number(inv.balance);
            if (!needsLink) payUrl = inv.stripe_payment_url;
            else {
              const stripeHeaders = { "Authorization": `Bearer ${STRIPE}`, "Content-Type": "application/x-www-form-urlencoded" };
              const priceBody = new URLSearchParams();
              priceBody.set("currency", "usd");
              priceBody.set("unit_amount", String(Math.round(Number(inv.balance) * 100)));
              priceBody.set("product_data[name]", `Invoice ${inv.number} — Amount Due`);
              const priceRes = await fetch("https://api.stripe.com/v1/prices", { method: "POST", headers: stripeHeaders, body: priceBody.toString() });
              const price = await priceRes.json();
              if (!priceRes.ok || !price?.id) throw new Error("stripe price: " + JSON.stringify(price));
              const linkBody = new URLSearchParams();
              linkBody.set("line_items[0][price]", price.id);
              linkBody.set("line_items[0][quantity]", "1");
              linkBody.set("payment_method_types[0]", "card");
              linkBody.set("payment_method_types[1]", "us_bank_account");
              linkBody.set("metadata[invoice_id]", inv.id);
              linkBody.set("metadata[invoice_number]", inv.number ?? "");
              linkBody.set("metadata[llc_id]", inv.llc_id ?? "");
              linkBody.set("metadata[resident_id]", inv.resident_id ?? "");
              const linkRes = await fetch("https://api.stripe.com/v1/payment_links", { method: "POST", headers: stripeHeaders, body: linkBody.toString() });
              const link = await linkRes.json();
              if (!linkRes.ok || !link?.url || !link?.id) throw new Error("stripe link: " + JSON.stringify(link));
              payUrl = link.url;
              await supa.from("accounting_invoice").update({
                stripe_payment_url: link.url, stripe_payment_link_id: link.id,
                stripe_link_amount: inv.balance, stripe_payment_status: "unpaid",
              }).eq("id", inv.id);
            }
          }
        } catch (stripeErr) {
          console.warn(`[send-invoices] Stripe link skipped (non-blocking) for ${inv.number}: ${stripeErr}`);
        }
        }

        const feeLine = (isReminder && !isPastDue && daysUntilDue !== null && daysUntilDue <= 1 && feeChargeable)
          ? `<p style="color:#8a6d1f">Payment is due ${usDate(inv.due_date)}. A late fee of $${money(feeAmount)} applies to balances unpaid after ${usDate(feeAppliesAfter)}.</p>`
          : "";

        const opening = isPastDue
          ? `<p>Invoice <b>${inv.number}</b> for ${residentName} is now <b>past due</b>. It was due on ${usDate(inv.due_date)}.</p>`
            + `<p>A late fee has been applied to the account, and the updated invoice is attached. The amount now owing is <b>$${money(inv.balance ?? inv.total)}</b>.</p>`
            + `<p style="color:#666">If payment has already been sent, thank you — please contact us so we can apply it and review the fee.</p>`
          : isReminder
          ? `<p>This is a friendly reminder that invoice <b>${inv.number}</b> for ${residentName} `
            + (daysUntilDue === null ? "is coming due"
               : daysUntilDue === 0 ? "is due today"
               : daysUntilDue === 1 ? "is due tomorrow"
               : `is due in ${daysUntilDue} days`)
            + `. A copy is attached for your convenience.</p>`
            + `<p style="color:#666">If you have already sent payment, thank you — please disregard this notice.</p>`
          : `<p>Please find attached invoice <b>${inv.number}</b> for ${residentName}.</p>`;

        const html =
          opening +
          `<p>Amount due: <b>$${money(inv.balance ?? inv.total)}</b> &middot; Due ${usDate(inv.due_date)}</p>` +
          feeLine +
          (payUrl ? `<p style="margin:18px 0;"><a href="${payUrl}" target="_blank" style="display:inline-block;background:#C9A24B;color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 28px;border-radius:6px;">Pay Online (card or bank)</a></p>` : "") +
          arrearsBlockHtml(arrears) +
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
        const resendId = sj?.id ?? null;

        try {
          await supa.from("invoice_delivery_log").insert({
            invoice_id: inv.id, invoice_number: inv.number, resend_id: resendId,
            recipients: to, sandbox: effectiveSandbox, forced_real: forceReal,
            sent_by_email: actorEmail, sent_by_id: actorId, caller_source: actorSource,
            error: send.ok ? null : ("resend error: " + JSON.stringify(sj)).slice(0, 500),
          });
        } catch (logErr) {
          console.warn(`[send-invoices] delivery log insert failed (non-blocking) for ${inv.number}: ${logErr}`);
        }

        if (!send.ok) throw new Error("resend error: " + JSON.stringify(sj));

        if (noRecipient) {
          if (reminderRestore) {
            await reminderRestore();
            results.push({ number: inv.number, status: "no_recipient", reminder: true, note: "sandbox preview sent to bookkeeping", resend_id: resendId });
            failed++; continue;
          }
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required", last_delivery_error: "no recipient email resolved",
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "no_recipient", note: "sandbox preview sent to bookkeeping; parked for manual delivery", resend_id: resendId });
          failed++; continue;
        }

        if (isReminder && !isPastDue) {
          if (reminderRestore) await reminderRestore();
          results.push({ number: inv.number, status: "sent", reminder: true, arrears: Boolean(arrears) || undefined, from: fromHeader, to, resend_id: resendId });
        } else {
          await supa.from("accounting_invoice").update({
            delivery_status: "sent", delivered_at: new Date().toISOString(),
            resend_id: resendId, pending_past_due_notice: false,
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "sent", past_due: isPastDue || undefined, arrears: Boolean(arrears) || undefined, from: fromHeader, to, bcc: (!effectiveSandbox ? BOOKKEEPING : null), resend_id: resendId });
        }
        sent++;
      } catch (err) {
        try {
          if (reminderRestore) {
            // A failed reminder is not a failed invoice delivery: put the
            // status back so the sweep does not retry it with invoice wording.
            // The error is kept in invoice_delivery_log / the caller's log.
            await reminderRestore();
          } else {
            await supa.from("accounting_invoice").update({
              delivery_status: "failed", last_delivery_error: String(err).slice(0, 500),
            }).eq("id", inv.id);
          }
        } catch (updErr) {
          console.warn(`[send-invoices] failed to mark invoice ${inv.number} as failed: ${updErr}`);
        }
        results.push({ number: inv.number, status: "failed", error: String(err) });
        failed++;
      }
    }

    return json({ ok: true, sandbox, force_real: forceReal, reminder: isReminder, actor_source: actorSource, sent_by_email: actorEmail, sent, failed, results });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
