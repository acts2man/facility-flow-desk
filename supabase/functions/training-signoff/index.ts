// training-signoff: the emailed-link page for a caregiver with no CRM login. The 64-character token in the link is the
// only identity: it opens ONE person's one training and records ONE typed-name sign-off. Public (verify_jwt off) because
// the person has no login; it reads and writes only through two service-role-only functions that look the token up. The
// token expires, signs once, and five wrong test attempts lock it (the overseer resets). Body capped at 4 KB.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const TOKEN = /^[a-f0-9]{64}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: { action?: string; token?: string; name?: string; answers?: unknown };
  try {
    if (Number(req.headers.get("content-length") ?? "0") > 4000) return json({ error: "Bad request" }, 413);
    const raw = await req.text();
    if (raw.length > 4000) return json({ error: "Bad request" }, 413);
    body = JSON.parse(raw);
    if (body === null || typeof body !== "object" || Array.isArray(body)) return json({ error: "Bad request" }, 400);
  } catch { return json({ error: "Bad request" }, 400); }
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
    // Answers: a short list of small whole numbers, or nothing when the training has no test.
    let answers: number[] | null = null;
    if (body.answers != null) {
      if (!Array.isArray(body.answers) || body.answers.length > 10 || !body.answers.every((n) => Number.isInteger(n) && n >= -1 && n <= 4)) {
        return json({ error: "Bad request" }, 400);
      }
      answers = (body.answers as number[]).map((n) => (n < 0 ? 99 : n));
    }
    const { data, error } = await sb.rpc("training_signoff_by_token", { p_token: token, p_name: name, p_answers: answers });
    if (error || !data) return json({ error: "Could not record your sign-off. Please try again." }, 500);
    if (data.ok) return json({ ok: true });
    if (data.code === "failed") return json({ ok: false, code: "failed", attempts_left: data.attempts_left });
    if (data.code === "locked") return json({ ok: false, code: "locked" });
    if (data.code === "already") return json({ ok: false, code: "already" });
    return json({ error: "This link is not valid or the training is no longer open." }, 404);
  }
  return json({ error: "Bad request" }, 400);
});
