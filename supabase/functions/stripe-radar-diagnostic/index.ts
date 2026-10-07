import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { DIAG_TOKEN_ENV, DIAG_TOKEN_HEADER, diagTokenOk } from "../_shared/diagToken.ts";

// READ-ONLY. Recent PaymentIntents for one LLC, WITH the Radar outcome on each
// underlying charge -- risk level, risk score, and which rule (if any) blocked.
// No key material returned.
//
// VENDORED from deployed v2 (never committed). Change from v2: a token gate.
// v2 had verify_jwt=true and nothing else, so the public anon key alone could
// read any LLC's recent charges and Radar lists. Now the x-diag-token header
// must match the STRIPE_DIAG_TOKEN edge secret (shared with
// stripe-pi-diagnostic); without it, or if the secret is unset, 404.
// Keep verify_jwt=true when deploying.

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
  out.push(`RADAR / RISK DIAGNOSTIC — ${llc}`);
  out.push(`Run at ${new Date().toISOString()}`);
  out.push("");

  // Charges carry the Radar outcome; PaymentIntents do not.
  const r = await fetch("https://api.stripe.com/v1/charges?limit=15", { headers: auth });
  const body = await r.json().catch(() => ({}));

  if (!r.ok) {
    out.push(`Could not list charges: ${JSON.stringify((body as any)?.error ?? {})}`);
  } else {
    const charges = (body as any)?.data ?? [];
    if (!charges.length) out.push("No charges on this account.");
    for (const c of charges) {
      const o = c.outcome ?? {};
      out.push(`--- ${c.id}  (${c.payment_intent ?? "no pi"})`);
      out.push(`    created      : ${new Date((c.created ?? 0) * 1000).toISOString()}`);
      out.push(`    amount       : $${((c.amount ?? 0) / 100).toFixed(2)}`);
      out.push(`    status       : ${c.status}  paid=${c.paid}`);
      out.push(`    method       : ${c.payment_method_details?.type ?? "-"}`);
      out.push(`    invoice      : ${c.metadata?.invoice_number ?? "-"}`);
      out.push(`    OUTCOME      : type=${o.type ?? "-"} network_status=${o.network_status ?? "-"}`);
      out.push(`                   risk_level=${o.risk_level ?? "-"} risk_score=${o.risk_score ?? "-"}`);
      out.push(`                   reason=${o.reason ?? "-"}`);
      out.push(`                   seller_message=${o.seller_message ?? "-"}`);
      if (o.rule) {
        const rule = typeof o.rule === "string" ? { id: o.rule } : o.rule;
        out.push(`    BLOCKING RULE: id=${rule.id ?? "-"} action=${rule.action ?? "-"}`);
        out.push(`                   predicate=${rule.predicate ?? "-"}`);
      }
      if (c.failure_code || c.failure_message) {
        out.push(`    failure      : ${c.failure_code ?? "-"} / ${c.failure_message ?? "-"}`);
      }
      out.push("");
    }
  }

  // ── Radar rules configured on this account ───────────────────────────────
  out.push("----------------------------------------");
  out.push("RADAR VALUE LISTS (allowlists / blocklists) on this account:");
  const lr = await fetch("https://api.stripe.com/v1/radar/value_lists?limit=20", { headers: auth });
  const lb = await lr.json().catch(() => ({}));
  if (!lr.ok) {
    out.push(`  unavailable: ${(lb as any)?.error?.message ?? lr.status}`);
    out.push("  (Radar value lists require Radar for Fraud Teams on some accounts.)");
  } else {
    const lists = (lb as any)?.data ?? [];
    if (!lists.length) out.push("  none configured");
    for (const l of lists) {
      out.push(`  ${l.alias ?? l.id} — ${l.name ?? ""} (item_type=${l.item_type ?? "-"})`);
    }
  }

  return new Response(out.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
});
