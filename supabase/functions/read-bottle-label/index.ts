// read-bottle-label (Supabase Edge Function) — reads ONE photo of a pharmacy bottle label with AI and returns the printed values.
//
// Called from a resident's MAR tab. The AI only COPIES the label; the function returns it to the screen, where a person picks the
// medication it belongs to and confirms every value. It never writes public.medication, and it STORES NOTHING: the photo is not
// saved and no label text is logged.
//
// ACCESS: verify_jwt is ON (supabase/config.toml). Who may scan and the cost limits (40/hour per login, 30/day per resident,
// 300/day overall) are decided in SQL by med_bottle_read_start(), called AS THE CALLER (their own token). No start, no model call.
// Health information: no resident name is sent to the model; the model is told to leave out the patient name on the label.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  BOTTLE_INSTRUCTIONS, BOTTLE_MEDIA_TYPES, MAX_BOTTLE_BYTES, parseBottleRead, validResidentId,
} from "../_shared/bottleLabelRead.ts";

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
  const residentId = String(body?.resident_id ?? "");
  const mediaType = String(body?.media_type ?? "");
  const data64 = String(body?.image_base64 ?? "").replace(/^data:[^,]*,/, "");
  if (!validResidentId(residentId) || !BOTTLE_MEDIA_TYPES.includes(mediaType) || !/^[A-Za-z0-9+/=]+$/.test(data64)) {
    return json({ ok: false, reason: "bad_request" }, 400);
  }
  if (Math.floor((data64.length * 3) / 4) > MAX_BOTTLE_BYTES) return json({ ok: false, reason: "file_too_large" }, 413);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const start = await asCaller.rpc("med_bottle_read_start", { p_resident_id: residentId });
  if (start.error) {
    if ((start.error as { code?: string }).code === "42501") return json({ ok: false, reason: "not_allowed" }, 403);
    return json({ ok: false, reason: "refused" }, 400);
  }
  const started = start.data as { ok?: boolean; reason?: string } | null;
  if (started?.reason === "switched_off") return json({ ok: false, reason: "switched_off" }, 403);
  if (!started?.ok) {
    return json({ ok: false, reason: started?.reason === "rate_limited" ? "rate_limited" : "unavailable" },
      started?.reason === "rate_limited" ? 429 : 503);
  }

  try {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return json({ ok: false, reason: "not_configured" }, 503);
    const model = Deno.env.get("MED_BOTTLE_MODEL") || Deno.env.get("MED_LIST_MODEL") || "claude-sonnet-4-6";
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 1000,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: data64 } },
            { type: "text", text: BOTTLE_INSTRUCTIONS },
          ],
        }],
      }),
    });
    if (!resp.ok) {
      console.warn("[read-bottle-label] model non-2xx", resp.status);
      return json({ ok: false, reason: "model_error" });
    }
    const data = await resp.json();
    const text = (Array.isArray(data?.content) ? data.content : [])
      .filter((b: { type?: string }) => b?.type === "text")
      .map((b: { text?: string }) => b.text || "")
      .join("");
    const read = parseBottleRead(text);
    if (!read) return json({ ok: false, reason: "unreadable_answer" });
    if (!read.isLabel) return json({ ok: false, reason: "not_a_bottle_label" });
    return json({ ok: true, read });
  } catch (err) {
    console.warn("[read-bottle-label] unexpected", (err as Error)?.message);
    return json({ ok: false, reason: "unexpected" });
  }
});
