// translate-work-order (Supabase Edge Function): English -> Spanish for the text on a maintenance work order.
//
// ACCESS: verify_jwt is ON (supabase/config.toml). The caller must also pass public.maintenance__can_route(), the same
// yes/no the work order screens use, asked AS THE CALLER with their own token. No yes, no model call.
// It reads and writes nothing in the database; the text comes in the request and the translation goes straight back.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { TRANSLATE_INSTRUCTIONS, parseTranslations, validateTexts } from "../_shared/translateWorkOrder.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, reason: "method_not_allowed" }, 405);

  const authHeader = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+/.test(authHeader)) return json({ ok: false, reason: "not_signed_in" }, 401);

  const body = await req.json().catch(() => ({}));
  const texts = validateTexts(body?.texts);
  if (!texts) return json({ ok: false, reason: "bad_request" }, 400);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const gate = await asCaller.rpc("maintenance__can_route");
  if (gate.error || gate.data !== true) return json({ ok: false, reason: "not_allowed" }, 403);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ ok: false, reason: "not_configured" }, 503);
  const model = Deno.env.get("WORK_ORDER_TRANSLATE_MODEL") || "claude-sonnet-4-6";

  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 4000,
        system: TRANSLATE_INSTRUCTIONS,
        messages: [{ role: "user", content: JSON.stringify(texts) }],
      }),
    });
    if (!resp.ok) {
      console.warn("[translate-work-order] model non-2xx", resp.status);
      return json({ ok: false, reason: "model_error" }, 502);
    }
    const data = await resp.json();
    const text = (Array.isArray(data?.content) ? data.content : [])
      .filter((b: { type?: string }) => b?.type === "text")
      .map((b: { text?: string }) => b.text || "")
      .join("");
    const translations = parseTranslations(text, texts.length);
    if (!translations) return json({ ok: false, reason: "unreadable_answer" }, 502);
    return json({ ok: true, translations });
  } catch (err) {
    console.warn("[translate-work-order] unexpected", (err as Error)?.message);
    return json({ ok: false, reason: "unexpected" }, 500);
  }
});
