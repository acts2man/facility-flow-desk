// send-invoices (Supabase Edge Function) — the live invoice sender, now tracked.
//
// This is the deployed live source VERBATIM plus the Stripe "Pay Online" feature,
// confined to two contained regions inside the per-invoice loop:
//   1) the "Stripe Pay Online link" try/catch block (before `const html =`)
//   2) the gold Pay Online button inserted into the email after the amount-due line
//   3) the past-due ("WHAT IS OWED") block from ../_shared/invoiceArrears.ts,
//      inserted after the Pay Online button. It renders ONLY where the resident
//      has older unpaid invoices for this payer, so an email for an account with
//      nothing behind it is unchanged. It is PRESENTATION: it names no new
//      charge, and any instalment it quotes is collected by
//      cascade_payment_to_oldest(), not by anything this function writes.
// Nothing else changed — sandbox logic, recipients, PDF, Resend call, and status
// updates are untouched. Graceful no-op for any LLC without a Stripe key set.
//
// ⚠️ Reconcile this against the deployed send-invoices before `supabase functions
// deploy send-invoices` (this file is committed from a pasted copy of live).
//
// REQUIRED SECRETS
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//   RESEND_API_KEY (or RESEND)
//   STRIPE_SECRET_KEY_<LLC>  — per-LLC, optional (see ../_shared/resolveStripeKey.ts)
//   INVOICE_SWEEP_CRON_TOKEN — shared secret the pg_cron 'invoice-resend-sweep'
//     job must present in the request body to run a blanket sweep. Required for
//     the blanket-sweep path ONLY; the UI paths (force_real / invoice_id /
//     invoice_ids) never need it.
//
// ⚠️ verify_jwt MUST stay TRUE for this function. It performs real sends and has
// no internal role check, so the platform JWT gate is the only thing standing
// between an anonymous caller and a mass email. The cron authenticates by
// sending the service-role key in the Authorization header AND the
// INVOICE_SWEEP_CRON_TOKEN in the body — never by turning verify_jwt off.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { loadArrearsBlock, arrearsBlockHtml } from "../_shared/invoiceArrears.ts";

// CORS — the app calls this function from the browser via supabase.functions
// .invoke(). Without these headers on the RESPONSE, the browser blocks the body
// and supabase-js reports "Failed to send a request to the Edge Function" — the
// caller never sees our JSON (including error responses). Every response, success
// or error, must carry them, and the OPTIONS preflight must be answered.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM_ADDRESS = "billing@sacseniorcarecrm.com";

// ── Hosted checkout (PR1 pilot) ──────────────────────────────────────────────
// Where the family-facing pay page lives. Only ever used for an LLC whose
// llc.hosted_checkout_enabled is true; every other LLC keeps the Stripe Payment
// Link rail below, byte-for-byte unchanged.
const PAY_PORTAL_BASE = (Deno.env.get("PAY_PORTAL_BASE_URL") ?? "https://sacseniorcarecrm.com").replace(/\/+$/, "");

// Same 40-hex-char shape as the caregiver timesheet links (see
// issue-timesheet-links) — two randomUUIDs, hyphens stripped, truncated to 40.
const mintPayToken = (): string =>
  crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);

/**
 * Get this invoice's pay-link token, minting one only if it has none.
 *
 * REUSE IS THE DEFAULT, and it is safe in a way the Stripe Payment Link it
 * replaces is not: a Payment Link bakes in an amount, so a resend after a
 * partial payment needs a NEW link, which is why the legacy path below
 * re-creates one whenever stripe_link_amount drifts from the balance. A pay
 * token carries no amount at all — pay-portal reads the live balance on every
 * request — so the same token stays correct for the life of the debt, and a
 * family who kept the first email is never sent to a dead page.
 *
 * Returns null on any failure, which the caller treats as "no button on this
 * email" rather than a failed send.
 */
async function issuePayLinkToken(supa: any, inv: any): Promise<string | null> {
  const nowIso = new Date().toISOString();

  const { data: existing } = await supa.from("invoice_pay_link")
    .select("token")
    .eq("invoice_id", inv.id)
    .eq("status", "issued")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing?.token) {
    await supa.from("invoice_pay_link").update({ sent_at: nowIso }).eq("token", existing.token);
    return existing.token;
  }

  const token = mintPayToken();
  const { error } = await supa.from("invoice_pay_link").insert({
    token,
    invoice_id: inv.id,
    llc_id: inv.llc_id,
    status: "issued",
    sent_at: nowIso,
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

    // ── Caller identity ────────────────────────────────────────────────────
    // Who triggered this send. verify_jwt is TRUE, so the browser already
    // presents the operator's session token on every UI call — this block just
    // reads the identity that was already there and never used, so the ledger
    // rows below can name an actor instead of being anonymous.
    //
    // Resolved ONCE, up front, and used read-only: it gates nothing, changes no
    // send behavior, and every failure path degrades to a label rather than an
    // error. Worst case a row is logged as "unresolved" — identity is NEVER a
    // hard requirement for delivery.
    //
    //   "user"        — a real signed-in operator; email + id captured
    //   "system_cron" — the service-role key itself (pg_cron sweep), not a human
    //   "none"        — no Authorization header at all
    //   "unresolved"  — a token was presented but could not be resolved
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();

    let actorEmail: string | null = null;
    let actorId: string | null = null;
    let actorSource = "unknown";

    if (!jwt) {
      actorSource = "none";
    } else if (jwt === SVC) {
      // pg_cron authenticates with the service-role key — not a human
      actorSource = "system_cron";
    } else {
      try {
        const { data, error } = await supa.auth.getUser(jwt);
        if (!error && data?.user) {
          actorEmail = data.user.email ?? null;
          actorId = data.user.id ?? null;
          actorSource = "user";
        } else {
          actorSource = "unresolved";
        }
      } catch (_) {
        actorSource = "unresolved";
      }
    }

    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const forceReal = (body as any).force_real === true;
    const singleId = (body as any).invoice_id ?? null;
    const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;

    if (forceReal && !singleId && !idList) {
      return json({ ok: false, error: "force_real requires invoice_id or invoice_ids — refusing to real-send a blanket sweep" }, 400);
    }

    // ── Blanket-sweep gates ──────────────────────────────────────────────────
    // A "blanket sweep" is a call carrying NO force_real and NO explicit ids —
    // the automated path driven by the pg_cron job 'invoice-resend-sweep' (every
    // 10 minutes). The UI paths (force_real / invoice_id / invoice_ids) are
    // deliberate operator actions and pass through both gates untouched.
    const isBlanketSweep = !forceReal && !singleId && !idList;

    if (isBlanketSweep) {
      // (1) CRON AUTH — layered ON TOP of verify_jwt, which stays TRUE. Any
      // signed-in browser session already satisfies the platform JWT gate, so
      // without this a stray/forged UI call could trigger an unattended mass
      // send. The cron presents the service-role key in the Authorization
      // header AND this shared token in the body; nothing else may sweep.
      // Checked BEFORE the sandbox gate so an unauthorized caller never gets a
      // 200 and never learns the sandbox state.
      const cronToken = Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "";
      const supplied = typeof (body as any).cron_token === "string" ? (body as any).cron_token : "";
      if (!cronToken || supplied !== cronToken) {
        return json({ ok: false, error: "blanket sweep requires a valid cron_token" }, 401);
      }

      // (2) SANDBOX GATE (critical) — the auto-sweep must ONLY ever fire REAL
      // sends. A sandbox send goes to BOOKKEEPING but still flips the invoice
      // to 'sent', which would permanently stop it ever reaching the real payer
      // once sandbox is switched off. So while email_sandbox != 'off' the sweep
      // selects nothing and sends nothing — the whole feature ships DORMANT and
      // only wakes up when sandbox is turned off. Operator sends are unaffected:
      // they still preview through sandbox exactly as before.
      if (sandbox) {
        return json({ ok: true, skipped: "sandbox_on", sandbox: true, sent: 0, failed: 0 });
      }
    }

    // Duplicate-send guard. A row stays 'queued' for the several seconds a send
    // takes (PDF render + storage download + Stripe link + Resend), so concurrent
    // invocations could re-select and re-send it. The atomic claim below flips the
    // row to 'sending' as a compare-and-swap; anything still 'sending' after
    // STALE_MS (a crashed run) is reclaimable so it is never stranded.
    const STALE_MS = 15 * 60 * 1000;
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - STALE_MS).toISOString();

    // Explicit ID (invoice_id / invoice_ids) = deliberate operator intent.
    // Blanket sweep = automated. The two intents get different claim policies,
    // and the attempt cap is an automation backstop that the explicit path
    // resets rather than obeys.
    const isExplicit = Boolean(singleId || idList);

    let q = supa.from("accounting_invoice").select("*");
    if (singleId) q = q.eq("id", singleId);
    else if (idList) q = q.in("id", idList);
    // Blanket sweep: due-and-queued rows, PLUS rows stuck in 'sending' past the
    // stale window (a prior run crashed before reaching a terminal status),
    // PLUS 'failed' rows that have not yet burned the attempt cap — those are
    // the transient breakages (Resend 5xx, PDF render timeout) the auto-resend
    // sweep exists to clear. coalesce(delivery_attempts,0) < 5 is expressed as
    // "is null OR < 5" because PostgREST's lt. drops NULLs. Deliberately NOT
    // selected: 'manual_delivery_required' (a human owns it) and 'sent' (done).
    else q = q.or(
      `and(delivery_status.eq.queued,scheduled_send_at.lte.${nowIso}),` +
      `and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso}),` +
      `and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5))`
    );
    // Small bites on the sweep. 200 invoices of PDF render + storage download +
    // Stripe link + Resend in one invocation is what timed out at month-end,
    // stranding rows mid-flight; 25 finishes reliably and the leftovers clear on
    // the next 10-minute run. The explicit-id path keeps its original 200.
    const { data: invs, error: e1 } = await q.limit(isBlanketSweep ? 25 : 200);
    if (e1) return json({ ok: false, error: e1.message }, 500);
    if (!invs || invs.length === 0) return json({ ok: true, sandbox, force_real: forceReal, sent: 0, failed: 0, note: "nothing to send" });

    // ── Resend guard ─────────────────────────────────────────────────────────
    // A resend (require_prior_send) must have something to *re*-send. If the
    // target invoice has no prior successful send — no resend_id and no
    // delivered_at — there is nothing to resend, so refuse with a 422 and a
    // structured { error } (carried out with CORS above) rather than attempting a
    // send that would confuse "resend" with "first send". Send Now does NOT set
    // require_prior_send, so first-time delivery is unaffected. This mirrors the
    // UI-side getDeliveryCapability() gate as server-enforced defense-in-depth.
    const requirePriorSend = (body as any).require_prior_send === true;
    if (requirePriorSend && singleId) {
      const target = invs[0];
      const hasPriorSend = Boolean(target?.resend_id || target?.delivered_at);
      if (!hasPriorSend) {
        return json({
          ok: false,
          error: `Invoice ${target?.number ?? singleId} has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time, or upload it to the payer's portal.`,
        }, 422);
      }
    }

    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).single()).data : null;

    const results: any[] = [];
    let sent = 0, failed = 0;

    for (const inv of invs) {
      try {
        // ── Attempt cap ──────────────────────────────────────────────────────
        // Automation backstop ONLY: a row that has burned 5 delivery attempts is
        // parked for a human instead of looping forever. This gate does NOT apply
        // to an explicit-ID resend — that is a deliberate human action and a fresh
        // start (the claim below resets delivery_attempts to 1), so an invoice
        // parked by the cap can be recovered through the UI once the underlying
        // cause is fixed, without manual SQL.
        if (!isExplicit && (inv.delivery_attempts ?? 0) >= 5) {
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required",
            last_delivery_error: `delivery attempt cap reached (${inv.delivery_attempts} attempts) — manual delivery required`,
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "attempt_cap_reached" });
          failed++;
          continue;
        }

        // ── Atomic claim (compare-and-swap) ──────────────────────────────────
        // Flip this row to 'sending' BEFORE any slow work. Postgres row locking
        // makes the conditional UPDATE atomic: exactly one concurrent run wins
        // the claim, and any other run matches zero rows and skips. The one status
        // NEITHER path will ever claim is a FRESH 'sending' row (claimed within
        // the last 15m) — that is the in-flight/double-click guard. A STALE
        // 'sending' row (>15m, prior run crashed) is reclaimable by both paths.
        let claimQ = supa.from("accounting_invoice").update({
          delivery_status: "sending",
          // Explicit resend is a fresh start → reset the counter to 1 so the cap
          // never permanently locks a manually-retried invoice. Blanket sweep
          // increments so the automation backstop still trips at 5.
          delivery_attempts: isExplicit ? 1 : (inv.delivery_attempts ?? 0) + 1,
          last_delivery_attempted_at: new Date().toISOString(),
        }).eq("id", inv.id);
        if (isExplicit) {
          // Explicit ID = deliberate operator intent (manual resend of a lost or
          // corrected invoice), so honor it from ANY status — including 'sent' —
          // EXCEPT a fresh 'sending'. An orphaned 'sending' with no timestamp is
          // not "fresh" either, so it stays reclaimable.
          claimQ = claimQ.or(`delivery_status.neq.sending,last_delivery_attempted_at.lt.${staleIso},last_delivery_attempted_at.is.null`);
        } else {
          // Blanket sweep = automated, must stay idempotent: claim ONLY from
          // 'queued', a stale 'sending', or an under-cap 'failed'. This is where
          // the concurrency bug lived; do not weaken it. The 'failed' arm MUST
          // mirror the sweep's selection filter above — without it every failed
          // row this sweep selects would fail the compare-and-swap and report
          // 'skipped_already_claimed', making the auto-resend a no-op. It keeps
          // every property that makes the claim safe: a FRESH 'sending' is still
          // unclaimable, exactly one concurrent run wins, and delivery_attempts
          // still increments so the cap trips at 5.
          claimQ = claimQ.or(`delivery_status.eq.queued,and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso}),and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5))`);
        }
        const { data: claimed } = await claimQ.select("id");
        if (!claimed || claimed.length === 0) {
          // Surface WHY the row was skipped so the UI can show "already sending"
          // instead of failing silently. A zero-row claim here means another run
          // holds a fresh 'sending' claim on this invoice.
          results.push({
            number: inv.number,
            status: "skipped_already_claimed",
            reason: "already sending (claimed by another run within the last 15 minutes)",
          });
          continue;
        }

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
        // Resolved BEFORE the sandbox branch so it governs every path. A missing
        // recipient must never be laundered into 'sent' — not even by a sandbox
        // preview that goes to BOOKKEEPING (see the post-send guard below).
        const noRecipient = realTo.length === 0;

        if (!effectiveSandbox && noRecipient) {
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required",
            last_delivery_error: "no recipient email resolved",
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "no_recipient" }); failed++; continue;
        }

        const to = effectiveSandbox ? BOOKKEEPING : realTo;
        const residentName = res ? `${res.first_name ?? ""} ${res.last_name ?? ""}`.trim() : "";
        const subject = (effectiveSandbox ? "[SANDBOX] " : "") + `Invoice ${inv.number} — ${residentName}`;

        // ── Stripe Pay Online link (mirror of createInvoicePaymentLink) ──────────
        // Resolve THIS invoice's LLC's own standalone Stripe secret key. No key
        // configured for the LLC → payUrl stays null and the email is
        // byte-for-byte unchanged (graceful no-op for any LLC without Stripe set
        // up). Create a fresh one-off Price + Payment Link only when there is no
        // current link OR the recorded link amount no longer matches inv.balance;
        // otherwise reuse the existing link. Whole block is isolated in its own
        // try/catch so any Stripe error is logged but NEVER blocks the invoice
        // email from sending. llc_id is the TEXT code (e.g. 'LLC-0001') on
        // accounting_invoice — the same code the per-LLC secret name derives from.
        let payUrl: string | null = null;

        // ── Hosted checkout gate (PR1 pilot) ─────────────────────────────────
        // THE ONLY DIVERGENCE from the existing pay rail, and it is gated on one
        // per-LLC flag that defaults to false. An LLC without
        // hosted_checkout_enabled falls straight through to the Stripe Payment
        // Link block below with nothing changed — which is every LLC on deploy,
        // so all 114 live buy.stripe.com links keep behaving exactly as they do
        // today. Isolated in its own try/catch for the same reason the Stripe
        // block is: a pay-link failure must never block an invoice email.
        let hostedCheckout = false;
        try {
          const { data: llcRow } = await supa.from("llc")
            .select("hosted_checkout_enabled")
            .eq("llc_id", inv.llc_id)
            .maybeSingle();
          if (llcRow?.hosted_checkout_enabled === true) {
            const payToken = await issuePayLinkToken(supa, inv);
            if (payToken) {
              payUrl = `${PAY_PORTAL_BASE}/pay/${payToken}`;
              hostedCheckout = true;
            }
          }
        } catch (hostedErr) {
          console.warn(`[send-invoices] hosted checkout skipped (non-blocking) for ${inv.number}: ${hostedErr}`);
        }

        // The legacy block below is deliberately NOT re-indented into this
        // guard: keeping it byte-identical is what lets a reviewer confirm at a
        // glance that the existing rail was wrapped, not edited.
        if (!hostedCheckout) {
        try {
          const STRIPE = resolveStripeKey(inv.llc_id);
          if (STRIPE) {
            const needsLink = !inv.stripe_payment_url
              || Number(inv.stripe_link_amount) !== Number(inv.balance);
            if (!needsLink) {
              payUrl = inv.stripe_payment_url; // reuse the existing valid link
            } else {
              const stripeHeaders = {
                "Authorization": `Bearer ${STRIPE}`,
                "Content-Type": "application/x-www-form-urlencoded",
                // Standalone account: authenticated by its own key, no header.
              };
              // One-off Price for the exact balance (amount due), in cents.
              const priceBody = new URLSearchParams();
              priceBody.set("currency", "usd");
              priceBody.set("unit_amount", String(Math.round(Number(inv.balance) * 100)));
              priceBody.set("product_data[name]", `Invoice ${inv.number} — Amount Due`);
              const priceRes = await fetch("https://api.stripe.com/v1/prices", {
                method: "POST", headers: stripeHeaders, body: priceBody.toString(),
              });
              const price = await priceRes.json();
              if (!priceRes.ok || !price?.id) throw new Error("stripe price: " + JSON.stringify(price));
              // Payment Link (card + ACH) with reconciliation metadata.
              const linkBody = new URLSearchParams();
              linkBody.set("line_items[0][price]", price.id);
              linkBody.set("line_items[0][quantity]", "1");
              linkBody.set("payment_method_types[0]", "card");
              linkBody.set("payment_method_types[1]", "us_bank_account");
              linkBody.set("metadata[invoice_id]", inv.id);
              linkBody.set("metadata[invoice_number]", inv.number ?? "");
              linkBody.set("metadata[llc_id]", inv.llc_id ?? "");
              linkBody.set("metadata[resident_id]", inv.resident_id ?? "");
              const linkRes = await fetch("https://api.stripe.com/v1/payment_links", {
                method: "POST", headers: stripeHeaders, body: linkBody.toString(),
              });
              const link = await linkRes.json();
              if (!linkRes.ok || !link?.url || !link?.id) throw new Error("stripe link: " + JSON.stringify(link));
              payUrl = link.url;
              // Additive pay-rail metadata ONLY — no amount/schedule/status touched.
              // stripe_payment_status 'unpaid' marks "link exists", NOT settlement
              // (ACH returns "processing"; paid status is the webhook lane's job).
              await supa.from("accounting_invoice").update({
                stripe_payment_url: link.url,
                stripe_payment_link_id: link.id,
                stripe_link_amount: inv.balance,
                stripe_payment_status: "unpaid",
              }).eq("id", inv.id);
            }
          }
          // No per-LLC Stripe key → payUrl stays null: deliver with no button.
        } catch (stripeErr) {
          console.warn(`[send-invoices] Stripe link skipped (non-blocking) for ${inv.number}: ${stripeErr}`);
        }
        }
        // ── end Stripe Pay Online link ───────────────────────────────────────────

        // ── Past-due block ──────────────────────────────────────────────────────
        // The PDF carries the same block (render-invoice-pdf). It is repeated in
        // the email body because plenty of payers read the message and never open
        // the attachment, and the arrears are the one thing they cannot work out
        // for themselves. Returns null — and renders nothing — where the account
        // has no older unpaid invoices.
        const arrearsBlock = await loadArrearsBlock(supa, inv);

        const html =
          `<p>Please find attached invoice <b>${inv.number}</b> for ${residentName}.</p>` +
          `<p>Amount due: <b>$${Number(inv.balance ?? inv.total ?? 0).toFixed(2)}</b> &middot; Due ${inv.due_date ?? ""}</p>` +
          (payUrl ? `<p style="margin:18px 0;"><a href="${payUrl}" target="_blank" style="display:inline-block;background:#C9A24B;color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 28px;border-radius:6px;">Pay Online (card or bank)</a></p>` : "") +
          arrearsBlockHtml(arrearsBlock) +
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

        // Append-only send ledger — one row per Resend API call, success OR
        // failure. This is the only durable proof of how many emails a payer
        // received, since accounting_invoice.resend_id is overwritten each send.
        // Best-effort: a logging failure must never block or fail the delivery.
        try {
          await supa.from("invoice_delivery_log").insert({
            invoice_id: inv.id,
            invoice_number: inv.number,
            resend_id: resendId,
            recipients: to,
            sandbox: effectiveSandbox,
            forced_real: forceReal,
            sent_by_email: actorEmail,
            sent_by_id: actorId,
            caller_source: actorSource,
            error: send.ok ? null : ("resend error: " + JSON.stringify(sj)).slice(0, 500),
          });
        } catch (logErr) {
          console.warn(`[send-invoices] delivery log insert failed (non-blocking) for ${inv.number}: ${logErr}`);
        }

        if (!send.ok) throw new Error("resend error: " + JSON.stringify(sj));

        // Reaching here with no recipient means this was a sandbox preview (the
        // real-mode path already parked-and-skipped above). The BOOKKEEPING
        // preview went out so the operator can see it, but the invoice still has
        // no payer address — keep it parked for manual delivery, never 'sent'.
        if (noRecipient) {
          await supa.from("accounting_invoice").update({
            delivery_status: "manual_delivery_required",
            last_delivery_error: "no recipient email resolved",
          }).eq("id", inv.id);
          results.push({ number: inv.number, status: "no_recipient", note: "sandbox preview sent to bookkeeping; parked for manual delivery", resend_id: resendId });
          failed++;
          continue;
        }

        await supa.from("accounting_invoice")
          .update({ delivery_status: "sent", delivered_at: new Date().toISOString(), resend_id: resendId })
          .eq("id", inv.id);
        results.push({ number: inv.number, status: "sent", from: fromHeader, to, bcc: (!effectiveSandbox ? BOOKKEEPING : null), resend_id: resendId });
        sent++;
      } catch (err) {
        // Write the terminal state so the row never lingers in 'sending'. It
        // stays reclaimable by an explicit invoice_id/invoice_ids retry (which
        // claims from 'failed'), and — since the auto-resend sweep — by the
        // blanket sweep too, until delivery_attempts reaches the cap of 5, at
        // which point the sweep stops re-picking it and a human owns it.
        try {
          await supa.from("accounting_invoice").update({
            delivery_status: "failed",
            last_delivery_error: String(err).slice(0, 500),
          }).eq("id", inv.id);
        } catch (updErr) {
          console.warn(`[send-invoices] failed to mark invoice ${inv.number} as failed: ${updErr}`);
        }
        results.push({ number: inv.number, status: "failed", error: String(err) });
        failed++;
      }
    }

    return json({ ok: true, sandbox, force_real: forceReal, actor_source: actorSource, sent_by_email: actorEmail, sent, failed, results });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
