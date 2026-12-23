// stripe-ping — read-only. Reports whether the stored Stripe key authenticates and
// whether it is LIVE or TEST. Touches no money, creates nothing.
//
// Live v72 (hand-deployed 2026-06, verify_jwt off) answered ANYONE on the internet.
// Nothing in the CRM calls it (no screen, cron job or function). Declared in
// supabase/config.toml with verify_jwt on, so a merge deploys this copy; because the
// gateway also accepts the public anon key, the function itself only answers an
// active platform admin (user_profile.role = 'admin') or the service role.
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });

async function callerIsAllowed(req: Request): Promise<boolean> {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return false;
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return false;
  if (token === serviceKey) return true;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: u, error } = await admin.auth.getUser(token);
  if (error || !u?.user) return false;
  const { data: p } = await admin.from("user_profile").select("role, is_active").eq("id", u.user.id).maybeSingle();
  return !!p && p.is_active === true && p.role === "admin";
}

Deno.serve(async (req) => {
  if (!(await callerIsAllowed(req))) return json({ error: "unauthorized" }, 401);
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) return json({ ok: false, error: "STRIPE_SECRET_KEY not found" });
  const res = await fetch("https://api.stripe.com/v1/balance", { headers: { Authorization: `Bearer ${key}` } });
  const d = await res.json();
  if (!res.ok) return json({ ok: false, error: d?.error?.message || "stripe_error" });
  return json({ ok: true, livemode: d.livemode, meaning: d.livemode ? "LIVE key — real money." : "TEST key — sandbox." });
});
