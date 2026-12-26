/**
 * deactivate-paid-payment-links (Supabase Edge Function)
 *
 * Retires Stripe Payment Links for invoices that no longer owe anything.
 *
 * WHY: createInvoicePaymentLink mints a one-off Payment Link for an invoice's
 * exact balance and emails it out. Nothing ever retired that link. When the
 * payer settled by check, ACH, or an intercompany transfer instead, the link
 * stayed LIVE in Stripe forever — anyone digging up the old invoice email could
 * click through and pay a second time. This is the same duplicate-payment shape
 * the stripe-webhook charge.succeeded fix closed, coming in a different door.
 *
 * WHAT IT DOES: finds every invoice with balance <= 0 that still carries a
 * Stripe link, POSTs active=false to that link on the LLC's OWN standalone
 * Stripe account (per-LLC secret via _shared/resolveStripeKey.ts — no Connect,
 * no global key), then clears stripe_payment_url so the CRM and PDF stop
 * rendering a Pay button.
 *
 * STATUS HANDLING: stripe_payment_status is NOT a settlement signal (see
 * createInvoicePaymentLink). A row already marked 'paid' keeps that value — only
 * 'unpaid' rows flip to 'deactivated'. stripe_payment_link_id is deliberately
 * RETAINED for audit; the null stripe_payment_url is what hides the button.
 *
 * NO MONEY MOVES. This never posts, voids, refunds, or reconciles a payment.
 * It only turns off a collection door that should already be shut.
 *
 * SAFE TO RE-RUN: rows are re-selected only while stripe_payment_url is still
 * populated, so a second pass is a no-op. A Stripe 404 (link manually deleted
 * upstream) is treated as success — the door is shut either way.
 *
 * Auth: verify_jwt=false, authenticates on the CRON_TOKEN env secret, matching
 * task-reminder-sweep and the other pg_cron-driven functions.
 *
 * CONTRACT:
 *   Request  body : { cron_token: string,
 *                     dry_run?: boolean,      // report only, write nothing
 *                     invoice_id?: uuid }     // single invoice instead of sweep
 *   Response body : { ok, dry_run, considered, deactivated, skipped, failed, results[] }
 *
 * SOURCE NOTE: this file was NOT in the repository before; it is the live v45 source (read through the
 * Supabase MCP 2026-12-12) with exactly one change: the cron-token compare is constant-time
 * (cronTokenMatches, imported below). Diff it against live before deploying (docs/security/SEC_E_CRON_TOKEN_COMPARE.md).
 */

import { createClient } from "npm:@supabase/supabase-js@2";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { cronTokenMatches } from "../_shared/cronToken.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, "Content-Type": "application/json" },
  });

/**
 * Flip a Stripe Payment Link to inactive on the LLC's standalone account.
 * Returns 'deactivated' on success, 'already_gone' if Stripe no longer knows
 * the link (404) — both mean the link can no longer take money. Throws on any
 * other Stripe failure so the caller leaves the row untouched and retries next
 * sweep rather than clearing the URL on a false success.
 */
async function deactivateLink(
  stripeSecretKey: string,
  paymentLinkId: string,
): Promise<"deactivated" | "already_gone"> {
  const resp = await fetch(
    `https://api.stripe.com/v1/payment_links/${encodeURIComponent(paymentLinkId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "active=false",
    },
  );
  if (resp.ok) return "deactivated";
  if (resp.status === 404) return "already_gone";
  const detail = await resp.text().catch(() => "");
  throw new Error(
    `Stripe payment_link update failed (HTTP ${resp.status}): ${detail.slice(0, 300)}`,
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let opts: any = {};
  try {
    opts = await req.json();
  } catch {
    /* bare cron call */
  }

  const CRON_TOKEN = Deno.env.get("CRON_TOKEN");
  if (!CRON_TOKEN) {
    return json({ ok: false, error: "server_misconfigured_no_cron_token" }, 500);
  }
  if (!cronTokenMatches(opts?.cron_token, CRON_TOKEN)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  const dryRun = opts?.dry_run === true;
  const singleInvoiceId: string | undefined = opts?.invoice_id;

  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Only rows that still have a live-looking URL are candidates, which is what
  // makes re-runs no-ops.
  let q = sb
    .from("accounting_invoice")
    .select(
      "id, number, llc_id, balance, status, stripe_payment_url, stripe_payment_link_id, stripe_payment_status",
    )
    .not("stripe_payment_url", "is", null)
    .lte("balance", 0)
    .limit(2000);
  if (singleInvoiceId) q = q.eq("id", singleInvoiceId);

  const { data: rows, error } = await q;
  if (error) return json({ ok: false, error: error.message }, 500);

  const results: any[] = [];
  let deactivated = 0, skipped = 0, failed = 0;

  for (const inv of (rows ?? []) as any[]) {
    const base = {
      invoice_id: inv.id,
      number: inv.number,
      llc_id: inv.llc_id,
      balance: Number(inv.balance ?? 0),
      payment_link_id: inv.stripe_payment_link_id,
    };

    // Link URL but no link id — nothing to call Stripe about; just hide the
    // button so the CRM stops offering a dead door.
    if (!inv.stripe_payment_link_id) {
      if (dryRun) {
        results.push({ ...base, action: "would_clear_url_only" });
      } else {
        await sb
          .from("accounting_invoice")
          .update({ stripe_payment_url: null })
          .eq("id", inv.id);
        results.push({ ...base, action: "cleared_url_only" });
      }
      deactivated++;
      continue;
    }

    const stripeKey = resolveStripeKey(inv.llc_id);
    if (!stripeKey) {
      // No secret for this LLC — we cannot prove the link is off, so leave the
      // row alone rather than hiding a button that still takes money.
      results.push({ ...base, action: "skipped", reason: "no_stripe_key" });
      skipped++;
      continue;
    }

    if (dryRun) {
      results.push({ ...base, action: "would_deactivate" });
      deactivated++;
      continue;
    }

    try {
      const outcome = await deactivateLink(stripeKey, inv.stripe_payment_link_id);

      // Preserve a real 'paid' signal; only 'unpaid' becomes 'deactivated'.
      const nextStatus =
        inv.stripe_payment_status === "paid" ? "paid" : "deactivated";

      const { error: updErr } = await sb
        .from("accounting_invoice")
        .update({
          stripe_payment_url: null,
          stripe_payment_status: nextStatus,
        })
        .eq("id", inv.id);
      if (updErr) throw updErr;

      results.push({ ...base, action: outcome, stripe_payment_status: nextStatus });
      deactivated++;
    } catch (e) {
      results.push({
        ...base,
        action: "failed",
        error: (e as Error)?.message || String(e),
      });
      failed++;
    }
  }

  return json({
    ok: true,
    dry_run: dryRun,
    considered: rows?.length ?? 0,
    deactivated,
    skipped,
    failed,
    results,
  });
});
