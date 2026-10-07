import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { DIAG_TOKEN_ENV, DIAG_TOKEN_HEADER, diagTokenOk } from "../_shared/diagToken.ts";

// READ-ONLY diagnostic for ONE LLC's Stripe account. Returns no key material, no
// bank details and no payer identity. LOCKED: requires a valid Supabase JWT
// (platform check, keep verify_jwt=true) AND the x-diag-token header, so the
// public anon key alone cannot read it.
//
// VENDORED from deployed v4 (never committed). Change from v4: the token is no
// longer a constant typed into this file — it is read from the
// STRIPE_DIAG_TOKEN edge secret (shared with stripe-radar-diagnostic) and
// compared in constant time. If the secret is unset, every request gets 404.

Deno.serve(async (req: Request) => {
  if (!diagTokenOk(req.headers.get(DIAG_TOKEN_HEADER), Deno.env.get(DIAG_TOKEN_ENV))) {
    return new Response("not found", { status: 404 });
  }

  const url = new URL(req.url);
  const llc = url.searchParams.get("llc") ?? "LLC-0001";
  if (!/^LLC-\d{4}$/.test(llc)) return new Response("bad llc code", { status: 400 });

  const key = Deno.env.get("STRIPE_SECRET_KEY_" + llc.replace("-", "_"));
  if (!key) return new Response(`no secret configured for ${llc}`, { status: 404 });

  const auth = { Authorization: `Bearer ${key}` };
  const out: string[] = [];
  out.push(`STRIPE PAYMENT INTENT DIAGNOSTIC — ${llc}`);
  out.push(`Run at ${new Date().toISOString()}`);
  out.push("");

  // ── Recent PaymentIntents, with the latest charge expanded so we can see 3-D Secure ──
  const piRes = await fetch(
    "https://api.stripe.com/v1/payment_intents?limit=8&expand[]=data.latest_charge",
    { headers: auth },
  );
  const piBody = await piRes.json().catch(() => ({}));

  if (!piRes.ok) {
    out.push(`Could not list payment intents: ${JSON.stringify((piBody as any)?.error ?? {})}`);
  } else {
    const list = (piBody as any)?.data ?? [];
    if (list.length === 0) out.push("No PaymentIntents found on this account.");
    for (const pi of list) {
      out.push(`--- ${pi.id}`);
      out.push(`    created : ${new Date((pi.created ?? 0) * 1000).toISOString()}`);
      out.push(`    amount  : $${((pi.amount ?? 0) / 100).toFixed(2)}`);
      out.push(`    status  : ${pi.status}`);
      out.push(`    types   : ${JSON.stringify(pi.payment_method_types ?? [])}`);
      out.push(`    sfu     : ${pi.setup_future_usage ?? "-"}`);
      out.push(`    3ds_req : ${pi.payment_method_options?.card?.request_three_d_secure ?? "-"}`);
      out.push(`    invoice : ${pi.metadata?.invoice_number ?? "-"}`);
      const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      const card = ch?.payment_method_details?.card;
      if (card) {
        const t = card.three_d_secure;
        out.push(`    card    : funding=${card.funding ?? "-"} brand=${card.brand ?? "-"}`);
        out.push(`    3ds_res : ${t ? `result=${t.result ?? "-"} flow=${t.authentication_flow ?? "-"} version=${t.version ?? "-"}` : "not used"}`);
        out.push(`    outcome : ${ch?.outcome?.type ?? "-"} / ${ch?.outcome?.network_status ?? "-"} / risk=${ch?.outcome?.risk_level ?? "-"}`);
      }
      const e = pi.last_payment_error;
      if (e) {
        out.push(`    ERROR   : type=${e.type ?? "-"} code=${e.code ?? "-"}`);
        out.push(`              decline_code=${e.decline_code ?? "-"}`);
        out.push(`              message=${e.message ?? "-"}`);
        if (e.payment_method) out.push(`              pm_type=${e.payment_method.type ?? "-"}`);
      }
      if (pi.next_action?.type) out.push(`    next_action: ${pi.next_action.type}`);
      out.push("");
    }
  }

  // ── Account health ──
  out.push("----------------------------------------");
  const acctRes = await fetch("https://api.stripe.com/v1/account", { headers: auth });
  const acct: any = await acctRes.json().catch(() => ({}));
  if (acctRes.ok) {
    out.push(`ACCOUNT: ${acct?.settings?.dashboard?.display_name ?? "?"} [${acct?.id ?? "?"}]`);
    out.push(`charges_enabled : ${acct?.charges_enabled}`);
    out.push(`payouts_enabled : ${acct?.payouts_enabled}`);
    out.push(`details_submitted : ${acct?.details_submitted}`);
    out.push(`business_type : ${acct?.business_type ?? "-"}`);
    out.push(`account_created : ${acct?.created ? new Date(acct.created * 1000).toISOString() : "-"}`);

    const reqPresent = acct?.requirements !== undefined && acct?.requirements !== null;
    out.push(`requirements_object_returned : ${reqPresent}`);
    const r = acct?.requirements ?? {};
    out.push(`disabled_reason : ${r.disabled_reason ?? "-"}`);
    out.push(`current_deadline: ${r.current_deadline ? new Date(r.current_deadline * 1000).toISOString() : "-"}`);
    out.push(`currently_due   : ${JSON.stringify(r.currently_due ?? [])}`);
    out.push(`past_due        : ${JSON.stringify(r.past_due ?? [])}`);
    out.push(`eventually_due  : ${JSON.stringify(r.eventually_due ?? [])}`);
    out.push(`pending_verif   : ${JSON.stringify(r.pending_verification ?? [])}`);
    const errs = (r.errors ?? []).map((x: any) => `${x.requirement}:${x.code}`);
    out.push(`errors          : ${JSON.stringify(errs)}`);

    const caps = acct?.capabilities ?? {};
    out.push("");
    out.push("CAPABILITIES (the ones that matter here):");
    for (const name of ["us_bank_account_ach_payments", "card_payments", "transfers"]) {
      out.push(`  ${name.padEnd(30)} : ${caps[name] ?? "(not present)"}`);
    }
  } else {
    out.push(`Could not read account: ${JSON.stringify(acct?.error ?? {})}`);
  }

  // ── Balance: is money sitting in Stripe? ──
  out.push("");
  const balRes = await fetch("https://api.stripe.com/v1/balance", { headers: auth });
  const bal: any = await balRes.json().catch(() => ({}));
  if (balRes.ok) {
    const sum = (arr: any[]) =>
      (arr ?? []).filter((x: any) => x.currency === "usd").reduce((s: number, x: any) => s + (x.amount ?? 0), 0) / 100;
    out.push(`BALANCE available_usd : ${sum(bal.available).toFixed(2)}`);
    out.push(`BALANCE pending_usd   : ${sum(bal.pending).toFixed(2)}`);
  } else {
    out.push(`BALANCE unavailable: ${bal?.error?.message ?? balRes.status}`);
  }

  // ── Recent payouts: did any fail, and why? (no bank details printed) ──
  const poRes = await fetch("https://api.stripe.com/v1/payouts?limit=4", { headers: auth });
  const po: any = await poRes.json().catch(() => ({}));
  if (poRes.ok) {
    const plist = po?.data ?? [];
    if (!plist.length) out.push("PAYOUTS: none");
    for (const p of plist) {
      // Full UTC timestamp (was a UTC date slice, which can read as the wrong
      // Pacific day — CLAUDE.md rule 10).
      const made = new Date((p.created ?? 0) * 1000).toISOString();
      out.push(`PAYOUT ${made} $${((p.amount ?? 0) / 100).toFixed(2)} status=${p.status} failure_code=${p.failure_code ?? "-"} msg=${String(p.failure_message ?? "-").slice(0, 80)}`);
    }
  } else {
    out.push(`PAYOUTS unavailable: ${po?.error?.message ?? poRes.status}`);
  }

  return new Response(out.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
});
