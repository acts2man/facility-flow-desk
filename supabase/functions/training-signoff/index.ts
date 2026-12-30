// training-signoff: the emailed-link page for a caregiver with no CRM login. The 64-character token in the link is the
// only identity: it opens ONE person's one training and records ONE typed-name sign-off. Public (verify_jwt off) because
// the person has no login; it reads and writes only through two service-role-only functions that look the token up.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const TOKEN = /^[a-f0-9]{64}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { action?: string; token?: string; name?: string };
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const token = String(body.token ?? "");
  if (!TOKEN.test(token)) return json({ error: "This link is not valid." }, 404);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (body.action === "get") {
    const { data, error } = await sb.rpc("training_by_token", { p_token: token });
    if (error || !data) return json({ error: "This link is not valid or the training is no longer open." }, 404);
    return json({ training: data });
  }
  if (body.action === "signoff") {
    const name = String(body.name ?? "").trim().slice(0, 120);
    if (name.length < 3) return json({ error: "Type your full name to sign." }, 400);
    const { data, error } = await sb.rpc("training_signoff_by_token", { p_token: token, p_name: name });
    if (error) return json({ error: "Could not record your sign-off. Please try again." }, 500);
    if (!data) return json({ error: "This link is not valid or the training is no longer open." }, 404);
    return json({ ok: true });
  }
  return json({ error: "Bad request" }, 400);
});
